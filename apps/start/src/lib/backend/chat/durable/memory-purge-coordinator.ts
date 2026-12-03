import { DurableObject } from 'cloudflare:workers'
import { Effect } from 'effect'
import type { MemoryPurgeRpc, PlatformBindings } from '@/lib/backend/platform/bindings'
import { withRequestScope } from '@/lib/backend/platform/request-scope'
import { MemoryPurgeRuntime } from '../runtime/memory-purge-runtime'
import { memoryPurgeTick } from '../services/personalization/memory-purge-loop.service'
import { MEMORY_PURGE_DELAY_MS } from '../services/personalization/memory-purge.service'

/**
 * Singleton Durable Object (`idFromName('global')`) that runs Supermemory
 * purges.
 *
 * Replaces the in-process 60 s loop and its Redis lease. Exclusivity comes
 * from Cloudflare running a single instance of this object, and Durable
 * Object alarms never overlap, so at most one drain runs at a time.
 *
 * - `tick()` (called by the per-minute Cron Trigger) runs a drain now.
 * - `kick()` (called after a deletion) runs one `MEMORY_PURGE_DELAY_MS`
 *   later, matching the delay purge targets wait before becoming due.
 *
 * An earlier pending alarm is never pushed back, so frequent kicks cannot
 * starve the purge.
 */
export class MemoryPurgeCoordinator
  extends DurableObject<PlatformBindings>
  implements MemoryPurgeRpc
{
  async kick(): Promise<void> {
    await this.runWithin(MEMORY_PURGE_DELAY_MS + 100)
  }

  async tick(): Promise<void> {
    await this.runWithin(0)
  }

  private async runWithin(delayMs: number) {
    const runAt = Date.now() + delayMs
    const pending = await this.ctx.storage.getAlarm()
    if (pending === null || pending > runAt) {
      await this.ctx.storage.setAlarm(runAt)
    }
  }

  override async alarm(): Promise<void> {
    await withRequestScope(
      {
        bindings: this.env,
        waitUntil: (promise) => this.ctx.waitUntil(promise),
        label: 'do.memory-purge',
      },
      () =>
        MemoryPurgeRuntime.run(
          memoryPurgeTick().pipe(
            Effect.catchCause(() => Effect.logWarning('memory_purge_tick_failed')),
          ),
        ),
    )
  }
}
