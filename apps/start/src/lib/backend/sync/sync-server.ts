import { createHmac, timingSafeEqual } from 'node:crypto'
import { mustGetMutator, mustGetQuery } from '@rocicorp/zero'
import type { ReadonlyJSONValue } from '@rocicorp/zero'
import { addContextToQuery } from '@rocicorp/zero/bindings'
import { zeroNodePg } from '@rocicorp/zero/server/adapters/pg'
import { schema } from '@/integrations/zero/schema'
import type { ZeroContext } from '@/integrations/zero/schema'
import { queries } from '@/integrations/zero/queries'
import { mutators } from '@/integrations/zero/mutators'
import { requireZeroUpstreamPool } from '@/lib/backend/server-effect/infra/zero-upstream-pool'
import { scopesForQuery } from '@/lib/shared/sync/scopes'
import type { SyncScope } from '@/lib/shared/sync/scopes'
import type {
  SyncMutationResult,
  SyncQueryResult,
} from '@/lib/shared/sync/protocol'

/**
 * Server half of Rift sync (replaces zero-cache + /api/zero/*).
 *
 * Queries and mutators keep their existing ZQL definitions in
 * `integrations/zero/`. The server runs them directly against Postgres through
 * Zero's `zeroNodePg` adapter (ZQL compiled to SQL), with the caller's context
 * applied exactly as zero-cache did, so permission filters are unchanged.
 *
 * Each query result carries the scopes it depends on, the current version of
 * those scopes (read before the query, so a concurrent write always shows up
 * as a newer version), and an HMAC signature per scope that lets the SyncHub
 * accept the subscription without another database round trip.
 */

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

export async function runSyncQuery(input: {
  readonly name: string
  readonly args: unknown
  readonly ctx: ZeroContext
}): Promise<SyncQueryResult> {
  const scopes = scopesForQuery(input.name, input.args, input.ctx)
  const versions = await readScopeVersions(scopes)
  const request = mustGetQuery(queries, input.name)(
    input.args as ReadonlyJSONValue | undefined,
  )
  const query = addContextToQuery(request as never, input.ctx)
  const data = (await getDb().run(query as never)) as unknown
  return {
    data: (data ?? null) as ReadonlyJSONValue,
    scopes: scopes.map((scope) => ({
      scope,
      version: versions[scope] ?? 0,
      sig: signScope(input.ctx.userID, scope),
    })),
  }
}

/**
 * Runs a mutator server-side in one transaction. Mirrors Zero's push
 * semantics: app errors thrown by the mutator come back as values, not HTTP
 * failures, so the client can roll back its optimistic write and show the
 * message. Also returns the scopes the transaction bumped, so the caller can
 * refetch exactly what changed before dropping its optimistic state.
 */
export async function runSyncMutation(input: {
  readonly name: string
  readonly args: unknown
  readonly ctx: ZeroContext
}): Promise<SyncMutationResult> {
  const mutator = mustGetMutator(mutators, input.name)
  try {
    const bumped = await getDb().transaction(async (tx) => {
      await mutator.fn({
        args: input.args as never,
        ctx: input.ctx,
        tx: tx as never,
      })
      // The sync trigger records every scope it bumped in this transaction.
      const raw = tx as unknown as {
        dbTransaction: {
          query: (
            sql: string,
            params: readonly unknown[],
          ) => Promise<Iterable<{ scope: string; version: string }>>
        }
      }
      const changed = await raw.dbTransaction.query(
        `select scope, version::text as version
           from sync_scope_versions
          where scope = any(string_to_array(nullif(current_setting('rift.sync_changed', true), ''), ','))`,
        [],
      )
      const scopes: Record<string, number> = {}
      for (const row of changed) scopes[row.scope] = Number(row.version)
      return scopes
    })
    return { type: 'success', scopes: bumped }
  } catch (error) {
    return {
      type: 'error',
      error: {
        type: 'app',
        message: error instanceof Error ? error.message : String(error),
      },
    }
  }
}

function scopeSigningKey(): string {
  const secret = process.env.BETTER_AUTH_SECRET?.trim()
  if (!secret) throw new Error('BETTER_AUTH_SECRET is required for sync')
  return `rift-sync-scope:${secret}`
}

export function signScope(userId: string, scope: SyncScope | string): string {
  return createHmac('sha256', scopeSigningKey())
    .update(`${userId}\n${scope}`)
    .digest('base64url')
}

export function verifyScopeSignature(
  userId: string,
  scope: string,
  sig: string,
): boolean {
  const expected = Buffer.from(signScope(userId, scope))
  const provided = Buffer.from(sig)
  return expected.length === provided.length && timingSafeEqual(expected, provided)
}
