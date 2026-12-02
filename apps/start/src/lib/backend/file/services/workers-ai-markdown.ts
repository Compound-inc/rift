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

async function loadSourceBlob(input: {
  readonly uploads: R2BucketLike | undefined
  readonly fileUrl: string
  readonly signal: AbortSignal
}): Promise<Blob | null> {
  const key = input.uploads ? resolveOwnStorageKey(input.fileUrl) : null
  if (key && input.uploads) {
    const object = await input.uploads.get(key)
    if (object) return new Response(object.body).blob()
  }

  const response = await fetch(input.fileUrl, { signal: input.signal })
  return response.ok ? response.blob() : null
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
