import { addContextToQuery } from '@rocicorp/zero/bindings'
import { schema } from '@/integrations/zero/schema'
import type { ZeroContext } from '@/integrations/zero/schema'
import { mutators } from '@/integrations/zero/mutators'
import { mustGetMutator } from '@rocicorp/zero'
import type {
  SyncMutationResult,
  SyncQueryBatchResponse,
  SyncScopeGrant,
  SyncServerMessage,
} from '@/lib/shared/sync/protocol'
import { SYNC_SOCKET_PATH } from '@/lib/shared/sync/protocol'
import { applyQuery } from './ast-eval'
import { SnapshotStore } from './persistence'
import type { AST, Row } from './ast-eval'

/**
 * Rift sync client (replaces the Zero client and zero-cache).
 *
 * Model:
 * - Each named query the UI uses has an entry holding the latest **server
 *   snapshot** (authoritative, permission-filtered) plus the scopes it depends
 *   on and their versions.
 * - Mutators run twice, like in Zero: first here against a client transaction
 *   (recording table writes as **pending ops**), then on the server. Views are
 *   the snapshot with pending ops replayed on top, re-filtered and re-sorted
 *   with the query's own AST, so optimistic changes show up instantly.
 * - When the server confirms a mutation it returns the scopes it bumped; the
 *   affected queries are refetched and only then is the pending op dropped, so
 *   the UI never flickers back to the old state.
 * - A WebSocket to the SyncHub delivers **pokes** (scope -> version) for
 *   changes made elsewhere (other tabs, devices, the chat backend); queries
 *   depending on a newer version refetch.
 */

export type QueryRequestLike = {
  readonly query: { readonly queryName: string }
  readonly args: unknown
}
export type MutatorRequestLike = {
  readonly mutator: { readonly mutatorName: string }
  readonly args: unknown
}

export type ResultType = 'complete' | 'unknown'
export type QueryView = readonly [data: unknown, details: { readonly type: ResultType }]

export type MutationPhaseResult =
  | { readonly type: 'success' }
  | {
      readonly type: 'error'
      readonly error: { readonly type: 'app' | 'transport'; readonly message: string }
    }

type Op = {
  readonly table: string
  readonly kind: 'insert' | 'upsert' | 'update' | 'delete'
  readonly value: Row
}

type Pending = {
  readonly id: string
  readonly ops: Op[]
  /**
   * After the server confirmed the mutation: query key -> lowest fetch
   * sequence that was issued after the commit. Each must be answered before
   * the optimistic ops can be dropped. `null` while still in flight.
   */
  awaiting: Map<string, number> | null
  confirmedAt: number
}

type Entry = {
  readonly key: string
  readonly name: string
  readonly args: unknown
  readonly ast: AST
  readonly singular: boolean
  /** alias -> table, recursively, for patching nested related rows. */
  readonly related: RelatedTree
  serverData: unknown
  hasServerData: boolean
  complete: boolean
  scopes: Map<string, number>
  grants: SyncScopeGrant[]
  refCount: number
  stale: boolean
  lastUsed: number
  /** Sequence of the newest fetch issued / applied, so late responses lose. */
  requestedSeq: number
  appliedSeq: number
  view: QueryView
}

type RelatedTree = Record<string, { table: string; children: RelatedTree; singular: boolean }>

const UNKNOWN_LIST: QueryView = Object.freeze([
  Object.freeze([]),
  Object.freeze({ type: 'unknown' as const }),
]) as QueryView
const UNKNOWN_ONE: QueryView = Object.freeze([
  undefined,
  Object.freeze({ type: 'unknown' as const }),
]) as QueryView

const MAX_CACHED_ENTRIES = 300
const RECONNECT_DELAYS_MS = [250, 1_000, 2_500, 5_000, 10_000]
const PING_INTERVAL_MS = 25_000
/** No pong within this window means a half-open socket: reconnect. */
const PONG_TIMEOUT_MS = 10_000
/** Scopes of queries unused for this long are unsubscribed. */
const SUBSCRIPTION_IDLE_MS = 10 * 60_000
const MAINTENANCE_INTERVAL_MS = 60_000
/** Refresh grants this long before they expire. */
const GRANT_REFRESH_MARGIN_MS = 60 * 60_000
/** A confirmed write whose queries never refetch is dropped after this. */
const CONFIRMED_PENDING_MAX_AGE_MS = 60_000

/** Zero's server drops undefined fields before writing; match it locally. */
function withoutUndefined(row: Row): Row {
  const clean: Row = {}
  for (const [key, value] of Object.entries(row)) if (value !== undefined) clean[key] = value
  return clean
}

function stableStringify(value: unknown): string {
  if (value === undefined) return 'null'
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const keys = Object.keys(value as Row).filter((k) => (value as Row)[k] !== undefined).sort()
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify((value as Row)[k])}`).join(',')}}`
}

function primaryKey(table: string): readonly string[] {
  const def = (schema.tables as Record<string, { primaryKey: readonly string[] }>)[table]
  if (!def) throw new Error(`Unknown table ${table}`)
  return def.primaryKey
}

function samePk(table: string, a: Row, b: Row): boolean {
  return primaryKey(table).every((column) => a[column] === b[column])
}

function relatedTree(ast: AST): RelatedTree {
  const tree: RelatedTree = {}
  for (const related of ast.related ?? []) {
    const alias = related.subquery.alias
    if (!alias) continue
    tree[alias] = {
      table: related.subquery.table,
      children: relatedTree(related.subquery),
      singular: false,
    }
  }
  return tree
}

/** Applies update/delete ops to nested related rows (inserts need the server). */
function patchNested(row: Row, tree: RelatedTree, ops: readonly Op[]): Row {
  let next: Row | undefined
  for (const [alias, node] of Object.entries(tree)) {
    const nested = row[alias]
    if (nested === undefined || nested === null) continue
    const list = Array.isArray(nested) ? (nested as Row[]) : [nested as Row]
    let changed = false
    const patched: Row[] = []
    for (const child of list) {
      let current: Row | null = child
      for (const op of ops) {
        if (op.table !== node.table || !current || !samePk(node.table, current, op.value)) continue
        changed = true
        current = op.kind === 'delete' ? null : { ...current, ...op.value }
      }
      if (current) {
        const deep = patchNested(current, node.children, ops)
        if (deep !== current) changed = true
        patched.push(deep)
      }
    }
    if (changed) {
      next ??= { ...row }
      next[alias] = Array.isArray(nested) ? patched : (patched[0] ?? undefined)
    }
  }
  return next ?? row
}

export class SyncClient {
  readonly ctx: ZeroContext
  private readonly entries = new Map<string, Entry>()
  /** Keyed by query key, independent of entries, so order of mount effects does not matter. */
  private readonly listeners = new Map<string, Set<() => void>>()
  private readonly pending: Pending[] = []
  /** Keys waiting for the next batch, each with the promise callers await. */
  private readonly queued = new Map<string, { promise: Promise<void>; resolve: () => void }>()
  private fetchScheduled = false
  private mutationChain: Promise<unknown> = Promise.resolve()
  /** Local (optimistic) runs are serialized too, like Zero's client. */
  private localChain: Promise<unknown> = Promise.resolve()
  private socket: WebSocket | null = null
  private socketAttempt = 0
  private socketTimer: ReturnType<typeof setTimeout> | null = null
  private pingTimer: ReturnType<typeof setInterval> | null = null
  private readonly subscribed = new Set<string>()
  private disposed = false
  private pongTimer: ReturnType<typeof setTimeout> | null = null
  private maintenanceTimer: ReturnType<typeof setInterval> | null = null
  private readonly onWake = () => this.wake()
  private readonly snapshots: SnapshotStore | null

  constructor(
    ctx: ZeroContext,
    private readonly options: {
      readonly baseUrl?: string
      readonly fetch?: typeof fetch
      readonly connectSocket?: boolean
      readonly persist?: boolean
    } = {},
  ) {
    this.ctx = ctx
    this.snapshots =
      options.persist !== false && typeof indexedDB !== 'undefined'
        ? new SnapshotStore(`${ctx.userID}:${ctx.organizationId ?? 'personal'}`)
        : null
    void this.restoreSnapshots()
    if (options.connectSocket !== false && typeof WebSocket !== 'undefined') {
      this.connect()
      this.maintenanceTimer = setInterval(() => this.maintain(), MAINTENANCE_INTERVAL_MS)
      if (typeof window !== 'undefined') {
        window.addEventListener('online', this.onWake)
        document.addEventListener('visibilitychange', this.onWake)
      }
    }
  }

  /**
   * Seeds entries from the on-disk cache. Restored data is shown as
   * `unknown` until a fetch confirms it; anything the network already
   * answered is left alone.
   */
  private async restoreSnapshots() {
    // Rows cached for any other identity (signed out in another tab, expired
    // session) are removed as soon as a different identity starts.
    void this.snapshots?.purgeOtherIdentities()
    const restored = (await this.snapshots?.loadAll()) ?? []
    for (const snapshot of restored) {
      if (this.disposed) return
      let entry: Entry
      try {
        entry = this.ensureEntry({
          query: { queryName: snapshot.name },
          args: snapshot.args,
        })
      } catch {
        continue // query renamed or removed since it was cached
      }
      if (entry.hasServerData) continue
      entry.serverData = snapshot.data
      entry.hasServerData = true
      entry.grants = [...snapshot.grants]
      for (const grant of snapshot.grants) entry.scopes.set(grant.scope, grant.version)
      this.rematerialize(entry)
    }
  }

  // ---------------------------------------------------------------- queries

  keyFor(request: QueryRequestLike): string {
    return `${request.query.queryName}:${stableStringify(request.args)}`
  }

  private ensureEntry(request: QueryRequestLike): Entry {
    const key = this.keyFor(request)
    const existing = this.entries.get(key)
    if (existing) return existing
    const query = addContextToQuery(request as never, this.ctx) as unknown as {
      ast: AST
      format: { singular: boolean }
    }
    const entry: Entry = {
      key,
      name: request.query.queryName,
      args: request.args,
      ast: query.ast,
      singular: query.format.singular,
      related: relatedTree(query.ast),
      serverData: undefined,
      hasServerData: false,
      complete: false,
      scopes: new Map(),
      grants: [],
      refCount: 0,
      stale: true,
      lastUsed: Date.now(),
      requestedSeq: 0,
      appliedSeq: 0,
      view: query.format.singular ? UNKNOWN_ONE : UNKNOWN_LIST,
    }
    this.entries.set(key, entry)
    this.evict()
    return entry
  }

  /** Keeps a query live while mounted; returns the release function. */
  retain(request: QueryRequestLike): () => void {
    const entry = this.ensureEntry(request)
    entry.refCount += 1
    entry.lastUsed = Date.now()
    const grantsExpiring = entry.grants.some((g) => g.exp - Date.now() < GRANT_REFRESH_MARGIN_MS)
    if (entry.stale || !entry.hasServerData || grantsExpiring) this.scheduleFetch(entry.key)
    else this.subscribeGrants(entry.grants)
    return () => {
      entry.refCount = Math.max(0, entry.refCount - 1)
      entry.lastUsed = Date.now()
    }
  }

  /** Fetches a query into the cache without mounting it (hover preload). */
  preload(request: QueryRequestLike): Promise<void> {
    const entry = this.ensureEntry(request)
    entry.lastUsed = Date.now()
    if (!entry.stale && entry.hasServerData) return Promise.resolve()
    return this.scheduleFetch(entry.key)
  }

  getView(key: string): QueryView | undefined {
    return this.entries.get(key)?.view
  }

  emptyView(request: QueryRequestLike): QueryView {
    const entry = this.entries.get(this.keyFor(request))
    if (entry) return entry.view
    // Unknown before first use; list queries default to [] like Zero.
    const query = addContextToQuery(request as never, this.ctx) as unknown as {
      format: { singular: boolean }
    }
    return query.format.singular ? UNKNOWN_ONE : UNKNOWN_LIST
  }

  subscribe(key: string, listener: () => void): () => void {
    let set = this.listeners.get(key)
    if (!set) {
      set = new Set()
      this.listeners.set(key, set)
    }
    set.add(listener)
    return () => {
      set.delete(listener)
      if (set.size === 0) this.listeners.delete(key)
    }
  }

  /**
   * Queues a fetch for the next microtask batch. Callers asking while a fetch
   * is already in flight get a new one, so they observe changes made after
   * the earlier request started.
   */
  private scheduleFetch(key: string): Promise<void> {
    const queued = this.queued.get(key)
    if (queued) return queued.promise
    let resolve!: () => void
    const promise = new Promise<void>((r) => {
      resolve = r
    })
    this.queued.set(key, { promise, resolve })
    if (!this.fetchScheduled) {
      this.fetchScheduled = true
      queueMicrotask(() => void this.flushFetches())
    }
    return promise
  }

  private async flushFetches() {
    this.fetchScheduled = false
    const items = [...this.queued]
    this.queued.clear()
    const batch: Array<{ entry: Entry; seq: number }> = []
    for (const [key] of items) {
      const entry = this.entries.get(key)
      if (entry) batch.push({ entry, seq: ++entry.requestedSeq })
    }
    try {
      if (batch.length > 0) await this.fetchBatch(batch)
    } finally {
      for (const [, item] of items) item.resolve()
    }
  }

  private async fetchBatch(
    batch: ReadonlyArray<{ entry: Entry; seq: number }>,
    attempt = 0,
  ): Promise<void> {
    let response: SyncQueryBatchResponse
    try {
      const res = await (this.options.fetch ?? fetch)(`${this.options.baseUrl ?? ''}/api/sync/query`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          queries: batch.map(({ entry }) => ({ key: entry.key, name: entry.name, args: entry.args ?? null })),
        }),
      })
      if (!res.ok) throw new Error(`sync query failed: ${res.status}`)
      response = (await res.json()) as SyncQueryBatchResponse
    } catch (error) {
      if (this.disposed || attempt >= RECONNECT_DELAYS_MS.length) {
        console.warn('[sync] query batch failed', error)
        return
      }
      await new Promise((resolve) => setTimeout(resolve, RECONNECT_DELAYS_MS[attempt]))
      return this.fetchBatch(batch, attempt + 1)
    }

    const grants: SyncScopeGrant[] = []
    for (const { entry, seq } of batch) {
      const result = response.results[entry.key]
      if (!result || seq < entry.appliedSeq) continue
      if (!result.ok) {
        console.warn(`[sync] query ${entry.name} failed: ${result.error}`)
        continue
      }
      entry.appliedSeq = seq
      entry.serverData = result.result.data ?? (entry.singular ? undefined : [])
      entry.hasServerData = true
      entry.complete = true
      entry.stale = false
      entry.grants = [...result.result.scopes]
      for (const grant of result.result.scopes) {
        entry.scopes.set(grant.scope, Math.max(entry.scopes.get(grant.scope) ?? 0, grant.version))
      }
      grants.push(...result.result.scopes)
      this.settleAwaiting(entry.key, seq)
      this.rematerialize(entry)
      this.snapshots?.save({
        key: entry.key,
        name: entry.name,
        args: entry.args,
        data: entry.serverData,
        grants: entry.grants,
        savedAt: Date.now(),
      })
    }
    this.subscribeGrants(grants)
  }

  // -------------------------------------------------------------- views

  private rematerialize(entry: Entry) {
    const ops = this.pending.flatMap((p) => p.ops)
    const type: ResultType = entry.complete ? 'complete' : 'unknown'
    let data: unknown = entry.hasServerData
      ? entry.serverData
      : entry.singular
        ? undefined
        : []
    if (ops.length > 0 && (entry.hasServerData || ops.some((op) => op.table === entry.ast.table))) {
      data = this.applyOps(entry, data, ops)
    }
    entry.view = [data, { type }] as const
    for (const listener of this.listeners.get(entry.key) ?? []) listener()
  }

  private applyOps(entry: Entry, data: unknown, ops: readonly Op[]): unknown {
    const table = entry.ast.table
    let rows: Row[] = entry.singular
      ? data
        ? [data as Row]
        : []
      : [...((data as Row[] | undefined) ?? [])]

    const touchesRoot = ops.some((op) => op.table === table)
    for (const op of ops) {
      if (op.table !== table) continue
      const index = rows.findIndex((row) => samePk(table, row, op.value))
      if (op.kind === 'delete') {
        if (index >= 0) rows.splice(index, 1)
      } else if (index >= 0) {
        rows[index] = { ...rows[index], ...op.value }
      } else if (op.kind !== 'update') {
        rows.push({ ...op.value })
      }
    }
    rows = rows.map((row) => patchNested(row, entry.related, ops))
    if (touchesRoot) rows = applyQuery(entry.ast, rows)
    return entry.singular ? rows[0] : rows
  }

  private rematerializeAll(tables?: ReadonlySet<string>) {
    for (const entry of this.entries.values()) {
      if (tables && !tables.has(entry.ast.table) && !Object.values(entry.related).some((node) => tables.has(node.table))) {
        continue
      }
      this.rematerialize(entry)
    }
  }

  // ---------------------------------------------------------- mutations

  /**
   * Runs a mutator optimistically, then on the server.
   *
   * If the local run throws, the client may simply be missing a row the
   * mutator reads (only the server sees everything). The mutation is still
   * sent, without optimistic effects, and `.client` reports the server's
   * verdict, so genuine validation errors still surface as errors.
   */
  mutate(request: MutatorRequestLike): {
    readonly client: Promise<MutationPhaseResult>
    readonly server: Promise<MutationPhaseResult>
  } {
    const id = crypto.randomUUID()
    const name = request.mutator.mutatorName
    // Registered before the local run so a mutation issued right after this
    // one already sees these writes.
    const pending: Pending = { id, ops: [], awaiting: null, confirmedAt: 0 }
    this.pending.push(pending)
    const run = this.localChain.then(() => this.runClientMutator(name, request.args, pending.ops))
    this.localChain = run.catch(() => undefined)
    const local = run.then(
      () => {
        if (pending.ops.length > 0) {
          this.rematerializeAll(new Set(pending.ops.map((op) => op.table)))
        } else {
          this.removePending(id)
        }
        return true
      },
      (error) => {
        this.dropPending(id)
        console.debug(`[sync] ${name} could not run locally; waiting for the server`, error)
        return false
      },
    )

    // Server calls are serialized so mutations commit in the order issued.
    const server = (this.mutationChain = this.mutationChain.then(async () => {
      await local
      const result = await this.sendMutation(id, name, request.args)
      if (result.type === 'error') {
        this.dropPending(id)
        return result
      }
      await this.confirmPending(pending, result.scopes)
      return { type: 'success' } as MutationPhaseResult
    })) as Promise<MutationPhaseResult>

    const client = local.then((ranLocally) =>
      ranLocally ? ({ type: 'success' } as MutationPhaseResult) : server,
    )
    return { client, server }
  }

  /**
   * The server applied the mutation. Its optimistic ops stay until every live
   * query depending on the bumped scopes has refetched successfully, so the
   * screen never shows the pre-mutation state in between, even if a refetch
   * fails and has to wait for a later poke or reconnect.
   */
  private async confirmPending(pending: Pending, scopes: Readonly<Record<string, number>>) {
    // Also refetch live queries over tables this mutation wrote: a query
    // whose first fetch is still in flight tracks no scopes yet, and its
    // response may predate the commit.
    const tables = new Set(pending.ops.map((op) => op.table))
    const touching = [...this.entries.values()]
      .filter(
        (entry) =>
          entry.refCount > 0 &&
          (tables.has(entry.ast.table) ||
            Object.values(entry.related).some((node) => tables.has(node.table))),
      )
      .map((entry) => entry.key)
    const keys = [...new Set([...this.outdatedEntries(scopes), ...touching])]
    if (!this.pending.includes(pending)) {
      // Local run produced no ops; still refresh what changed.
      await Promise.all(keys.map((key) => this.scheduleFetch(key)))
      return
    }
    // Only a fetch issued after this point reflects the commit.
    pending.awaiting = new Map(
      keys.map((key) => [key, (this.entries.get(key)?.requestedSeq ?? 0) + 1]),
    )
    pending.confirmedAt = Date.now()
    if (keys.length === 0) {
      this.dropPending(pending.id)
      return
    }
    await Promise.all(keys.map((key) => this.scheduleFetch(key)))
  }

  private settleAwaiting(key: string, seq: number) {
    for (const pending of [...this.pending]) {
      const minSeq = pending.awaiting?.get(key)
      if (minSeq === undefined || seq < minSeq) continue
      pending.awaiting!.delete(key)
      if (pending.awaiting!.size === 0) this.dropPending(pending.id)
    }
  }

  private removePending(id: string) {
    const index = this.pending.findIndex((p) => p.id === id)
    if (index >= 0) this.pending.splice(index, 1)
  }

  private dropPending(id: string) {
    const index = this.pending.findIndex((p) => p.id === id)
    if (index < 0) return
    const [removed] = this.pending.splice(index, 1)
    this.rematerializeAll(new Set(removed.ops.map((op) => op.table)))
  }

  private async sendMutation(
    id: string,
    name: string,
    args: unknown,
    attempt = 0,
  ): Promise<SyncMutationResult> {
    try {
      const res = await (this.options.fetch ?? fetch)(`${this.options.baseUrl ?? ''}/api/sync/mutate`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id, name, args: args ?? null }),
      })
      if (res.status >= 500 || res.status === 0) throw new Error(`sync mutate failed: ${res.status}`)
      if (!res.ok) {
        return { type: 'error', error: { type: 'transport', message: `HTTP ${res.status}` } }
      }
      return (await res.json()) as SyncMutationResult
    } catch (error) {
      if (attempt >= RECONNECT_DELAYS_MS.length) {
        return { type: 'error', error: { type: 'transport', message: String(error) } }
      }
      await new Promise((resolve) => setTimeout(resolve, RECONNECT_DELAYS_MS[attempt]))
      return this.sendMutation(id, name, args, attempt + 1)
    }
  }

  private async runClientMutator(name: string, args: unknown, ops: Op[]) {
    const mutator = mustGetMutator(mutators, name)
    await mutator.fn({ args: args as never, ctx: this.ctx, tx: this.createClientTransaction(ops) as never })
  }

  /** The subset of Zero's client Transaction that Rift's mutators use. */
  private createClientTransaction(ops: Op[]) {
    const record = (table: string, kind: Op['kind']) => async (value: Row) => {
      ops.push({ table, kind, value: withoutUndefined(value) })
    }
    const mutate = new Proxy(
      {},
      {
        get: (_target, table: string) => ({
          insert: record(table, 'insert'),
          upsert: record(table, 'upsert'),
          update: record(table, 'update'),
          delete: record(table, 'delete'),
        }),
      },
    )
    return {
      location: 'client' as const,
      reason: 'optimistic' as const,
      clientID: 'rift-sync',
      mutationID: 0,
      mutate,
      run: async (query: unknown) => this.runLocalQuery(query, ops),
    }
  }

  /**
   * Answers a mutator's read from everything the client has cached, with
   * pending writes (including this mutation's own) applied.
   */
  private runLocalQuery(query: unknown, currentOps: readonly Op[]): unknown {
    const q = query as { ast: AST; format: { singular: boolean } }
    const table = q.ast.table
    const rows = new Map<string, Row>()
    const pk = primaryKey(table)
    const keyOf = (row: Row) => pk.map((c) => String(row[c])).join('\u0000')
    const collect = (row: Row, rowTable: string, tree: RelatedTree) => {
      if (rowTable === table) rows.set(keyOf(row), row)
      for (const [alias, node] of Object.entries(tree)) {
        const nested = row[alias]
        const list = Array.isArray(nested) ? nested : nested ? [nested] : []
        for (const child of list as Row[]) collect(child, node.table, node.children)
      }
    }
    for (const entry of this.entries.values()) {
      if (!entry.hasServerData) continue
      const data = entry.singular ? (entry.serverData ? [entry.serverData] : []) : (entry.serverData as Row[])
      for (const row of data as Row[]) collect(row, entry.ast.table, entry.related)
    }
    for (const op of [...this.pending.flatMap((p) => p.ops), ...currentOps]) {
      if (op.table !== table) continue
      const key = keyOf(op.value)
      const existing = rows.get(key)
      if (op.kind === 'delete') rows.delete(key)
      else if (existing) rows.set(key, { ...existing, ...op.value })
      else if (op.kind !== 'update') rows.set(key, { ...op.value })
    }
    const result = applyQuery(q.ast, [...rows.values()])
    return q.format.singular ? result[0] : result
  }

  /**
   * Keys of live queries that depend on a scope newer than they have seen.
   * Unmounted ones are only marked stale and refetch when used again.
   */
  private outdatedEntries(scopes: Readonly<Record<string, number>>): string[] {
    const keys: string[] = []
    for (const entry of this.entries.values()) {
      const outdated = Object.entries(scopes).some(
        ([scope, version]) => entry.scopes.has(scope) && (entry.scopes.get(scope) ?? 0) < version,
      )
      if (!outdated) continue
      if (entry.refCount > 0) keys.push(entry.key)
      else entry.stale = true
    }
    return keys
  }

  private async refetchScopes(scopes: Readonly<Record<string, number>>) {
    await Promise.all(this.outdatedEntries(scopes).map((key) => this.scheduleFetch(key)))
  }

  /** Handles a poke from the SyncHub: refetch what depends on newer scopes. */
  applyPoke(scopes: Readonly<Record<string, number>>): Promise<void> {
    return this.refetchScopes(scopes)
  }

  // ------------------------------------------------------------- socket

  private subscribeGrants(grants: readonly SyncScopeGrant[]) {
    const now = Date.now()
    const fresh = grants.filter(
      (grant) => !this.subscribed.has(grant.scope) && grant.exp > now,
    )
    if (fresh.length === 0) return
    for (const grant of fresh) this.subscribed.add(grant.scope)
    this.send({ type: 'subscribe', grants: fresh })
  }

  private send(message: unknown) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message))
  }

  private connect() {
    if (this.disposed) return
    const base = this.options.baseUrl ?? window.location.origin
    const url = `${base.replace(/^http/, 'ws')}${SYNC_SOCKET_PATH}`
    const socket = new WebSocket(url)
    this.socket = socket
    socket.onopen = () => {
      this.socketAttempt = 0
      // Resubscribe everything we hold with the versions we have.
      this.subscribed.clear()
      const grants = [...this.entries.values()].flatMap((entry) =>
        entry.grants.map((grant) => ({ ...grant, version: entry.scopes.get(grant.scope) ?? grant.version })),
      )
      this.subscribeGrants(grants)
      this.pingTimer = setInterval(() => {
        this.send({ type: 'ping' })
        this.pongTimer ??= setTimeout(() => socket.close(), PONG_TIMEOUT_MS)
      }, PING_INTERVAL_MS)
    }
    socket.onmessage = (event) => {
      let message: SyncServerMessage
      try {
        message = JSON.parse(String(event.data))
      } catch {
        return
      }
      if (this.pongTimer) {
        clearTimeout(this.pongTimer)
        this.pongTimer = null
      }
      if (message.type === 'poke') void this.applyPoke(message.scopes)
    }
    socket.onclose = () => {
      if (this.pingTimer) clearInterval(this.pingTimer)
      if (this.pongTimer) clearTimeout(this.pongTimer)
      this.pingTimer = null
      this.pongTimer = null
      if (this.socket !== socket) return
      this.socket = null
      if (this.disposed) return
      const delay = RECONNECT_DELAYS_MS[Math.min(this.socketAttempt, RECONNECT_DELAYS_MS.length - 1)]
      this.socketAttempt += 1
      this.socketTimer = setTimeout(() => this.reconnect(), delay)
    }
  }

  /** Reconnects and refetches: anything could have changed while offline. */
  private reconnect() {
    if (this.disposed) return
    if (this.socketTimer) clearTimeout(this.socketTimer)
    this.socketTimer = null
    this.connect()
    for (const entry of this.entries.values()) {
      if (entry.refCount > 0) void this.scheduleFetch(entry.key)
      else entry.stale = true
    }
  }

  /** Back online or tab visible again: recover a dead socket right away. */
  private wake() {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
    if (!this.socket || this.socket.readyState === WebSocket.CLOSED) {
      this.socketAttempt = 0
      this.reconnect()
    }
  }

  /**
   * Periodic upkeep: unsubscribe scopes no live or recently used query needs,
   * and refetch live queries whose grants are close to expiring.
   */
  private maintain() {
    const now = Date.now()
    // A confirmed write whose queries never refetched (errors, eviction)
    // must not override newer server data forever.
    for (const pending of [...this.pending]) {
      if (pending.awaiting && now - pending.confirmedAt > CONFIRMED_PENDING_MAX_AGE_MS) {
        this.dropPending(pending.id)
      }
    }
    const needed = new Set<string>()
    for (const entry of this.entries.values()) {
      const active = entry.refCount > 0 || now - entry.lastUsed < SUBSCRIPTION_IDLE_MS
      if (!active) continue
      for (const scope of entry.scopes.keys()) needed.add(scope)
      if (entry.refCount > 0 && entry.grants.some((g) => g.exp - now < GRANT_REFRESH_MARGIN_MS)) {
        void this.scheduleFetch(entry.key)
      }
    }
    const idle = [...this.subscribed].filter((scope) => !needed.has(scope))
    if (idle.length === 0) return
    for (const scope of idle) this.subscribed.delete(scope)
    this.send({ type: 'unsubscribe', scopes: idle })
  }

  private evict() {
    if (this.entries.size <= MAX_CACHED_ENTRIES) return
    const idle = [...this.entries.values()]
      .filter((entry) => entry.refCount === 0 && !this.listeners.has(entry.key))
      .sort((a, b) => a.lastUsed - b.lastUsed)
    for (const entry of idle.slice(0, this.entries.size - MAX_CACHED_ENTRIES)) {
      this.entries.delete(entry.key)
      // An evicted query can no longer confirm anything.
      this.settleAwaiting(entry.key, Number.MAX_SAFE_INTEGER)
    }
  }

  dispose() {
    this.disposed = true
    if (this.socketTimer) clearTimeout(this.socketTimer)
    if (this.pingTimer) clearInterval(this.pingTimer)
    if (this.pongTimer) clearTimeout(this.pongTimer)
    if (this.maintenanceTimer) clearInterval(this.maintenanceTimer)
    this.snapshots?.cancel()
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', this.onWake)
      document.removeEventListener('visibilitychange', this.onWake)
    }
    this.socket?.close()
  }
}
