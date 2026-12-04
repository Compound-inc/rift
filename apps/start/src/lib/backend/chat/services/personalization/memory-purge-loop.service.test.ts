import { Effect, Layer } from 'effect'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  memoryPurgeTick,
  MEMORY_PURGE_TICK_MS,
} from './memory-purge-loop.service'
import { MemoryPurgeService } from './memory-purge.service'
import { MemoryError } from './domain'

afterEach(() => {
  vi.useRealTimers()
})

function fixture() {
  const drain = vi.fn<MemoryPurgeService['Service']['drain']>(() =>
    Effect.succeed(0),
  )
  const deps = Layer.succeed(MemoryPurgeService, { drain })
  return {
    drain,
    tick: () => Effect.runPromise(memoryPurgeTick().pipe(Effect.provide(deps))),
  }
}

describe('memory purge tick', () => {
  it('drains bounded batches until nothing is due and yields between batches', async () => {
    vi.useFakeTimers()
    const test = fixture()
    test.drain
      .mockReturnValueOnce(Effect.succeed(32))
      .mockReturnValueOnce(Effect.succeed(1))
    const tick = test.tick()
    await vi.advanceTimersByTimeAsync(1)
    expect(test.drain).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(25)
    await tick
    expect(test.drain.mock.calls).toEqual([[16], [16], [16]])
  })

  it('surfaces drain failures to the caller', async () => {
    const test = fixture()
    test.drain.mockReturnValueOnce(
      Effect.fail(new MemoryError({ operation: 'purge', message: 'failed' })),
    )
    await expect(test.tick()).rejects.toThrow()
  })

  it('stops a stuck drain after the tick budget', async () => {
    vi.useFakeTimers()
    const test = fixture()
    test.drain.mockReturnValue(Effect.never)
    const tick = test.tick().then(
      () => 'resolved',
      () => 'timed-out',
    )
    await vi.advanceTimersByTimeAsync(MEMORY_PURGE_TICK_MS + 1)
    expect(await tick).toBe('timed-out')
  })
})
