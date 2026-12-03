import { Effect } from 'effect'
import type { ZeroContext } from '@/integrations/zero/schema'
import { requireAppUserAuth } from '@/lib/backend/server-effect/http/server-auth'
import { getPlatformBindings, keepAlive } from '@/lib/backend/platform/request-scope'
import { emitWideErrorEvent } from '@/lib/backend/chat/observability/wide-event'
import { ChatErrorCode } from '@/lib/shared/chat-contracts/error-codes'
import { SYNC_USER_HEADER } from '@/lib/shared/sync/protocol'
import type {
  SyncMutationRequest,
  SyncQueryBatchRequest,
  SyncQueryBatchResponse,
} from '@/lib/shared/sync/protocol'
import { SYNC_HUB_NAME } from './nudge'
import { TransientSyncError, runSyncMutation, runSyncQueries } from './sync-server'

/**
 * HTTP handlers for Rift sync. Kept framework-agnostic (Request -> Response)
 * like the chat handlers; the TanStack routes only delegate here.
 */

const MAX_QUERIES_PER_BATCH = 64

class SyncUnauthorizedError extends Error {}

/**
 * Resolves the caller from the Better Auth session cookie (sync endpoints are
 * same-origin, so nothing else is needed). No session is a 401; a failed
 * session lookup (database down) is a retryable 503, so clients keep their
 * state instead of treating it as a sign-out.
 */
async function authenticate(request: Request): Promise<ZeroContext | Response> {
  try {
    const auth = await Effect.runPromise(
      requireAppUserAuth({
        headers: request.headers,
        onUnauthorized: () => new SyncUnauthorizedError('Unauthorized'),
      }),
    )
    return auth.organizationId
      ? { userID: auth.userId, organizationId: auth.organizationId, isAnonymous: auth.isAnonymous }
      : { userID: auth.userId, isAnonymous: auth.isAnonymous }
  } catch (error) {
    if (error instanceof SyncUnauthorizedError) return json({ error: 'Unauthorized' }, 401)
    console.warn('[sync] session lookup failed', error)
    return json({ error: 'Temporarily unavailable', retryable: true }, 503)
  }
}

/** Requests may only come from this app's own pages (cookie auth, CSRF). */
function isCrossSite(request: Request): boolean {
  const origin = request.headers.get('origin')
  return Boolean(origin && origin !== new URL(request.url).origin)
}

/**
 * Shared preamble of the JSON endpoints: CSRF guard (JSON only, so no
 * simple-request form posts, and same Origin), authentication, body parsing
 * and validation. Returns the caller and body, or the error response.
 */
async function readSyncRequest<T>(
  request: Request,
  isValid: (body: unknown) => body is T,
): Promise<{ readonly ctx: ZeroContext; readonly body: T } | Response> {
  const type = request.headers.get('content-type') ?? ''
  if (!type.toLowerCase().startsWith('application/json')) {
    return json({ error: 'Expected application/json' }, 415)
  }
  if (isCrossSite(request)) return json({ error: 'Cross-site request' }, 403)
  const ctx = await authenticate(request)
  if (ctx instanceof Response) return ctx
  const body: unknown = await request.json().catch(() => null)
  if (!isValid(body)) return json({ error: 'Invalid request body' }, 400)
  return { ctx, body }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  })
}

const isQueryBatch = (body: unknown): body is SyncQueryBatchRequest =>
  Array.isArray((body as SyncQueryBatchRequest | null)?.queries) &&
  (body as SyncQueryBatchRequest).queries.length <= MAX_QUERIES_PER_BATCH

const isMutation = (body: unknown): body is SyncMutationRequest => {
  const candidate = body as SyncMutationRequest | null
  return typeof candidate?.name === 'string' && typeof candidate.id === 'string' && !!candidate.id
}

export async function handleSyncQuery(request: Request): Promise<Response> {
  const parsed = await readSyncRequest(request, isQueryBatch)
  if (parsed instanceof Response) return parsed
  const results = await runSyncQueries(parsed.body.queries, parsed.ctx)
  return json({ results } satisfies SyncQueryBatchResponse)
}

export async function handleSyncMutate(request: Request): Promise<Response> {
  const parsed = await readSyncRequest(request, isMutation)
  if (parsed instanceof Response) return parsed
  const { ctx, body } = parsed

  let result: Awaited<ReturnType<typeof runSyncMutation>>
  try {
    result = await runSyncMutation({ id: body.id, name: body.name, args: body.args, ctx })
  } catch (error) {
    if (error instanceof TransientSyncError) {
      // Safe to retry: the server de-duplicates by mutation id.
      return json({ error: 'Temporarily unavailable', retryable: true }, 503)
    }
    throw error
  }

  if (result.type === 'error' && result.error.message.includes('branch_version_conflict')) {
    keepAlive(
      Effect.runPromise(
        emitWideErrorEvent({
          eventName: 'chat.branch.version.conflict',
          route: '/api/sync/mutate',
          requestId: body.id,
          userId: ctx.userID,
          errorCode: ChatErrorCode.BranchVersionConflict,
          errorTag: 'BranchVersionConflictError',
          message: 'branch_version_conflict',
          retryable: true,
          cause: `sync_mutator_${body.name}`,
        }),
      ),
    )
  }
  return json(result)
}

/** Authenticates the WebSocket upgrade, then hands it to the SyncHub. */
export async function handleSyncSocket(request: Request): Promise<Response> {
  if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
    return new Response('Expected WebSocket', { status: 426 })
  }
  if (isCrossSite(request)) return new Response('Cross-site WebSocket', { status: 403 })
  const ctx = await authenticate(request)
  if (ctx instanceof Response) return ctx
  const namespace = getPlatformBindings()?.SYNC_HUB
  if (!namespace) return new Response('Sync hub unavailable', { status: 503 })
  const forwarded = new Request(request)
  // Identity is set here, after authentication; the hub trusts only this.
  forwarded.headers.set(SYNC_USER_HEADER, ctx.userID)
  return namespace.get(namespace.idFromName(SYNC_HUB_NAME)).fetch(forwarded)
}
