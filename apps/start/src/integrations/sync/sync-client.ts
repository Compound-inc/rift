import type { ZeroContext } from '@/integrations/zero/schema'
import { compileQuery, namedQuery, queryShape } from '@/lib/shared/sync/named-query'
import type { CompiledQuery, QueryRequestLike } from '@/lib/shared/sync/named-query'
import { MAX_QUERIES_PER_BATCH } from '@/lib/shared/sync/protocol'
import type {
  SyncIdentity,
  SyncMutationResult,
  SyncQueryBatchResponse,
  SyncScopeGrant,
} from '@/lib/shared/sync/protocol'
import {
  overlay,
  recordingTransaction,
  relatedTree,
  runLocalQuery,
  tablesOf,
} from './overlay'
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
 *   heard of from pokes, mutation results and query responses. A live query
 *   is refetched while it is behind (never fetched, fetched before the last
 *   reconnect, or a scope's target is newer than its snapshot), until a
 *   fetch succeeds.
 * - Mutators run locally first against a client transaction that records
 *   **pending ops**; views overlay them on snapshots (`overlay.ts`). Once the
 *   server commits, the write carries the scope versions it committed at, and
 *   a snapshot whose grants are at least that new already contains it, so the
 *   ops stop applying there. The write is dropped once every live query that
 *   reads its tables has caught up.
 */

export type { QueryRequestLike }
/** What `mutators.x.y(args)` returns: the mutator itself and its args. */
export type MutatorRequestLike = {
  readonly mutator: {
    readonly mutatorName: string
    readonly fn: (input: { args: never; ctx: never; tx: never }) => Promise<void>
  }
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
  /** Tables the ops write, filled in after the local run. */
  tables: ReadonlySet<string>
  /** Scope versions the server committed this write at; `null` until then. */
  committed: Readonly<Record<string, number>> | null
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
  /**
   * A request for this query is in flight (at most one at a time). Asking
   * again meanwhile queues a single follow-up, sent when it settles, so
   * answers always arrive in order.
   */
  inFlight: boolean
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
/** A confirmed write whose queries never caught up is dropped after this. */
const CONFIRMED_PENDING_MAX_AGE_MS = 60_000
/** The server answers 409 when the session now belongs to someone else. */
const IDENTITY_CHANGED_STATUS = 409

function stableStringify(value: unknown): string {
  if (value === undefined) return 'null'
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const record = value as Record<string, unknown>
  const keys = Object.keys(record).filter((k) => record[k] !== undefined).sort()
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(record[k])}`).join(',')}}`
}

export class SyncClient {
  /** One client (and on-disk cache) per user and active organization. */
  static identityKey(ctx: Pick<ZeroContext, 'userID' | 'organizationId'>): string {
    return `${ctx.userID}:${ctx.organizationId ?? 'personal'}`
  }

  readonly ctx: ZeroContext
  private readonly identity: SyncIdentity
  private readonly entries = new Map<string, Entry>()
  /** Keyed by query key, independent of entries, so mount order does not matter. */
  private readonly listeners = new Map<string, Set<() => void>>()
  private readonly pending: Pending[] = []
  /** scope -> highest version heard of */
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
    this.identity = { userID: ctx.userID, organizationId: ctx.organizationId ?? null }
    this.fetchImpl = options.fetch ?? ((...args) => fetch(...args))
    this.snapshots =
      options.persist !== false && typeof indexedDB !== 'undefined'
        ? new SnapshotStore(SyncClient.identityKey(ctx))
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

  /**
   * Starts disk restore, the socket and upkeep. Call from a committed effect.
   * `dispose()` undoes it and a later `start()` resumes (React StrictMode
   * runs effects twice on the same instance).
   */
  start() {
    if (this.maintenanceTimer) return
    this.disposed = false
    void this.restoreSnapshots()
    this.socket?.start()
    this.maintenanceTimer = setInterval(() => this.maintain(), MAINTENANCE_INTERVAL_MS)
    // Fetches answered while disposed were discarded.
    this.observe({})
  }

  dispose() {
    this.disposed = true
    this.socket?.stop()
    this.snapshots?.cancel()
    if (this.maintenanceTimer) clearInterval(this.maintenanceTimer)
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.maintenanceTimer = null
    this.retryTimer = null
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
    const query = queryShape(compileQuery(request, this.ctx))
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
      inFlight: false,
      view: [shape.singular ? undefined : [], { type: 'unknown' }],
    }
    this.entries.set(key, entry)
    this.evict(entry)
    // Same derivation as every later view, so a query first used after an
    // optimistic write (navigating to a thread just created) shows it.
    this.render(entry)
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
    request: QueryRequestLike,
  ): { readonly cleanup: () => void; readonly complete: Promise<void> } => {
    const entry = this.entryFor(request)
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

  /** Handles a poke as the socket would; resolves once the refetches land (tests). */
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
   * Queues a fetch for the next microtask batch. If the query already has a
   * request in flight, the fetch waits for it and goes out right after, so a
   * change made after the earlier request started is still picked up.
   */
  private scheduleFetch(key: string): Promise<void> {
    const queued = this.queued.get(key)
    if (queued) return queued.promise
    let resolve!: () => void
    const promise = new Promise<void>((r) => {
      resolve = r
    })
    this.queued.set(key, { promise, resolve })
    if (!this.entries.get(key)?.inFlight) this.scheduleFlush()
    return promise
  }

  private scheduleFlush() {
    if (this.fetchScheduled) return
    this.fetchScheduled = true
    queueMicrotask(() => void this.flushFetches())
  }

  /** Sends every queued query that has no request in flight, in batches. */
  private async flushFetches() {
    this.fetchScheduled = false
    const batch: Array<{ entry: Entry; resolve: () => void }> = []
    for (const [key, item] of this.queued) {
      const entry = this.entries.get(key)
      if (entry?.inFlight) continue // follow-up, sent when that request settles
      this.queued.delete(key)
      // A follow-up the previous answer already satisfied is not sent.
      if (entry && this.needsFetch(entry)) batch.push({ entry, resolve: item.resolve })
      else item.resolve()
    }
    const chunks: Array<typeof batch> = []
    for (let i = 0; i < batch.length; i += MAX_QUERIES_PER_BATCH) {
      chunks.push(batch.slice(i, i + MAX_QUERIES_PER_BATCH))
    }
    await Promise.all(chunks.map((chunk) => this.fetchBatch(chunk)))
  }

  private async fetchBatch(batch: ReadonlyArray<{ entry: Entry; resolve: () => void }>) {
    // In flight until the answer is applied, not just received: other batches
    // answering in between must not refetch these as never fetched.
    for (const { entry } of batch) entry.inFlight = true
    try {
      await this.fetchAndApply(batch.map(({ entry }) => entry))
    } finally {
      for (const { entry, resolve } of batch) {
        entry.inFlight = false
        resolve()
        if (this.queued.has(entry.key)) this.scheduleFlush()
      }
    }
  }

  private async fetchAndApply(batch: readonly Entry[]) {
    const epoch = this.epoch
    const targetsAtSend = new Map(this.targets)
    const response = await postJson<SyncQueryBatchResponse>(
      this.fetchImpl,
      '/api/sync/query',
      {
        identity: this.identity,
        // `args` stays undefined for no-argument queries (JSON omits it).
        queries: batch.map((entry) => ({ key: entry.key, name: entry.name, args: entry.args })),
      },
      () => this.disposed,
    )
    if (this.disposed) return
    if (!response.ok) {
      console.warn('[sync] query batch failed', response.message)
      // A changed identity is permanent for this client; it is about to go.
      if (response.status !== IDENTITY_CHANGED_STATUS) this.scheduleRetry()
      return
    }

    const applied: Entry[] = []
    for (const entry of batch) {
      const result = response.body.results[entry.key]
      if (!result) continue
      if (!result.ok) {
        console.warn(`[sync] query ${entry.name} failed: ${result.error}`)
        continue
      }
      entry.source = 'server'
      entry.epoch = epoch
      entry.data = result.result.data ?? (entry.shape.singular ? undefined : [])
      entry.grants = new Map(result.result.scopes.map((grant) => [grant.scope, grant]))
      applied.push(entry)
      this.snapshots?.save({
        key: entry.key,
        name: entry.name,
        args: entry.args,
        data: entry.data,
        grants: result.result.scopes,
        savedAt: Date.now(),
      })
    }
    const grants = applied.flatMap((entry) => [...entry.grants.values()])
    this.socket?.subscribe(grants)
    for (const grant of grants) {
      if (grant.version > (this.targets.get(grant.scope) ?? 0)) this.targets.set(grant.scope, grant.version)
    }
    // A response is news too: other queries sharing a scope at an older
    // version refetch (unless already in flight; their own answer runs this
    // check). A query in this batch refetches only if a newer version arrived
    // while the request was in flight (its answer may predate that commit);
    // comparing with targets from before the send keeps a version the server
    // cannot serve from looping.
    const inBatch = new Set(batch.map((entry) => entry.key))
    for (const entry of this.entries.values()) {
      if (entry.refCount === 0 || !this.isBehind(entry)) continue
      const refetch = inBatch.has(entry.key)
        ? this.targetRoseSince(entry, targetsAtSend)
        : !entry.inFlight
      if (refetch) void this.scheduleFetch(entry.key)
    }
    for (const entry of applied) this.render(entry)
    this.dropCaughtUpPending()
  }

  private targetRoseSince(entry: Entry, before: ReadonlyMap<string, number>): boolean {
    for (const [scope, grant] of entry.grants) {
      const target = this.targets.get(scope) ?? 0
      if (target > grant.version && target > (before.get(scope) ?? 0)) return true
    }
    return false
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
        entry = this.entryFor(namedQuery(snapshot.name, snapshot.args))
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

  /**
   * Whether this snapshot already contains a committed write: its grant for
   * every scope the write bumped is at least the committed version (grant
   * versions are read before the query runs). A query holding none of those
   * scopes does not depend on them.
   */
  private reflects(entry: Entry, committed: Readonly<Record<string, number>>): boolean {
    if (entry.source !== 'server') return false
    for (const [scope, version] of Object.entries(committed)) {
      const grant = entry.grants.get(scope)
      if (grant && grant.version < version) return false
    }
    return true
  }

  private render(entry: Entry) {
    const ops = this.pending
      .filter((pending) => !pending.committed || !this.reflects(entry, pending.committed))
      .flatMap((pending) => pending.ops)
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
    request: MutatorRequestLike,
  ): {
    readonly client: Promise<MutationPhaseResult>
    readonly server: Promise<MutationPhaseResult>
  } => {
    const { mutator, args } = request
    const name = mutator.mutatorName
    const pending: Pending = {
      id: crypto.randomUUID(),
      ops: [],
      tables: new Set(),
      committed: null,
      confirmedAt: 0,
    }
    // Registered before the local run so its order matches the server's.
    this.pending.push(pending)

    // The run's writes stay private (it reads its own draft) until it succeeds.
    const draft: Op[] = []
    const run = this.localChain.then(() => this.runLocally(mutator, args, draft))
    this.localChain = run.catch(() => undefined)
    const ranLocally = run.then(
      () => {
        pending.ops.push(...draft)
        pending.tables = new Set(pending.ops.map((op) => op.table))
        this.renderTouching(pending.tables)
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
      identity: this.identity,
      id,
      name,
      args,
    })
    if (response.ok) return response.body
    return response.status === IDENTITY_CHANGED_STATUS
      ? { type: 'error', error: { type: 'app', message: 'identity_changed' } }
      : { type: 'error', error: { type: 'transport', message: response.message } }
  }

  /** Runs the request's own mutator against a recording client transaction. */
  private async runLocally(mutator: MutatorRequestLike['mutator'], args: unknown, draft: Op[]) {
    const tx = recordingTransaction(draft, (query) => this.readLocally(query, draft))
    await mutator.fn({ args: args as never, ctx: this.ctx as never, tx: tx as never })
  }

  /**
   * A mutator read: what the views show (each snapshot with exactly the ops it
   * does not contain yet; see `runLocalQuery` for which copy of a row wins),
   * plus writes not confirmed yet and this run's own draft.
   */
  private readLocally(query: CompiledQuery, draft: readonly Op[]): unknown {
    const snapshots = [...this.entries.values()]
      .filter((entry) => entry.source !== 'none')
      .map((entry) => ({ shape: entry.shape, data: entry.view[0] }))
    const unconfirmed = this.pending
      .filter((pending) => !pending.committed)
      .flatMap((pending) => pending.ops)
    return runLocalQuery(query, snapshots, [...unconfirmed, ...draft])
  }

  /** The server committed: snapshots at these versions now contain the write. */
  private confirm(pending: Pending, scopes: Readonly<Record<string, number>>) {
    if (!this.pending.includes(pending)) return
    pending.committed = scopes
    pending.confirmedAt = Date.now()
    this.observe(scopes)
    this.renderTouching(pending.tables)
    this.dropCaughtUpPending()
  }

  /** Drops confirmed writes that every live query reading their tables contains. */
  private dropCaughtUpPending() {
    for (const pending of [...this.pending]) {
      const committed = pending.committed
      if (!committed) continue
      const waiting = [...this.entries.values()].some(
        (entry) =>
          entry.refCount > 0 &&
          [...pending.tables].some((table) => entry.tables.has(table)) &&
          !this.reflects(entry, committed),
      )
      if (!waiting) this.removePending(pending)
    }
  }

  private removePending(pending: Pending) {
    const index = this.pending.indexOf(pending)
    if (index < 0) return
    this.pending.splice(index, 1)
    this.renderTouching(pending.tables)
  }

  // ------------------------------------------------------------- upkeep

  /**
   * Periodic upkeep: retry live queries that are behind, drop confirmed
   * writes whose queries never caught up, release idle subscriptions.
   */
  private maintain() {
    const now = Date.now()
    for (const pending of [...this.pending]) {
      if (pending.committed && now - pending.confirmedAt > CONFIRMED_PENDING_MAX_AGE_MS) {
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

  /**
   * Drops the least recently used idle entries over the cap. An entry with a
   * request queued or in flight is not idle: dropping it would let a second
   * entry for the same key fetch alongside it.
   */
  private evict(keep: Entry) {
    if (this.entries.size <= MAX_CACHED_ENTRIES) return
    const idle = [...this.entries.values()]
      .filter(
        (entry) =>
          entry !== keep &&
          entry.refCount === 0 &&
          !entry.inFlight &&
          !this.queued.has(entry.key) &&
          !this.listeners.has(entry.key),
      )
      .sort((a, b) => a.lastUsed - b.lastUsed)
    for (const entry of idle.slice(0, this.entries.size - MAX_CACHED_ENTRIES)) {
      this.entries.delete(entry.key)
    }
  }
}
