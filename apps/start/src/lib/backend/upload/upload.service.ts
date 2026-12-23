import type { UploadResponseBody } from '@/lib/shared/upload/upload.model'
import type { UploadValidationPolicy } from '@/lib/shared/upload/upload-validation'
import type { UploadStorageConfig } from './storage-config'
import { createHmac, timingSafeEqual } from 'node:crypto'
import {
  CHAT_ATTACHMENT_UPLOAD_POLICY,
  getUploadValidationError,
} from '@/lib/shared/upload/upload-validation'
import { resolveUploadStorageConfig } from './storage-config'
import { AwsClient } from 'aws4fetch'
import { getPlatformBindings } from '@/lib/backend/platform/request-scope'
import type { R2BucketLike } from '@/lib/backend/platform/bindings'

/**
 * Minimal object-store contract the upload paths need. Two implementations:
 * the Worker's R2 binding (production on Cloudflare) and signed S3 requests
 * via `aws4fetch` (R2's S3 API without a binding, or any S3-compatible store).
 * Both use only `fetch`/Web APIs, so they run in workerd and in Node.
 */
type ObjectStoreClient = {
  put: (
    key: string,
    file: File,
    options: { contentType: string; contentDisposition: string },
  ) => Promise<void>
  /** Object body response, or `null` when the key does not exist. */
  get: (key: string) => Promise<Response | null>
}

const UPLOAD_PREFIX = 'uploads'
let cachedUploadStorageConfig: UploadStorageConfig | null = null
let cachedS3Client: ObjectStoreClient | null = null

export class UploadServiceError extends Error {
  readonly statusCode: number

  constructor(message: string, statusCode: number) {
    super(message)
    this.name = 'UploadServiceError'
    this.statusCode = statusCode
  }
}

function getUploadStorageConfig(): UploadStorageConfig {
  if (cachedUploadStorageConfig) return cachedUploadStorageConfig
  try {
    cachedUploadStorageConfig = resolveUploadStorageConfig()
  } catch (error) {
    throw new UploadServiceError(
      error instanceof Error
        ? error.message
        : 'Storage configuration is invalid',
      500,
    )
  }
  return cachedUploadStorageConfig
}

function createR2BindingClient(bucket: R2BucketLike): ObjectStoreClient {
  return {
    put: async (key, file, options) => {
      await bucket.put(key, file.stream(), {
        httpMetadata: {
          contentType: options.contentType,
          contentDisposition: options.contentDisposition,
        },
      })
    },
    get: async (key) => {
      const object = await bucket.get(key)
      if (!object) return null
      return new Response(object.body, {
        headers: {
          'Content-Type':
            object.httpMetadata?.contentType ?? 'application/octet-stream',
          'Content-Length': String(object.size),
          ETag: object.httpEtag,
        },
      })
    },
  }
}

function createS3ApiClient(config: UploadStorageConfig): ObjectStoreClient {
  const signer = new AwsClient({
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
    region: config.region,
    service: 's3',
  })
  // Path-style URLs work for R2 and every S3-compatible store we support.
  const objectUrl = (key: string) =>
    `${config.endpoint}/${encodeURIComponent(config.bucket)}/${key
      .split('/')
      .map(encodeURIComponent)
      .join('/')}`

  return {
    put: async (key, file, options) => {
      const response = await signer.fetch(objectUrl(key), {
        method: 'PUT',
        body: await file.arrayBuffer(),
        headers: {
          'Content-Type': options.contentType,
          'Content-Disposition': options.contentDisposition,
        },
      })
      if (!response.ok) {
        throw new UploadServiceError(
          `Object storage rejected the upload (${response.status})`,
          502,
        )
      }
    },
    get: async (key) => {
      const response = await signer.fetch(objectUrl(key))
      if (response.status === 404) return null
      if (!response.ok) {
        throw new UploadServiceError(
          `Object storage read failed (${response.status})`,
          502,
        )
      }
      return response
    },
  }
}

function getUploadClient(): ObjectStoreClient {
  const config = getUploadStorageConfig()
  if (config.transport === 'r2_binding') {
    // Bindings belong to the current invocation; never cache the client.
    const bucket = getPlatformBindings()?.UPLOADS
    if (!bucket) {
      throw new UploadServiceError('UPLOADS R2 binding is not available', 500)
    }
    return createR2BindingClient(bucket)
  }
  cachedS3Client ??= createS3ApiClient(config)
  return cachedS3Client
}

function sanitizeSegment(segment: string): string {
  return segment.replace(/[^a-zA-Z0-9._-]/g, '_')
}

function getFileExtension(fileName: string): string {
  const trimmed = fileName.trim()
  const dotIndex = trimmed.lastIndexOf('.')
  if (dotIndex <= 0 || dotIndex === trimmed.length - 1) return 'bin'
  return sanitizeSegment(trimmed.slice(dotIndex + 1)).toLowerCase() || 'bin'
}

function hasPdfExtension(fileName: string): boolean {
  return fileName.trim().toLowerCase().endsWith('.pdf')
}

function buildObjectKey(userId: string, fileName: string): string {
  const now = Date.now()
  const extension = getFileExtension(fileName)
  const userPathSegment = sanitizeSegment(userId)
  const id = crypto.randomUUID()
  return `${UPLOAD_PREFIX}/${userPathSegment}/${now}-${id}.${extension}`
}

function buildPublicFileUrl(fileKey: string, publicBaseUrl: string): string {
  return `${publicBaseUrl.replace(/\/$/, '')}/${fileKey}`
}

function readUploadSigningSecret(): string | null {
  const raw = process.env.BETTER_AUTH_SECRET
  if (!raw) return null
  const trimmed = raw.trim()
  return trimmed.length > 0 ? trimmed : null
}

function signStorageKey(key: string, secret: string): string {
  return createHmac('sha256', secret).update(key).digest('hex')
}

export function verifyStorageKeySignature(input: {
  key: string
  signature: string
}): boolean {
  const secret = readUploadSigningSecret()
  if (!secret) return false
  const expected = signStorageKey(input.key, secret)

  const providedBuffer = Buffer.from(input.signature, 'utf8')
  const expectedBuffer = Buffer.from(expected, 'utf8')
  if (providedBuffer.length !== expectedBuffer.length) return false
  return timingSafeEqual(providedBuffer, expectedBuffer)
}

function buildProxyFileUrl(fileKey: string, publicBaseUrl: string): string {
  const secret = readUploadSigningSecret()
  if (!secret) {
    throw new UploadServiceError(
      'BETTER_AUTH_SECRET is required to generate signed proxy file URLs',
      500,
    )
  }

  const url = new URL(publicBaseUrl)
  url.searchParams.set('key', fileKey)
  url.searchParams.set('sig', signStorageKey(fileKey, secret))
  return url.toString()
}

function buildContentDisposition(fileName: string): string {
  const normalized = fileName.trim()
  const safeName =
    normalized.length > 0 ? normalized.replace(/["\\]/g, '_') : 'upload'
  return `inline; filename="${safeName}"`
}

export class UploadService {
  /**
   * Fetches an object from the configured storage backend and returns it as a
   * web `Response` payload.
   */
  async readObjectByKey(params: { key: string }): Promise<Response> {
    const config = getUploadStorageConfig()
    const object = await getUploadClient().get(params.key)
    if (!object) {
      throw new UploadServiceError('File not found', 404)
    }

    const headers = new Headers({
      'Cache-Control': 'private, max-age=300',
      'x-rift-storage-provider': config.provider,
    })
    for (const name of ['Content-Type', 'Content-Length', 'ETag']) {
      const value = object.headers.get(name)
      if (value) headers.set(name, value)
    }
    return new Response(object.body, { status: 200, headers })
  }

  async upload(params: {
    userId: string
    file: File
    validationPolicy?: UploadValidationPolicy
  }): Promise<UploadResponseBody> {
    const file = params.file
    const validationPolicy =
      params.validationPolicy ?? CHAT_ATTACHMENT_UPLOAD_POLICY

    const validationError = getUploadValidationError(file, validationPolicy)
    if (validationError) {
      throw new UploadServiceError(
        validationError === 'File is empty'
          ? 'Uploaded file is empty'
          : validationError,
        400,
      )
    }

    const config = getUploadStorageConfig()
    const key = buildObjectKey(params.userId, file.name)
    const contentType = hasPdfExtension(file.name)
      ? 'application/pdf'
      : file.type || 'application/octet-stream'

    await getUploadClient().put(key, file, {
      contentType,
      contentDisposition: buildContentDisposition(file.name),
    })

    return {
      key,
      url:
        config.publicUrlMode === 'proxy_query'
          ? buildProxyFileUrl(key, config.publicBaseUrl)
          : buildPublicFileUrl(key, config.publicBaseUrl),
      name: file.name,
      size: file.size,
      contentType,
    }
  }
}

export const uploadService = new UploadService()
