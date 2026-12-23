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

/** Largest query batch the server accepts; the client splits larger queues. */
export const MAX_QUERIES_PER_BATCH = 64

/**
 * Who the client believes it is. The server refuses the request (409) when
 * the session cookie now belongs to someone else, so a request queued or
 * retried across a sign-in or organization switch can never run as the new
 * identity.
 */
export type SyncIdentity = {
  readonly userID: string
  readonly organizationId: string | null
}

export type SyncQueryBatchRequest = {
  readonly identity: SyncIdentity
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
  readonly identity: SyncIdentity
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

// Runtime checks for untrusted input (request bodies, socket frames).

type Untrusted = Record<string, unknown> | null | undefined

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isString = (value: unknown): value is string => typeof value === 'string'

function isIdentity(value: unknown): value is SyncIdentity {
  return (
    isObject(value) &&
    isString(value.userID) &&
    (value.organizationId === null || isString(value.organizationId))
  )
}

export function isQueryBatchRequest(body: unknown): body is SyncQueryBatchRequest {
  const candidate = body as Untrusted
  return (
    isObject(candidate) &&
    isIdentity(candidate.identity) &&
    Array.isArray(candidate.queries) &&
    candidate.queries.length <= MAX_QUERIES_PER_BATCH &&
    candidate.queries.every((query) => isObject(query) && isString(query.key) && isString(query.name))
  )
}

export function isMutationRequest(body: unknown): body is SyncMutationRequest {
  const candidate = body as Untrusted
  return (
    isObject(candidate) &&
    isIdentity(candidate.identity) &&
    isString(candidate.id) &&
    candidate.id.length > 0 &&
    isString(candidate.name)
  )
}

function isGrant(value: unknown): value is SyncScopeGrant {
  return (
    isObject(value) &&
    isString(value.scope) &&
    typeof value.version === 'number' &&
    typeof value.exp === 'number' &&
    isString(value.sig)
  )
}

/** Parses a socket frame from a client; `null` for anything malformed. */
export function parseClientMessage(raw: string): SyncClientMessage | null {
  let message: unknown
  try {
    message = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isObject(message)) return null
  if (message.type === 'ping') return { type: 'ping' }
  if (message.type === 'subscribe' && Array.isArray(message.grants) && message.grants.every(isGrant)) {
    return { type: 'subscribe', grants: message.grants }
  }
  if (message.type === 'unsubscribe' && Array.isArray(message.scopes) && message.scopes.every(isString)) {
    return { type: 'unsubscribe', scopes: message.scopes }
  }
  return null
}
