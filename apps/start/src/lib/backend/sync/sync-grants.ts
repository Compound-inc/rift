import { createHmac, timingSafeEqual } from 'node:crypto'
import { requireZeroUpstreamPool } from '@/lib/backend/server-effect/infra/zero-upstream-pool'
import type { SyncScopeGrant } from '@/lib/shared/sync/protocol'

/**
 * Scope versions and signed scope grants: everything both the sync endpoints
 * and the SyncHub need, kept apart from the query and mutation code so the
 * hub does not load mutators, chat hooks or RAG cleanup.
 */

export const GRANT_TTL_MS = 24 * 60 * 60 * 1000

/** Current version of each scope (0 for scopes never bumped). */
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

/**
 * The scopes a query result is granted. A refused scope (an org the caller
 * left, a project no longer visible) would leave the query with nothing to
 * wake it when access returns, so it is replaced by the caller's own `user:`
 * scope, which membership changes bump.
 */
export function grantedScopes(
  declared: readonly string[],
  allowed: ReadonlySet<string>,
  userScope: string,
): string[] {
  const granted = declared.filter((scope) => allowed.has(scope))
  if (granted.length < declared.length && !granted.includes(userScope)) granted.push(userScope)
  return granted
}
