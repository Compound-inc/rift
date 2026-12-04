import type { SyncScopeGrant } from '@/lib/shared/sync/protocol'

/**
 * IndexedDB cache of query snapshots, so a reload paints the sidebar and the
 * open thread from disk before the network answers (Zero kept a local replica
 * for the same reason).
 *
 * Restored snapshots are shown with result type `unknown` and refetched
 * immediately; they are never treated as authoritative. Everything is keyed by
 * user and organization, so switching accounts never shows another identity's
 * rows, and `clearSyncCache()` wipes it on sign-out (rows can include
 * attachment URLs). Failures (private mode, quota) silently disable the cache.
 */

export type PersistedSnapshot = {
  readonly key: string
  readonly name: string
  readonly args: unknown
  readonly data: unknown
  readonly grants: readonly SyncScopeGrant[]
  readonly savedAt: number
}

type Meta = { id: string; identity: string; savedAt: number }

const DB_NAME = 'rift-sync'
const DB_VERSION = 2
/** Full snapshot bodies. */
const BODIES = 'snapshots'
/** Small rows used to list and trim without loading bodies. */
const META = 'meta'
const MAX_SNAPSHOTS_PER_IDENTITY = 200

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null)
  return new Promise((resolve) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      for (const name of Array.from(db.objectStoreNames)) db.deleteObjectStore(name)
      db.createObjectStore(BODIES, { keyPath: 'id' })
      db.createObjectStore(META, { keyPath: 'id' }).createIndex('identity', 'identity')
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => resolve(null)
    request.onblocked = () => resolve(null)
  })
}

function done(tx: IDBTransaction): Promise<boolean> {
  return new Promise((resolve) => {
    tx.oncomplete = () => resolve(true)
    // Quota errors abort asynchronously; they surface here, not as throws.
    tx.onabort = () => resolve(false)
    tx.onerror = () => resolve(false)
  })
}

function all<T>(request: IDBRequest): Promise<T[]> {
  return new Promise((resolve) => {
    request.onsuccess = () => resolve((request.result as T[] | undefined) ?? [])
    request.onerror = () => resolve([])
  })
}

/**
 * Bumped by `clearSyncCache()`. A store only writes while the generation it
 * was created in is current, so a debounced save from a client that is still
 * mounted at sign-out cannot put rows back after the wipe.
 */
let cacheGeneration = 0

export class SnapshotStore {
  private opened: Promise<IDBDatabase | null> | null = null
  private readonly queue = new Map<string, PersistedSnapshot>()
  private timer: ReturnType<typeof setTimeout> | null = null
  private readonly generation = cacheGeneration

  constructor(private readonly identity: string) {}

  /** False once `clearSyncCache()` ran after this store was created. */
  private isCurrent(): boolean {
    return this.generation === cacheGeneration
  }

  /** Opened on first use, so constructing a store does no I/O. */
  private get db(): Promise<IDBDatabase | null> {
    this.opened ??= openDb()
    return this.opened
  }

  private idFor(key: string) {
    return `${this.identity}\u0000${key}`
  }

  async loadAll(): Promise<PersistedSnapshot[]> {
    const db = await this.db
    if (!db) return []
    try {
      const tx = db.transaction([META, BODIES], 'readonly')
      const metas = await all<Meta>(tx.objectStore(META).index('identity').getAll(this.identity))
      metas.sort((a, b) => b.savedAt - a.savedAt)
      const bodies = await Promise.all(
        metas.map(
          (meta) =>
            new Promise<PersistedSnapshot | undefined>((resolve) => {
              const request = tx.objectStore(BODIES).get(meta.id)
              request.onsuccess = () => resolve(request.result as PersistedSnapshot | undefined)
              request.onerror = () => resolve(undefined)
            }),
        ),
      )
      return bodies.filter((body): body is PersistedSnapshot => Boolean(body))
    } catch {
      return []
    }
  }

  /** Drops queued writes (identity is going away). */
  cancel() {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.queue.clear()
  }

  /** Removes snapshots cached for any other identity. */
  async purgeOtherIdentities() {
    const db = await this.db
    if (!db) return
    try {
      const read = db.transaction(META, 'readonly')
      const metas = await all<Meta>(read.objectStore(META).getAll())
      const others = metas.filter((meta) => meta.identity !== this.identity)
      if (others.length === 0) return
      const tx = db.transaction([META, BODIES], 'readwrite')
      for (const meta of others) {
        tx.objectStore(META).delete(meta.id)
        tx.objectStore(BODIES).delete(meta.id)
      }
      await done(tx)
    } catch {
      // Best effort.
    }
  }

  /** Debounced write; the latest snapshot per query wins. */
  save(snapshot: PersistedSnapshot) {
    if (!this.isCurrent()) return
    this.queue.set(snapshot.key, snapshot)
    this.timer ??= setTimeout(() => void this.flush(), 500)
  }

  private async flush() {
    this.timer = null
    const items = [...this.queue.values()]
    this.queue.clear()
    if (items.length === 0 || !this.isCurrent()) return
    const db = await this.db
    if (!db) return
    try {
      // Trim first, in its own transaction, so a full disk still shrinks.
      await this.trim(db, items.map((item) => item.key))
      // Re-checked right before each write: a wipe may have run while this
      // flush was waiting on the database.
      if (!this.isCurrent()) return
      const tx = db.transaction([META, BODIES], 'readwrite')
      for (const item of items) {
        const id = this.idFor(item.key)
        tx.objectStore(BODIES).put({ ...item, id })
        tx.objectStore(META).put({ id, identity: this.identity, savedAt: item.savedAt } satisfies Meta)
      }
      await done(tx)
    } catch {
      // The cache is an optimization only.
    }
  }

  private async trim(db: IDBDatabase, incomingKeys: readonly string[]) {
    const read = db.transaction(META, 'readonly')
    const metas = await all<Meta>(read.objectStore(META).index('identity').getAll(this.identity))
    const existing = new Set(metas.map((meta) => meta.id))
    const added = incomingKeys.filter((key) => !existing.has(this.idFor(key))).length
    const excess = metas.length + added - MAX_SNAPSHOTS_PER_IDENTITY
    if (excess <= 0 || !this.isCurrent()) return
    metas.sort((a, b) => a.savedAt - b.savedAt)
    const tx = db.transaction([META, BODIES], 'readwrite')
    for (const meta of metas.slice(0, excess)) {
      tx.objectStore(META).delete(meta.id)
      tx.objectStore(BODIES).delete(meta.id)
    }
    await done(tx)
  }
}

/** Deletes every cached snapshot for every identity (call on sign-out). */
export async function clearSyncCache(): Promise<void> {
  cacheGeneration += 1
  const db = await openDb()
  if (!db) return
  try {
    const tx = db.transaction([META, BODIES], 'readwrite')
    tx.objectStore(META).clear()
    tx.objectStore(BODIES).clear()
    await done(tx)
  } catch {
    // Nothing cached or storage unavailable.
  }
}
