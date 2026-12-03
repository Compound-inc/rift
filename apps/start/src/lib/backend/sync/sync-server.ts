import { createHmac, timingSafeEqual } from 'node:crypto'
import { Effect } from 'effect'
import { mustGetMutator } from '@rocicorp/zero'
import type { ReadonlyJSONValue, ServerTransaction } from '@rocicorp/zero'
import { zeroNodePg } from '@rocicorp/zero/server/adapters/pg'
import { schema } from '@/integrations/zero/schema'
import type { ZeroContext } from '@/integrations/zero/schema'
import { mutators } from '@/integrations/zero/mutators'
import { projectVisibleToCaller } from '@/integrations/zero/project-access'
import { zql } from '@/integrations/zero/zql'
import { kickMemoryPurge } from '@/lib/backend/chat/runtime/memory-purge-runtime'
import { RagIndexerService, purgeDeletedThreadDocuments } from '@/lib/backend/rag'
import { runUpstreamPostgresEffect } from '@/lib/backend/server-effect/runtime/upstream-postgres-runtime'
import { nudgeSyncHub } from './nudge'
import { requireZeroUpstreamPool } from '@/lib/backend/server-effect/infra/zero-upstream-pool'
import { keepAlive } from '@/lib/backend/platform/request-scope'
import { scopesForQuery } from '@/lib/shared/sync/scopes'
import { compileQuery, namedQuery } from '@/lib/shared/sync/named-query'
import { emitWideErrorEvent } from '@/lib/backend/chat/observability/wide-event'
import { ChatErrorCode } from '@/lib/shared/chat-contracts/error-codes'
import type {
  SyncMutationResult,
  SyncQueryResult,
  SyncScopeGrant,
} from '@/lib/shared/sync/protocol'

/**
 * Server half of Rift sync (replaces zero-cache and its /api/zero/* endpoints).
 *
 * Queries and mutators keep their ZQL definitions in `integrations/zero/`.
 * The server runs them directly against Postgres through Zero's `zeroNodePg`
 * adapter (ZQL compiled to SQL), with the caller's context applied exactly as
 * zero-cache did, so permission filters are unchanged.
 *
 * Each query result carries the scopes it depends on, the version of each
 * scope (read before the query runs, so any concurrent write shows up as a
 * newer version later) and a signed, expiring grant that lets the SyncHub
 * accept a subscription without touching the database. Grants for scopes
 * named by client arguments (a thread id, a project id, an org id) are only
 * issued after checking the caller may see that object.
 */

const GRANT_TTL_MS = 24 * 60 * 60 * 1000
const DEDUP_RETENTION = "interval '2 days'"

type QueryOutcome =
  | { readonly ok: true; readonly result: SyncQueryResult }
  | { readonly ok: false; readonly error: string }

const createDb = () => zeroNodePg(schema, requireZeroUpstreamPool())
let db: ReturnType<typeof createDb> | undefined
function getDb(): ReturnType<typeof createDb> {
  // The pool is a request-scoped facade (see zero-upstream-pool.ts), so one
  // adapter instance can be shared across requests.
  if (!db) db = createDb()
  return db
}

export async function readScopeVersions(
  scopes: readonly string[],
): Promise<Record<string, number>> {
  if (scopes.length === 0) return {}
  const result = await requireZeroUpstreamPool().query<{
    scope: string
    version: string
  }>(
    'select scope, version::text as version from sync_scope_versions where scope = any($1::text[])',
    [scopes],
  )
  const versions: Record<string, number> = {}
  for (const scope of scopes) versions[scope] = 0
  for (const row of result.rows) versions[row.scope] = Number(row.version)
  return versions
}

function splitScope(scope: string): [string, string] {
  const index = scope.indexOf(':')
  return index < 0 ? [scope, ''] : [scope.slice(0, index), scope.slice(index + 1)]
}

/**
 * Which of `scopes` the caller may watch. `user:` must be the caller; the
 * others are checked against the database in at most three queries.
 */
async function authorizeScopes(
  scopes: readonly string[],
  ctx: ZeroContext,
): Promise<Set<string>> {
  const allowed = new Set<string>()
  const threads: string[] = []
  const projects: string[] = []
  const orgs: string[] = []
  for (const scope of scopes) {
    const [kind, id] = splitScope(scope)
    if (!id) continue
    if (kind === 'user') {
      if (id === ctx.userID) allowed.add(scope)
    } else if (kind === 'thread') threads.push(id)
    else if (kind === 'project') projects.push(id)
    else if (kind === 'org' || kind === 'billing') orgs.push(id)
  }

  const pool = requireZeroUpstreamPool()
  const none = { rows: [] as Array<{ id: string }> }
  const [threadRows, projectRows, orgRows] = await Promise.all([
    threads.length
      ? pool.query<{ id: string; user_id: string }>(
          'select thread_id as id, user_id from threads where thread_id = any($1::text[])',
          [threads],
        )
      : { rows: [] as Array<{ id: string; user_id: string }> },
    // The same predicate the project queries filter with, so a grant can
    // never be broader than what the caller's queries return.
    projects.length
      ? getDb().run(
          zql.project.where('id', 'IN', projects).where(projectVisibleToCaller(ctx)),
        )
      : [],
    orgs.length
      ? pool.query<{ id: string }>(
          'select "organizationId" as id from member where "organizationId" = any($1::text[]) and "userId" = $2',
          [orgs, ctx.userID],
        )
      : none,
  ])
  // A thread that does not exist yet is grantable: its first queries run
  // before `threads.create` commits, and ids are random UUIDs. Only someone
  // else's existing thread is refused.
  const foreignThreads = new Set(
    threadRows.rows.filter((row) => row.user_id !== ctx.userID).map((row) => row.id),
  )
  const visibleProjects = new Set(projectRows.map((row) => row.id))
  const memberOrgs = new Set(orgRows.rows.map((row) => row.id))
  for (const scope of scopes) {
    const [kind, id] = splitScope(scope)
    if (kind === 'thread' && !foreignThreads.has(id)) allowed.add(scope)
    if (kind === 'project' && visibleProjects.has(id)) allowed.add(scope)
    if ((kind === 'org' || kind === 'billing') && memberOrgs.has(id)) allowed.add(scope)
  }
  return allowed
}

/**
 * Runs a batch of named queries for one caller. Scope versions are read once
 * for the whole batch, before any query runs.
 */
export async function runSyncQueries(
  batch: ReadonlyArray<{ readonly key: string; readonly name: string; readonly args: unknown }>,
  ctx: ZeroContext,
): Promise<Record<string, QueryOutcome>> {
  const planned = batch.map((query) => {
    try {
      return { query, scopes: scopesForQuery(query.name, query.args, ctx), error: undefined }
    } catch (error) {
      return { query, scopes: undefined, error: error instanceof Error ? error.message : String(error) }
    }
  })
  const allScopes = [...new Set(planned.flatMap((p) => p.scopes ?? []))]
  const [versions, allowed] = await Promise.all([
    readScopeVersions(allScopes),
    authorizeScopes(allScopes, ctx),
  ])
  const exp = Date.now() + GRANT_TTL_MS

  const results: Record<string, QueryOutcome> = {}
  await Promise.all(
    planned.map(async (plan) => {
      if (!plan.scopes) {
        results[plan.query.key] = { ok: false, error: plan.error ?? 'unknown_query' }
        return
      }
      try {
        const query = compileQuery(namedQuery(plan.query.name, plan.query.args), ctx)
        const data = (await getDb().run(query as never)) as unknown
        const grants: SyncScopeGrant[] = plan.scopes
          .filter((scope) => allowed.has(scope))
          .map((scope) => ({
            scope,
            version: versions[scope] ?? 0,
            exp,
            sig: signScope(ctx.userID, scope, exp),
          }))
        results[plan.query.key] = {
          ok: true,
          result: { data: (data ?? null) as ReadonlyJSONValue, scopes: grants },
        }
      } catch (error) {
        results[plan.query.key] = { ok: false, error: describeError(error) }
      }
    }),
  )
  return results
}

/** Thrown for failures worth retrying (connection loss, deadlock, overload). */
export class TransientSyncError extends Error {}

/** Rows of a raw SQL statement inside a mutation's transaction. */
async function rows(
  tx: ServerTransaction<typeof schema, unknown>,
  sql: string,
  params: unknown[],
): Promise<Array<Record<string, unknown>>> {
  return [...(await tx.dbTransaction.query(sql, params))]
}

/**
 * Runs a mutator server-side in one transaction.
 *
 * - Mirrors Zero's push semantics: app errors thrown by the mutator come back
 *   as values, so the client can roll back its optimistic write and show them.
 * - De-duplicates by (user, mutation id) (`sync_mutation_results`, written in
 *   the same transaction): a retry after a lost response returns the original
 *   outcome instead of applying the mutation twice.
 * - Returns the scopes the transaction bumped with their new versions (read
 *   after commit, since bumps happen at commit), so the client can refetch
 *   exactly what changed before dropping its optimistic state.
 * - The first application (never a replay) runs the mutator's `afterCommit`
 *   hook as soon as the commit returns, then nudges the SyncHub.
 */
export async function runSyncMutation(input: MutationInput): Promise<SyncMutationResult> {
  let mutator: { fn: (input: { args: never; ctx: ZeroContext; tx: never }) => Promise<void> }
  try {
    mutator = mustGetMutator(mutators, input.name) as unknown as typeof mutator
  } catch {
    return { type: 'error', error: { type: 'app', message: 'unknown_mutator' } }
  }
  const hooks = MUTATION_HOOKS[input.name]

  let outcome: { readonly scopes: string[]; readonly applied: boolean }
  try {
    outcome = await getDb().transaction(async (tx) => {
      const claimed = await rows(
        tx,
        `insert into sync_mutation_results (id, user_id, result)
         values ($1, $2, '{}'::jsonb) on conflict (user_id, id) do nothing returning id`,
        [input.id, input.ctx.userID],
      )
      if (claimed.length === 0) {
        const [previous] = await rows(
          tx,
          'select result from sync_mutation_results where user_id = $1 and id = $2',
          [input.ctx.userID, input.id],
        )
        const scopes = (previous?.result as { scopes?: string[] } | undefined)?.scopes ?? []
        return { scopes: scopes.slice(), applied: false }
      }

      await mutator.fn({ args: input.args as never, ctx: input.ctx, tx: tx as never })

      const [setting] = await rows(
        tx,
        "select coalesce(current_setting('rift.sync_changed', true), '') as scopes",
        [],
      )
      const scopes = String(setting?.scopes ?? '').split(',').filter(Boolean)
      await rows(
        tx,
        'update sync_mutation_results set result = $3::jsonb where user_id = $1 and id = $2',
        [input.ctx.userID, input.id, JSON.stringify({ scopes })],
      )
      return { scopes, applied: true }
    })
  } catch (error) {
    if (isTransientDatabaseError(error)) throw new TransientSyncError(describeError(error))
    const message = describeError(error)
    hooks?.onError?.(input, message)
    return { type: 'error', error: { type: 'app', message } }
  }

  // Before anything that can fail: a retry would find the receipt and skip it.
  if (outcome.applied) hooks?.afterCommit?.(input)
  const versions = await readScopeVersions(outcome.scopes)
  if (outcome.applied) {
    nudgeSyncHub(versions)
    if (Math.random() < 0.01) keepAlive(pruneMutationResults())
  }
  return { type: 'success', scopes: versions }
}

type MutationInput = {
  readonly id: string
  readonly name: string
  readonly args: unknown
  readonly ctx: ZeroContext
}

/**
 * Server-only behaviour of specific mutators. Hooks run detached
 * (`keepAlive`) and must not throw; failures only log.
 */
type MutationHooks = {
  /** After the first commit of this mutation (never on a replay). */
  readonly afterCommit?: (input: MutationInput) => void
  /** After the mutator rejected the change with an app error. */
  readonly onError?: (input: MutationInput, message: string) => void
}

/** Thread deletion: purge memories and the thread's attachment vectors. */
function purgeDeletedThread({ id, args, ctx }: MutationInput) {
  const threadId = (args as { threadId?: unknown } | undefined)?.threadId
  if (typeof threadId !== 'string') return
  kickMemoryPurge()
  // A failed cleanup only leaves orphan vectors (see rag-cleanup.ts).
  keepAlive(
    runUpstreamPostgresEffect(
      purgeDeletedThreadDocuments({ userId: ctx.userID, threadIds: [threadId] }).pipe(
        Effect.provide(RagIndexerService.layer),
        Effect.catch((error) =>
          Effect.logWarning('rag_thread_vector_cleanup_failed', {
            requestId: id,
            threadIds: [threadId],
            cause: String(error),
          }),
        ),
      ),
    ),
  )
}

/** Branch switches race with generation; conflicts feed the chat error telemetry. */
function reportBranchConflict({ id, name, ctx }: MutationInput, message: string) {
  if (!message.includes('branch_version_conflict')) return
  keepAlive(
    Effect.runPromise(
      emitWideErrorEvent({
        eventName: 'chat.branch.version.conflict',
        route: '/api/sync/mutate',
        requestId: id,
        userId: ctx.userID,
        errorCode: ChatErrorCode.BranchVersionConflict,
        errorTag: 'BranchVersionConflictError',
        message: 'branch_version_conflict',
        retryable: true,
        cause: `sync_mutator_${name}`,
      }),
    ),
  )
}

const MUTATION_HOOKS: Partial<Record<string, MutationHooks>> = {
  'threads.delete': { afterCommit: purgeDeletedThread },
  'threads.selectBranchChild': { onError: reportBranchConflict },
  'threads.activateBranchPath': { onError: reportBranchConflict },
}

async function pruneMutationResults() {
  await requireZeroUpstreamPool()
    .query(`delete from sync_mutation_results where created_at < now() - ${DEDUP_RETENTION}`)
    .catch(() => undefined)
}

type PgError = { code?: unknown; severity?: unknown }

function isDatabaseError(error: unknown): error is PgError {
  return (
    typeof error === 'object' &&
    error !== null &&
    typeof (error as PgError).code === 'string' &&
    typeof (error as PgError).severity === 'string'
  )
}

/** SQLSTATE classes worth a retry: connection, conflict, resources, shutdown. */
function isTransientDatabaseError(error: unknown): boolean {
  if (error instanceof Error && /Connection terminated|ECONNRESET|ETIMEDOUT/i.test(error.message)) {
    return true
  }
  if (!isDatabaseError(error)) return false
  const code = String(error.code)
  return ['08', '40', '53', '57'].some((klass) => code.startsWith(klass))
}

/** Mutator messages are app error codes; database errors are never echoed. */
function describeError(error: unknown): string {
  if (isDatabaseError(error)) return `database_error:${String(error.code)}`
  return error instanceof Error ? error.message : String(error)
}

function scopeSigningKey(): string {
  const secret = process.env.BETTER_AUTH_SECRET?.trim()
  if (!secret) throw new Error('BETTER_AUTH_SECRET is required for sync')
  return `rift-sync-scope:${secret}`
}

export function signScope(userId: string, scope: string, exp: number): string {
  return createHmac('sha256', scopeSigningKey())
    .update(`${userId}\n${scope}\n${exp}`)
    .digest('base64url')
}

export function verifyScopeGrant(
  userId: string,
  grant: Pick<SyncScopeGrant, 'scope' | 'exp' | 'sig'>,
): boolean {
  if (typeof grant.exp !== 'number' || grant.exp < Date.now()) return false
  const expected = Buffer.from(signScope(userId, grant.scope, grant.exp))
  const provided = Buffer.from(String(grant.sig))
  return expected.length === provided.length && timingSafeEqual(expected, provided)
}
