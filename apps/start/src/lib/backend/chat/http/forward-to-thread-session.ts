import { getPlatformBindings } from '@/lib/backend/platform/request-scope'

/**
 * Routes an `/api/chat` request to the thread's `ChatThreadSession` Durable
 * Object, or runs it in place when no binding exists (Vitest, scripts).
 *
 * The thread id comes from the `threadId` query param (GET resume, DELETE stop)
 * or the JSON body (POST). Requests without one run locally so the handler can
 * return its usual validation error. The original request, cookies included,
 * is forwarded unchanged: the Durable Object authenticates it itself, so the
 * Worker never has to trust a caller-supplied identity.
 *
 * Durable Objects are placed where they are first used. Chat setup issues
 * dozens of sequential Postgres queries, so the object is pinned near the
 * database with `DURABLE_OBJECT_LOCATION_HINT` instead of near the first
 * visitor. Token streaming then crosses Cloudflare's backbone once.
 */
export async function forwardToChatThreadSession(
  request: Request,
  runLocally: (request: Request) => Promise<Response>,
): Promise<Response> {
  const bindings = getPlatformBindings()
  const namespace = bindings?.CHAT_THREADS
  if (!namespace) return runLocally(request)

  const threadId = await readThreadId(request)
  if (!threadId) return runLocally(request)

  const locationHint = bindings.DURABLE_OBJECT_LOCATION_HINT?.trim()
  const stub = namespace.get(
    namespace.idFromName(threadId),
    locationHint ? { locationHint } : undefined,
  )
  // The Worker sets this header (overwriting any client value) so the session
  // knows its thread after the POST body has been consumed. URI-encoded: the
  // Headers API strips surrounding whitespace, and the session must see the
  // exact id this object was chosen by.
  const forwarded = new Request(request)
  forwarded.headers.set(THREAD_ID_HEADER, encodeURIComponent(threadId))
  return stub.fetch(forwarded)
}

export const THREAD_ID_HEADER = 'x-rift-thread-id'

/** The exact thread id the forwarding Worker routed this request by. */
export function readForwardedThreadId(request: Request): string | null {
  const encoded = request.headers.get(THREAD_ID_HEADER)
  if (!encoded) return null
  try {
    return decodeURIComponent(encoded)
  } catch {
    return null
  }
}

/**
 * Routes by exactly the id the handler will act on: the query param for
 * GET/DELETE and the JSON body for POST (the handler ignores a POST query
 * param, so trusting it would let one thread's turn run in another thread's
 * object).
 */
async function readThreadId(request: Request): Promise<string | null> {
  if (request.method !== 'POST') {
    const fromQuery = new URL(request.url).searchParams.get('threadId')
    return fromQuery && fromQuery.trim() ? fromQuery : null
  }
  try {
    // Read a clone so the original body is still forwarded intact.
    const body = (await request.clone().json()) as { threadId?: unknown }
    // Not trimmed: the handler keys the registry by the raw value.
    return typeof body.threadId === 'string' && body.threadId.trim()
      ? body.threadId
      : null
  } catch {
    return null
  }
}
