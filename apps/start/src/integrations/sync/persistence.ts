import type { SyncScopeGrant } from '@/lib/shared/sync/protocol'

/**
 * IndexedDB cache of query snapshots, so a reload paints the sidebar and the
 * open thread from disk before the network answers (Zero kept a local replica
 * for the same reason).
 *
 * Restored snapshots are shown with result type `unknown` and refetched
 * immediately; they are never treated as authoritative. Everything is keyed by
 * user and organization, so switching accounts never shows another identity's
 * rows. Failures (private mode, quota) silently disable the cache.
 */

export type PersistedSnapshot = {
  readonly key: string
  readonly name: string
  readonly args: unknown
  readonly data: unknown
  readonly grants: readonly SyncScopeGrant[]
  readonly savedAt: number
}

const DB_NAME = 'rift-sync'
const STORE = 'snapshots'
const MAX_SNAPSHOTS_PER_IDENTITY = 200

function openDb(): Promise<IDBDatabase> | null {
  if (typeof indexedDB === 'undefined') return null
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1)
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore(STORE, { keyPath: 'id' })
      store.createIndex('identity', 'identity')
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

export class SnapshotStore {
  private db: Promise<IDBDatabase> | null
  private readonly queue = new Map<string, PersistedSnapshot>()
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly identity: string) {
    this.db = openDb()?.catch(() => null as never) ?? null
  }

  async loadAll(): Promise<PersistedSnapshot[]> {
    const db = await this.db?.catch(() => null)
    if (!db) return []
    return new Promise((resolve) => {
      const request = db
        .transaction(STORE, 'readonly')
        .objectStore(STORE)
        .index('identity')
        .getAll(this.identity)
      request.onsuccess = () =>
        resolve(
          (request.result as Array<PersistedSnapshot & { id: string }>).sort(
            (a, b) => b.savedAt - a.savedAt,
          ),
        )
      request.onerror = () => resolve([])
    })
  }

  /** Debounced write; the latest snapshot per query wins. */
  save(snapshot: PersistedSnapshot) {
    this.queue.set(snapshot.key, snapshot)
    this.timer ??= setTimeout(() => void this.flush(), 500)
  }

  private async flush() {
    this.timer = null
    const items = [...this.queue.values()]
    this.queue.clear()
    const db = await this.db?.catch(() => null)
    if (!db || items.length === 0) return
    try {
      const tx = db.transaction(STORE, 'readwrite')
      const store = tx.objectStore(STORE)
      for (const item of items) {
        store.put({ ...item, id: `${this.identity}\u0000${item.key}`, identity: this.identity })
      }
      // Keep the newest snapshots for this identity only.
      const all = store.index('identity').getAll(this.identity)
      all.onsuccess = () => {
        const rows = (all.result as Array<PersistedSnapshot & { id: string }>).sort(
          (a, b) => b.savedAt - a.savedAt,
        )
        for (const stale of rows.slice(MAX_SNAPSHOTS_PER_IDENTITY)) store.delete(stale.id)
      }
    } catch {
      // Quota or a closed database: the cache is an optimization only.
    }
  }
}
