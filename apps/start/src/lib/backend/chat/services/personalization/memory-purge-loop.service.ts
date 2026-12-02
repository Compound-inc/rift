import { Duration, Effect } from 'effect'
import { MemoryPurgeService } from './memory-purge.service'

/**
 * Upper bound for one purge run. The coordinator (a singleton Durable Object,
 * see `durable/memory-purge-coordinator.ts`) runs at most one tick at a time,
 * and a Cron Trigger starts the next run every minute.
 */
export const MEMORY_PURGE_TICK_MS = 45_000

/** Bound each batch and yield before checking for more due work. */
export const drainMemoryPurges = Effect.fn('memory.drainDuePurges')(
  function* () {
    const purge = yield* MemoryPurgeService
    while ((yield* purge.drain(16)) > 0)
      yield* Effect.sleep(Duration.millis(10))
  },
)

/** One bounded purge run; leftover work is picked up by the next tick. */
export const memoryPurgeTick = Effect.fn('memory.purgeTick')(function* () {
  yield* drainMemoryPurges().pipe(
    Effect.timeout(Duration.millis(MEMORY_PURGE_TICK_MS)),
  )
})
