import { getPlatformBindings, keepAlive } from '@/lib/backend/platform/request-scope'

/** Name of the single SyncHub Durable Object instance. */
export const SYNC_HUB_NAME = 'global'

/**
 * Tells the SyncHub to poke subscribers now instead of at its next poll.
 * Call after committing a write that other tabs or devices should see quickly.
 * Pass the committed scope versions when known (mutation results carry them)
 * so the hub can skip its database read. A no-op outside Cloudflare (tests,
 * scripts).
 *
 * Kept free of heavy imports so any backend module can call it.
 */
export function nudgeSyncHub(versions?: Readonly<Record<string, number>>): void {
  const namespace = getPlatformBindings()?.SYNC_HUB
  if (!namespace) return
  keepAlive(namespace.get(namespace.idFromName(SYNC_HUB_NAME)).nudge(versions))
}
