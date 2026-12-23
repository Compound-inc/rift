import type {
  R2BucketLike,
  WorkersAiLike,
} from '@/lib/backend/platform/bindings'
import { readUploadPublicBaseUrl } from '@/lib/backend/upload/storage-config'
import { verifyStorageKeySignature } from '@/lib/backend/upload/upload.service'

/**
 * Document → markdown through the Worker's own Workers AI binding.
 *
 * This replaces the separate `workers/markdown-converter` Worker on Cloudflare
 * deployments: same `AI.toMarkdown` call, minus an HTTP hop and a shared
 * secret. Files we stored ourselves are read straight from the R2 binding
 * rather than fetched back through our public or proxy URL, which would
 * re-enter this Worker.
 */
export type WorkersAiMarkdownResult =
  | { readonly ok: true; readonly markdown: string; readonly tokens: number }
  | { readonly ok: false; readonly status: number; readonly error: string }

export async function convertWithWorkersAi(input: {
  readonly ai: WorkersAiLike
  readonly uploads: R2BucketLike | undefined
  readonly fileUrl: string
  readonly fileName: string
  readonly signal: AbortSignal
}): Promise<WorkersAiMarkdownResult> {
  const blob = await loadSourceBlob(input)
  if (!blob) {
    return { ok: false, status: 400, error: 'Failed to fetch source file' }
  }

  const result = await input.ai.toMarkdown({ name: input.fileName, blob })
  if (result.format === 'error') {
    return { ok: false, status: 422, error: result.error }
  }
  return { ok: true, markdown: result.data, tokens: result.tokens ?? 0 }
}

/**
 * `AI.toMarkdown` picks its converter from the blob's MIME type and rejects an
 * empty one. Bodies read from R2 (and some HTTP responses) carry no type, so
 * fall back to the stored content type, then the file extension.
 */
const MIME_BY_EXTENSION: Record<string, string> = {
  pdf: 'application/pdf',
  md: 'text/markdown',
  markdown: 'text/markdown',
  txt: 'text/plain',
  csv: 'text/csv',
  html: 'text/html',
  htm: 'text/html',
  xml: 'application/xml',
  json: 'application/json',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  odt: 'application/vnd.oasis.opendocument.text',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  svg: 'image/svg+xml',
}

export function inferMimeType(fileName: string): string | undefined {
  const extension = fileName.trim().toLowerCase().split('.').pop()
  return extension ? MIME_BY_EXTENSION[extension] : undefined
}

async function loadSourceBlob(input: {
  readonly uploads: R2BucketLike | undefined
  readonly fileUrl: string
  readonly fileName: string
  readonly signal: AbortSignal
}): Promise<Blob | null> {
  const key = input.uploads ? resolveOwnStorageKey(input.fileUrl) : null
  if (key && input.uploads) {
    const object = await input.uploads.get(key)
    if (object) {
      const bytes = await new Response(object.body).arrayBuffer()
      return withType(bytes, object.httpMetadata?.contentType, input.fileName)
    }
  }

  const response = await fetch(input.fileUrl, { signal: input.signal })
  if (!response.ok) return null
  return withType(
    await response.arrayBuffer(),
    response.headers.get('content-type'),
    input.fileName,
  )
}

function withType(
  bytes: ArrayBuffer,
  declared: string | null | undefined,
  fileName: string,
): Blob {
  const type =
    declared && declared !== 'application/octet-stream'
      ? declared.split(';')[0].trim()
      : (inferMimeType(fileName) ?? declared ?? 'application/octet-stream')
  return new Blob([bytes], { type })
}

/**
 * Maps a URL produced by `uploadService.upload` back to its object key:
 * either the signed proxy (`/api/files/object?key=...&sig=...`) or a path
 * under the public R2 base URL. Anything else is fetched over HTTP.
 *
 * Reading through the binding bypasses the proxy's signature check, so it is
 * repeated here: the URL is client-supplied, and without this a user could
 * convert someone else's private file by guessing or leaking its key. Public
 * base URL objects are readable by anyone anyway.
 */
export function resolveOwnStorageKey(fileUrl: string): string | null {
  let url: URL
  try {
    url = new URL(fileUrl)
  } catch {
    return null
  }
  if (url.pathname.replace(/\/$/, '').endsWith('/api/files/object')) {
    const key = url.searchParams.get('key')
    const signature = url.searchParams.get('sig')
    if (!key || !signature) return null
    return verifyStorageKeySignature({ key, signature }) ? key : null
  }
  const publicBase = readUploadPublicBaseUrl()?.replace(/\/$/, '')
  if (publicBase && fileUrl.startsWith(`${publicBase}/`)) {
    return decodeURIComponent(fileUrl.slice(publicBase.length + 1).split('?')[0])
  }
  return null
}
