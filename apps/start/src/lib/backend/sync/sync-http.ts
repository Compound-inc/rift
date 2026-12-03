import { Effect } from 'effect'
import type { ZeroContext } from '@/integrations/zero/schema'
import { requireAppUserAuth } from '@/lib/backend/server-effect/http/server-auth'
import { getPlatformBindings, keepAlive } from '@/lib/backend/platform/request-scope'
import { SYNC_HUB_NAME, nudgeSyncHub } from './nudge'
import { kickMemoryPurge } from '@/lib/backend/chat/runtime/memory-purge-runtime'
import { RagIndexerService, purgeDeletedThreadDocuments } from '@/lib/backend/rag'
import { runUpstreamPostgresEffect } from '@/lib/backend/server-effect/runtime/upstream-postgres-runtime'
import { emitWideErrorEvent } from '@/lib/backend/chat/observability/wide-event'
import { ChatErrorCode } from '@/lib/shared/chat-contracts/error-codes'
import type {
  SyncMutationRequest,
  SyncQueryBatchRequest,
  SyncQueryBatchResponse,
} from '@/lib/shared/sync/protocol'
import { runSyncMutation, runSyncQuery } from './sync-server'

/**
 * HTTP handlers for Rift sync. Kept framework-agnostic (Request -> Response)
 * like the chat handlers; the TanStack routes only delegate here.
 */

const MAX_QUERIES_PER_BATCH = 64

class SyncUnauthorizedError extends Error {}

/**
 * Sync endpoints are same-origin, so the Better Auth session cookie is all
 * that is needed (zero-cache needed cookie forwarding or bearer tokens because
 * it lived on another host).
 */
async function resolveContext(request: Request): Promise<ZeroContext> {
  const auth = await Effect.runPromise(
    requireAppUserAuth({
      headers: request.headers,
      onUnauthorized: () => new SyncUnauthorizedError('Unauthorized'),
    }),
  ).catch((error) => {
    throw error instanceof SyncUnauthorizedError
      ? error
      : new SyncUnauthorizedError(String(error))
  })
  return auth.organizationId
    ? {
        userID: auth.userId,
        organizationId: auth.organizationId,
        isAnonymous: auth.isAnonymous,
      }
    : { userID: auth.userId, isAnonymous: auth.isAnonymous }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  })
}

export async function handleSyncQuery(request: Request): Promise<Response> {
  let ctx: ZeroContext
  try {
    ctx = await resolveContext(request)
  } catch {
    return json({ error: 'Unauthorized' }, 401)
  }
  const body = (await request.json().catch(() => null)) as SyncQueryBatchRequest | null
  if (!body || !Array.isArray(body.queries) || body.queries.length > MAX_QUERIES_PER_BATCH) {
    return json({ error: 'Invalid query batch' }, 400)
  }

  const results: Record<string, SyncQueryBatchResponse['results'][string]> = {}
  await Promise.all(
    body.queries.map(async (query) => {
      try {
        results[query.key] = {
          ok: true,
          result: await runSyncQuery({ name: query.name, args: query.args, ctx }),
        }
      } catch (error) {
        results[query.key] = {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        }
      }
    }),
  )
  return json({ results } satisfies SyncQueryBatchResponse)
}

export async function handleSyncMutate(request: Request): Promise<Response> {
  let ctx: ZeroContext
  try {
    ctx = await resolveContext(request)
  } catch {
    return json({ error: 'Unauthorized' }, 401)
  }
  const body = (await request.json().catch(() => null)) as SyncMutationRequest | null
  if (!body || typeof body.name !== 'string') {
    return json({ error: 'Invalid mutation' }, 400)
  }

  const result = await runSyncMutation({ name: body.name, args: body.args, ctx })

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

  if (result.type === 'success') {
    nudgeSyncHub()
    runMutationFollowUps({ name: body.name, args: body.args, ctx, requestId: body.id })
  }
  return json(result)
}

/** Server-only work that must happen after specific mutations commit. */
function runMutationFollowUps(input: {
  readonly name: string
  readonly args: unknown
  readonly ctx: ZeroContext
  readonly requestId: string
}) {
  if (input.name !== 'threads.delete') return
  const threadId = (input.args as { threadId?: unknown } | undefined)?.threadId
  if (typeof threadId !== 'string') return
  kickMemoryPurge()
  // The delete already succeeded; a failed cleanup only leaves orphan vectors.
  keepAlive(
    runUpstreamPostgresEffect(
      purgeDeletedThreadDocuments({
        userId: input.ctx.userID,
        threadIds: [threadId],
      }).pipe(
        Effect.provide(RagIndexerService.layer),
        Effect.catch((error) =>
          Effect.logWarning('rag_thread_vector_cleanup_failed', {
            requestId: input.requestId,
            threadIds: [threadId],
            cause: String(error),
          }),
        ),
      ),
    ),
  )
}

/** Authenticates the WebSocket upgrade, then hands it to the SyncHub. */
export async function handleSyncSocket(request: Request): Promise<Response> {
  if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
    return new Response('Expected WebSocket', { status: 426 })
  }
  let ctx: ZeroContext
  try {
    ctx = await resolveContext(request)
  } catch {
    return new Response('Unauthorized', { status: 401 })
  }
  const namespace = getPlatformBindings()?.SYNC_HUB
  if (!namespace) return new Response('Sync hub unavailable', { status: 503 })
  const stub = namespace.get(namespace.idFromName(SYNC_HUB_NAME))
  const forwarded = new Request(request)
  // Identity is set here, after authentication; the hub trusts only this.
  forwarded.headers.set(SYNC_USER_HEADER, ctx.userID)
  return stub.fetch(forwarded)
}

export const SYNC_USER_HEADER = 'x-rift-sync-user'
