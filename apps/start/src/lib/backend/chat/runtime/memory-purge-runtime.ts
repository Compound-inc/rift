import { Layer } from 'effect'
import { makeRuntimeRunner } from '@/lib/backend/server-effect'
import { UpstreamPostgresLayer } from '@/lib/backend/server-effect/services/upstream-postgres.service'
import {
  getPlatformBindings,
  keepAlive,
} from '@/lib/backend/platform/request-scope'
import { MemoryService } from '../services/personalization/memory.service'
import { MemoryPurgeService } from '../services/personalization/memory-purge.service'

const layer = MemoryPurgeService.layer.pipe(
  Layer.provide(MemoryService.layer),
  Layer.provide(UpstreamPostgresLayer),
)
const runtime = makeRuntimeRunner(layer)
export const MemoryPurgeRuntime = { ...runtime, layer }

export const MEMORY_PURGE_COORDINATOR_NAME = 'global'

export function isMemoryPurgeConfigured(): boolean {
  return Boolean(process.env.SUPERMEMORY_API_KEY?.trim())
}

/**
 * Asks the memory-purge coordinator to run soon, after a deletion queued purge
 * targets in SQL (thread delete, memory opt-out, account deletion).
 *
 * The SQL commit already guarantees the work is not lost: the per-minute Cron
 * Trigger drains anything due. A kick only shortens the wait. Outside
 * Cloudflare (tests, scripts) there is no coordinator, so it is a no-op.
 */
export function kickMemoryPurge(): void {
  if (!isMemoryPurgeConfigured()) return
  const namespace = getPlatformBindings()?.MEMORY_PURGE
  if (!namespace) return
  const stub = namespace.get(namespace.idFromName(MEMORY_PURGE_COORDINATOR_NAME))
  keepAlive(
    stub
      .fetch(new Request('https://memory-purge.internal/kick', { method: 'POST' }))
      .then((response) => response.body?.cancel()),
  )
}
