import type { ReadonlyJSONValue } from '@rocicorp/zero'

/**
 * Wire protocol for Rift sync (see docs/adr/0013-rift-sync.md).
 *
 * HTTP, same origin, cookie-authenticated:
 *   POST /api/sync/query   batch of named queries  -> data + scope grants
 *   POST /api/sync/mutate  one named mutator      -> result + bumped scopes
 * WebSocket:
 *   GET  /api/sync/ws      subscribe to scopes, receive pokes
 */

export const SYNC_SOCKET_PATH = '/api/sync/ws'

/**
 * Set by the Worker on the WebSocket upgrade it forwards to the SyncHub, after
 * authenticating the session. The hub trusts only this header for identity.
 */
export const SYNC_USER_HEADER = 'x-rift-sync-user'

/** Permission to watch a scope, issued with a query result. */
export type SyncScopeGrant = {
  readonly scope: string
  /** Scope version the accompanying data is at least as new as. */
  readonly version: number
  /** Expiry (epoch ms); clients refetch to get fresh grants. */
  readonly exp: number
  /** HMAC over (user id, scope, exp); lets the hub skip a database check. */
  readonly sig: string
}

export type SyncQueryResult = {
  readonly data: ReadonlyJSONValue
  readonly scopes: readonly SyncScopeGrant[]
}

export type SyncQueryBatchRequest = {
  readonly queries: ReadonlyArray<{
    readonly key: string
    readonly name: string
    readonly args: ReadonlyJSONValue | undefined
  }>
}

export type SyncQueryBatchResponse = {
  readonly results: Record<
    string,
    | { readonly ok: true; readonly result: SyncQueryResult }
    | { readonly ok: false; readonly error: string }
  >
}

export type SyncMutationRequest = {
  readonly id: string
  readonly name: string
  readonly args: ReadonlyJSONValue | undefined
}

/** Same shape Zero's MutatorResultDetails used, so UI result checks keep working. */
export type SyncMutationResult =
  | {
      readonly type: 'success'
      /** Scopes the transaction bumped, with their new versions. */
      readonly scopes: Readonly<Record<string, number>>
    }
  | {
      readonly type: 'error'
      readonly error: { readonly type: 'app' | 'transport'; readonly message: string }
    }

export type SyncClientMessage =
  | { readonly type: 'subscribe'; readonly grants: readonly SyncScopeGrant[] }
  | { readonly type: 'unsubscribe'; readonly scopes: readonly string[] }
  | { readonly type: 'ping' }

export type SyncServerMessage =
  /** These scopes now have these versions; refetch queries that depend on them. */
  | { readonly type: 'poke'; readonly scopes: Readonly<Record<string, number>> }
  | { readonly type: 'pong' }
