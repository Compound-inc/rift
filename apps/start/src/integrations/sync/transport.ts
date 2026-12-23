/**
 * JSON POST to a sync endpoint with backoff on network errors and 5xx.
 *
 * Retrying mutations is safe because the server de-duplicates them by id.
 * A 4xx is final and returned to the caller.
 */

export const RETRY_DELAYS_MS = [250, 1_000, 2_500, 5_000, 10_000] as const

export type PostResult<T> =
  | { readonly ok: true; readonly body: T }
  | { readonly ok: false; readonly status: number; readonly message: string }

export async function postJson<T>(
  fetchImpl: typeof fetch,
  url: string,
  body: unknown,
  isCancelled: () => boolean = () => false,
): Promise<PostResult<T>> {
  let lastError = 'unreachable'
  for (let attempt = 0; ; attempt += 1) {
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (res.ok) return { ok: true, body: (await res.json()) as T }
      if (res.status < 500) return { ok: false, status: res.status, message: `HTTP ${res.status}` }
      lastError = `HTTP ${res.status}`
    } catch (error) {
      lastError = String(error)
    }
    if (isCancelled() || attempt >= RETRY_DELAYS_MS.length) {
      return { ok: false, status: 0, message: lastError }
    }
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]))
  }
}
