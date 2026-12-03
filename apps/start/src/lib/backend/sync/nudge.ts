import { getPlatformBindings, keepAlive } from '@/lib/backend/platform/request-scope'

/** Name of the single SyncHub Durable Object instance. */
export const SYNC_HUB_NAME = 'global'

/**
 * Tells the SyncHub to check scope versions now instead of at its next poll.
 * Call after committing a write that other tabs or devices should see quickly.
 * A no-op outside Cloudflare (tests, scripts).
 *
 * Kept free of heavy imports so any backend module can call it.
 */
export function nudgeSyncHub(): void {
  const namespace = getPlatformBindings()?.SYNC_HUB
  if (!namespace) return
  const stub = namespace.get(namespace.idFromName(SYNC_HUB_NAME))
  keepAlive(
    stub
      .fetch(new Request('https://sync-hub.internal/nudge', { method: 'POST' }))
      .then((response) => response.body?.cancel()),
  )
}
