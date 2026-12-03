import { mustGetMutator, mustGetQuery } from '@rocicorp/zero'
import type { ReadonlyJSONValue } from '@rocicorp/zero'
import { addContextToQuery } from '@rocicorp/zero/bindings'
import type { ZeroContext } from '@/integrations/zero/schema'
import { mutators } from '@/integrations/zero/mutators'
import { queries } from '@/integrations/zero/queries'
import type {
  SyncMutationResult,
  SyncQueryBatchResponse,
  SyncScopeGrant,
} from '@/lib/shared/sync/protocol'
import type { AST, Row } from './ast-eval'
import { overlay, relatedTree, runLocalQuery, tablesOf, withoutUndefined } from './overlay'
import type { Op, QueryShape } from './overlay'
import { SnapshotStore } from './persistence'
import { SyncSocket } from './sync-socket'
import { postJson } from './transport'

/**
 * Rift sync client (replaces the Zero client and zero-cache). See
 * docs/adr/0013-rift-sync.md.
 *
 * - Every named query the UI uses has an entry holding the latest **server
 *   snapshot** (authoritative, permission-filtered) and the scope grants that
 *   came with it, each carrying the scope version the snapshot reflects.
 * - The client tracks a **target version** per scope: the highest it has
 *   heard of from pokes and mutation receipts. A live query is refetched
 *   while it is behind (never fetched, fetched before the last reconnect, or
 *   a scope's target is newer than its snapshot), until a fetch succeeds.
 * - Mutators run locally first against a client transaction that records
 *   **pending ops**; views overlay them on snapshots (`overlay.ts`). After the
 *   server commits, ops stay until the affected live queries have refetched,
 *   so the screen never shows the pre-mutation state in between.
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

type Pending = {
  readonly id: string
  readonly ops: Op[]
  /**
   * After the server commit: query key -> lowest fetch sequence issued after
   * the commit. Each must be answered before the ops are dropped.
   */
  awaiting: Map<string, number> | null
  confirmedAt: number
}

type Entry = {
  readonly key: string
  readonly name: string
  readonly args: unknown
  readonly shape: QueryShape
  readonly tables: ReadonlySet<string>
  /** `server` once a fetch succeeded; `disk` when restored from IndexedDB. */
  source: 'none' | 'disk' | 'server'
  data: unknown
  /** scope -> grant (its `version` is the version this snapshot reflects) */
  grants: Map<string, SyncScopeGrant>
  /** Connection epoch the snapshot was fetched in. */
  epoch: number
  refCount: number
  lastUsed: number
  requestedSeq: number
  appliedSeq: number
  view: QueryView
}

const MAX_CACHED_ENTRIES = 300
const MAINTENANCE_INTERVAL_MS = 30_000
/** After a batch exhausted its retries, try live queries that are behind again. */
const FAILED_FETCH_RETRY_MS = 5_000
/** Scopes of queries unused for this long are unsubscribed. */
const SUBSCRIPTION_IDLE_MS = 10 * 60_000
/** Refresh grants this long before they expire. */
const GRANT_REFRESH_MARGIN_MS = 60 * 60_000
/** A confirmed write whose queries never refetch is dropped after this. */
const CONFIRMED_PENDING_MAX_AGE_MS = 60_000

function stableStringify(value: unknown): string {
  if (value === undefined) return 'null'
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const record = value as Row
  const keys = Object.keys(record).filter((k) => record[k] !== undefined).sort()
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(record[k])}`).join(',')}}`
}

export class SyncClient {
  readonly ctx: ZeroContext
  private readonly entries = new Map<string, Entry>()
  /** Keyed by query key, independent of entries, so mount order does not matter. */
  private readonly listeners = new Map<string, Set<() => void>>()
  private readonly pending: Pending[] = []
  /** scope -> highest version heard of (pokes, mutation receipts, grants) */
  private readonly targets = new Map<string, number>()
  private epoch = 0
  /** Keys waiting for the next batch, each with the promise callers await. */
  private readonly queued = new Map<string, { promise: Promise<void>; resolve: () => void }>()
  private fetchScheduled = false
  /** Server calls are serialized so mutations commit in the order issued. */
  private mutationChain: Promise<unknown> = Promise.resolve()
  /** Local (optimistic) runs are serialized too, like Zero's client. */
  private localChain: Promise<unknown> = Promise.resolve()
  private readonly socket: SyncSocket | null
  private readonly snapshots: SnapshotStore | null
  private readonly fetchImpl: typeof fetch
  private maintenanceTimer: ReturnType<typeof setInterval> | null = null
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private disposed = false

  /** Pure: no I/O until `start()`. */
  constructor(
    ctx: ZeroContext,
    options: {
      readonly fetch?: typeof fetch
      readonly connectSocket?: boolean
      readonly persist?: boolean
    } = {},
  ) {
    this.ctx = ctx
    this.fetchImpl = options.fetch ?? ((...args) => fetch(...args))
    this.snapshots =
      options.persist !== false && typeof indexedDB !== 'undefined'
        ? new SnapshotStore(`${ctx.userID}:${ctx.organizationId ?? 'personal'}`)
        : null
    this.socket =
      options.connectSocket !== false && typeof WebSocket !== 'undefined'
        ? new SyncSocket({
            onPoke: (scopes) => this.observe(scopes),
            onReconnected: () => this.onReconnected(),
            currentGrants: () => this.liveGrants(),
          })
        : null
  }

  /** Starts disk restore, the socket and upkeep. Call from a committed effect. */
  start() {
    void this.restoreSnapshots()
    this.socket?.start()
    this.maintenanceTimer = setInterval(() => this.maintain(), MAINTENANCE_INTERVAL_MS)
  }

  dispose() {
    this.disposed = true
    this.socket?.stop()
    this.snapshots?.cancel()
    if (this.maintenanceTimer) clearInterval(this.maintenanceTimer)
    if (this.retryTimer) clearTimeout(this.retryTimer)
  }

  // ---------------------------------------------------------------- queries

  keyFor(request: QueryRequestLike): string {
    return `${request.query.queryName}:${stableStringify(request.args)}`
  }

  /** The cache entry for a query, created (without fetching) on first use. */
  private entryFor(request: QueryRequestLike): Entry {
    const key = this.keyFor(request)
    const existing = this.entries.get(key)
    if (existing) return existing
    const query = addContextToQuery(request as never, this.ctx) as unknown as {
      ast: AST
      format: { singular: boolean }
    }
    const shape: QueryShape = {
      ast: query.ast,
      singular: query.format.singular,
      related: relatedTree(query.ast),
    }
    const entry: Entry = {
      key,
      name: request.query.queryName,
      args: request.args,
      shape,
      tables: tablesOf(shape),
      source: 'none',
      data: undefined,
      grants: new Map(),
      epoch: 0,
      refCount: 0,
      lastUsed: Date.now(),
      requestedSeq: 0,
      appliedSeq: 0,
      view: [shape.singular ? undefined : [], { type: 'unknown' }],
    }
    this.entries.set(key, entry)
    this.evict()
    return entry
  }

  /** Current view of a query (`[data, { type }]`, Zero's useQuery shape). */
  view(request: QueryRequestLike): QueryView {
    return this.entryFor(request).view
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

  /** Keeps a query live while mounted; returns the release function. */
  retain(request: QueryRequestLike): () => void {
    const entry = this.entryFor(request)
    entry.refCount += 1
    entry.lastUsed = Date.now()
    if (this.needsFetch(entry)) void this.scheduleFetch(entry.key)
    else this.socket?.subscribe([...entry.grants.values()])
    return () => {
      entry.refCount = Math.max(0, entry.refCount - 1)
      entry.lastUsed = Date.now()
    }
  }

  /** Fetches a query into the cache without mounting it (hover preload). */
  readonly preload = (
    request: unknown,
    _options?: unknown,
  ): { readonly cleanup: () => void; readonly complete: Promise<void> } => {
    const entry = this.entryFor(request as QueryRequestLike)
    entry.lastUsed = Date.now()
    const complete = this.needsFetch(entry) ? this.scheduleFetch(entry.key) : Promise.resolve()
    return { cleanup: () => undefined, complete }
  }

  private isBehind(entry: Entry): boolean {
    if (entry.source !== 'server' || entry.epoch < this.epoch) return true
    for (const [scope, grant] of entry.grants) {
      if ((this.targets.get(scope) ?? 0) > grant.version) return true
    }
    return false
  }

  private needsFetch(entry: Entry): boolean {
    const now = Date.now()
    return (
      this.isBehind(entry) ||
      [...entry.grants.values()].some((grant) => grant.exp - now < GRANT_REFRESH_MARGIN_MS)
    )
  }

  /** Records newer scope versions and refetches live queries that fell behind. */
  private observe(scopes: Readonly<Record<string, number>>) {
    for (const [scope, version] of Object.entries(scopes)) {
      if (version > (this.targets.get(scope) ?? 0)) this.targets.set(scope, version)
    }
    for (const entry of this.entries.values()) {
      if (entry.refCount > 0 && this.isBehind(entry)) void this.scheduleFetch(entry.key)
    }
  }

  /** Handles a poke from the SyncHub. */
  applyPoke(scopes: Readonly<Record<string, number>>): Promise<void> {
    this.observe(scopes)
    return Promise.all([...this.queued.values()].map((q) => q.promise)).then(() => undefined)
  }

  private onReconnected() {
    // Anything could have changed while offline: every snapshot is now old.
    this.epoch += 1
    this.observe({})
  }

  /**
   * Queues a fetch for the next microtask batch. A caller asking while a
   * fetch is in flight gets a new one, so it sees changes made after the
   * earlier request started.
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

  private async fetchBatch(batch: ReadonlyArray<{ entry: Entry; seq: number }>) {
    const epoch = this.epoch
    const response = await postJson<SyncQueryBatchResponse>(
      this.fetchImpl,
      '/api/sync/query',
      {
        // `args` stays undefined for no-argument queries (JSON omits it).
        queries: batch.map(({ entry }) => ({ key: entry.key, name: entry.name, args: entry.args })),
      },
      () => this.disposed,
    )
    if (this.disposed) return
    if (!response.ok) {
      console.warn('[sync] query batch failed', response.message)
      this.scheduleRetry()
      return
    }

    const grants: SyncScopeGrant[] = []
    for (const { entry, seq } of batch) {
      const result = response.body.results[entry.key]
      if (!result || seq < entry.appliedSeq) continue
      if (!result.ok) {
        console.warn(`[sync] query ${entry.name} failed: ${result.error}`)
        continue
      }
      entry.appliedSeq = seq
      entry.source = 'server'
      entry.epoch = epoch
      entry.data = result.result.data ?? (entry.shape.singular ? undefined : [])
      entry.grants = new Map(result.result.scopes.map((grant) => [grant.scope, grant]))
      grants.push(...result.result.scopes)
      this.settleAwaiting(entry.key, seq)
      this.render(entry)
      this.snapshots?.save({
        key: entry.key,
        name: entry.name,
        args: entry.args,
        data: entry.data,
        grants: result.result.scopes,
        savedAt: Date.now(),
      })
    }
    this.socket?.subscribe(grants)
  }

  private scheduleRetry() {
    if (this.retryTimer || this.disposed) return
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      this.observe({})
    }, FAILED_FETCH_RETRY_MS)
  }

  /**
   * Seeds entries from the on-disk cache. Restored data shows as `unknown`
   * until a fetch confirms it; anything the network already answered wins.
   */
  private async restoreSnapshots() {
    // Rows cached for another identity (signed out elsewhere, expired session)
    // go as soon as a different identity starts.
    void this.snapshots?.purgeOtherIdentities()
    const restored = (await this.snapshots?.loadAll()) ?? []
    for (const snapshot of restored) {
      if (this.disposed) return
      let entry: Entry
      try {
        entry = this.entryFor(
          mustGetQuery(queries, snapshot.name)(snapshot.args as ReadonlyJSONValue | undefined),
        )
      } catch {
        continue // query renamed, removed or its arguments changed shape
      }
      if (entry.source !== 'none') continue
      entry.source = 'disk'
      entry.data = snapshot.data
      entry.grants = new Map(snapshot.grants.map((grant) => [grant.scope, grant]))
      this.render(entry)
    }
  }

  private liveGrants(): SyncScopeGrant[] {
    return [...this.entries.values()]
      .filter((entry) => entry.refCount > 0)
      .flatMap((entry) => [...entry.grants.values()])
  }

  // -------------------------------------------------------------- views

  private render(entry: Entry) {
    const ops = this.pending.flatMap((pending) => pending.ops)
    const hasData = entry.source !== 'none'
    const base = hasData ? entry.data : entry.shape.singular ? undefined : []
    const data =
      hasData || ops.some((op) => op.table === entry.shape.ast.table)
        ? overlay(entry.shape, base, ops)
        : base
    entry.view = [data, { type: entry.source === 'server' ? 'complete' : 'unknown' }]
    for (const listener of this.listeners.get(entry.key) ?? []) listener()
  }

  private renderTouching(tables: ReadonlySet<string>) {
    for (const entry of this.entries.values()) {
      if ([...tables].some((table) => entry.tables.has(table))) this.render(entry)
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
  readonly mutate = (
    request: unknown,
  ): {
    readonly client: Promise<MutationPhaseResult>
    readonly server: Promise<MutationPhaseResult>
  } => {
    const { mutator, args } = request as MutatorRequestLike
    const name = mutator.mutatorName
    const pending: Pending = { id: crypto.randomUUID(), ops: [], awaiting: null, confirmedAt: 0 }
    // Registered before the local run so the next mutation sees these writes.
    this.pending.push(pending)

    const run = this.localChain.then(() => this.runLocally(name, args, pending.ops))
    this.localChain = run.catch(() => undefined)
    const ranLocally = run.then(
      () => {
        if (pending.ops.length > 0) this.renderTouching(new Set(pending.ops.map((op) => op.table)))
        return true
      },
      (error) => {
        console.debug(`[sync] ${name} could not run locally; waiting for the server`, error)
        this.removePending(pending)
        return false
      },
    )

    // Only the send is chained: the next mutation waits for this commit, not
    // for the refetches that confirm it.
    const previous = this.mutationChain
    const sent = Promise.all([ranLocally, previous]).then(() =>
      this.sendMutation(pending.id, name, args),
    )
    this.mutationChain = sent.catch(() => undefined)
    const server = sent.then((result): MutationPhaseResult => {
      if (result.type === 'error') {
        this.removePending(pending)
        return result
      }
      this.confirm(pending, result.scopes)
      return { type: 'success' }
    })
    const client = ranLocally.then((ok) => (ok ? ({ type: 'success' } as const) : server))
    return { client, server }
  }

  private async sendMutation(id: string, name: string, args: unknown): Promise<SyncMutationResult> {
    const response = await postJson<SyncMutationResult>(this.fetchImpl, '/api/sync/mutate', {
      id,
      name,
      args,
    })
    return response.ok
      ? response.body
      : { type: 'error', error: { type: 'transport', message: response.message } }
  }

  private async runLocally(name: string, args: unknown, ops: Op[]) {
    const mutator = mustGetMutator(mutators, name) as unknown as {
      fn: (input: { args: unknown; ctx: ZeroContext; tx: unknown }) => Promise<void>
    }
    await mutator.fn({ args, ctx: this.ctx, tx: this.clientTransaction(ops) })
  }

  /** The subset of Zero's client Transaction that Rift's mutators use. */
  private clientTransaction(ops: Op[]) {
    const record = (table: string, kind: Op['kind']) => async (value: Row) => {
      ops.push({ table, kind, value: withoutUndefined(value) })
    }
    return {
      location: 'client' as const,
      reason: 'optimistic' as const,
      clientID: 'rift-sync',
      mutationID: 0,
      mutate: new Proxy(
        {},
        {
          get: (_target, table: string) => ({
            insert: record(table, 'insert'),
            upsert: record(table, 'upsert'),
            update: record(table, 'update'),
            delete: record(table, 'delete'),
          }),
        },
      ),
      run: async (query: unknown) =>
        runLocalQuery(
          query as { ast: AST; format: { singular: boolean } },
          [...this.entries.values()]
            .filter((entry) => entry.source !== 'none')
            .map((entry) => ({ shape: entry.shape, data: entry.data })),
          this.pending.flatMap((pending) => pending.ops),
        ),
    }
  }

  /**
   * The server committed. Its ops stay until every live query that depends on
   * a bumped scope, or reads a table this mutation wrote, has been answered
   * by a fetch issued after the commit (a query whose first fetch is still in
   * flight tracks no scopes yet, and its response may predate the commit).
   */
  private confirm(pending: Pending, scopes: Readonly<Record<string, number>>) {
    this.observe(scopes)
    const tables = new Set(pending.ops.map((op) => op.table))
    const keys = [...this.entries.values()]
      .filter(
        (entry) =>
          entry.refCount > 0 &&
          (this.isBehind(entry) || [...tables].some((table) => entry.tables.has(table))),
      )
      .map((entry) => entry.key)
    if (!this.pending.includes(pending)) return
    if (keys.length === 0) {
      this.removePending(pending)
      return
    }
    pending.awaiting = new Map(
      keys.map((key) => [key, (this.entries.get(key)?.requestedSeq ?? 0) + 1]),
    )
    pending.confirmedAt = Date.now()
    for (const key of keys) void this.scheduleFetch(key)
  }

  private settleAwaiting(key: string, seq: number) {
    for (const pending of [...this.pending]) {
      const minSeq = pending.awaiting?.get(key)
      if (minSeq === undefined || seq < minSeq) continue
      pending.awaiting!.delete(key)
      if (pending.awaiting!.size === 0) this.removePending(pending)
    }
  }

  private removePending(pending: Pending) {
    const index = this.pending.indexOf(pending)
    if (index < 0) return
    this.pending.splice(index, 1)
    if (pending.ops.length > 0) this.renderTouching(new Set(pending.ops.map((op) => op.table)))
  }

  // ------------------------------------------------------------- upkeep

  /**
   * Periodic upkeep: retry live queries that are behind, drop confirmed
   * writes whose queries never refetched, release idle subscriptions.
   */
  private maintain() {
    const now = Date.now()
    for (const pending of [...this.pending]) {
      if (pending.awaiting && now - pending.confirmedAt > CONFIRMED_PENDING_MAX_AGE_MS) {
        this.removePending(pending)
      }
    }
    const needed = new Set<string>()
    for (const entry of this.entries.values()) {
      if (entry.refCount > 0 && this.needsFetch(entry)) void this.scheduleFetch(entry.key)
      if (entry.refCount > 0 || now - entry.lastUsed < SUBSCRIPTION_IDLE_MS) {
        for (const scope of entry.grants.keys()) needed.add(scope)
      }
    }
    this.socket?.retainOnly(needed)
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
}
