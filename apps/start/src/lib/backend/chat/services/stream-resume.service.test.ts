import { describe, expect, it, vi } from 'vitest'
import { Effect } from 'effect'
import { StreamResumeService } from './stream-resume.service'

describe('StreamResumeService', () => {
  it('clears memory active streams idempotently', async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const streamResume = yield* StreamResumeService
        yield* streamResume.registerActiveStream({
          userId: 'user-idempotent',
          threadId: 'thread-idempotent',
          requestId: 'req-register',
          streamId: 'stream-idempotent',
          abortController: new AbortController(),
        })

        const active = yield* streamResume.getActiveStreamId({
          userId: 'user-idempotent',
          threadId: 'thread-idempotent',
          requestId: 'req-read',
        })
        expect(active).toBe('stream-idempotent')

        yield* streamResume.clearActiveStream({
          userId: 'user-idempotent',
          threadId: 'thread-idempotent',
          requestId: 'req-clear-1',
          expectedStreamId: 'stream-idempotent',
        })
        // second clear should be a no-op
        yield* streamResume.clearActiveStream({
          userId: 'user-idempotent',
          threadId: 'thread-idempotent',
          requestId: 'req-clear-2',
          expectedStreamId: 'stream-idempotent',
        })

        const after = yield* streamResume.getActiveStreamId({
          userId: 'user-idempotent',
          threadId: 'thread-idempotent',
          requestId: 'req-read-after',
        })
        expect(after).toBeNull()
      }).pipe(Effect.provide(StreamResumeService.layerMemory)),
    )
  })
  it('retains a targeted stop before registration and ignores a stale active generation', async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const streams = yield* StreamResumeService
        const input = {
          userId: 'intent-owner',
          threadId: 'intent-thread',
          requestId: 'server-request',
        }
        const stale = new AbortController()
        yield* streams.registerActiveStream({
          ...input,
          requestId: 'old-server-request',
          generationRequestId: 'old-post',
          streamId: 'old-stream',
          abortController: stale,
        })
        yield* streams.recordStopIntent({
          ...input,
          targetRequestId: 'new-post',
        })
        expect(
          yield* streams.getActiveStreamId({
            ...input,
            targetRequestId: 'new-post',
          }),
        ).toBeNull()
        expect(stale.signal.aborted).toBe(false)
        const current = new AbortController()
        // Authentication may complete after DELETE, so the request ID must win
        // even when the orchestrator starts after the stop timestamp.
        yield* streams.registerActiveStream({
          ...input,
          startedAt: Date.now() + 100,
          generationRequestId: 'new-post',
          streamId: 'new-stream',
          abortController: current,
        })
        expect(current.signal.reason).toBe('user-stop')
        expect(
          yield* streams.hasStopIntent({
            ...input,
            targetRequestId: 'new-post',
            streamId: 'new-stream',
          }),
        ).toBe(true)
        expect(
          yield* streams.hasStopIntent({
            ...input,
            requestId: 'later-post',
            streamId: 'later-stream',
          }),
        ).toBe(false)
        yield* streams.clearActiveStream(input)
        yield* streams.releaseLocalStream({
          requestId: 'cleanup',
          streamId: 'old-stream',
        })
        yield* streams.releaseLocalStream({
          requestId: 'cleanup',
          streamId: 'new-stream',
        })
      }).pipe(Effect.provide(StreamResumeService.layerMemory)),
    )
  })
  it('limits thread-wide intents to the captured stream despite clock skew and late DELETEs', async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const streams = yield* StreamResumeService
        const input = {
          userId: 'skew-owner',
          threadId: 'skew-thread',
          requestId: 'stop',
        }
        const first = new AbortController()
        yield* streams.registerActiveStream({
          ...input,
          streamId: 'first',
          generationRequestId: 'R1',
          startedAt: Date.now() + 86_400_000,
          abortController: first,
        })
        expect(yield* streams.recordStopIntent(input)).toBe('first')
        expect(
          yield* streams.hasStopIntent({ ...input, streamId: 'first' }),
        ).toBe(true)
        yield* streams.clearActiveStream({
          ...input,
          expectedStreamId: 'first',
        })
        expect(yield* streams.recordStopIntent(input)).toBeNull()
        const next = new AbortController()
        yield* streams.registerActiveStream({
          ...input,
          streamId: 'next',
          generationRequestId: 'R2',
          startedAt: Date.now() - 86_400_000,
          abortController: next,
        })
        expect(next.signal.aborted).toBe(false)
        expect(
          yield* streams.hasStopIntent({ ...input, streamId: 'next' }),
        ).toBe(false)
        yield* streams.clearActiveStream({ ...input, expectedStreamId: 'next' })
        yield* streams.releaseLocalStream({ ...input, streamId: 'first' })
        yield* streams.releaseLocalStream({ ...input, streamId: 'next' })
      }).pipe(Effect.provide(StreamResumeService.layerMemory)),
    )
  })
  it('expires stop intents rather than cancelling future attempts indefinitely', async () => {
    vi.useFakeTimers()
    try {
      await Effect.runPromise(
        Effect.gen(function* () {
          const streams = yield* StreamResumeService
          const input = {
            userId: 'ttl-owner',
            threadId: 'ttl-thread',
            requestId: 'stopped-post',
            streamId: 'stopped-stream',
          }
          yield* streams.recordStopIntent({
            ...input,
            targetRequestId: input.requestId,
          })
          expect(yield* streams.hasStopIntent(input)).toBe(true)
          vi.advanceTimersByTime(60_001)
          expect(yield* streams.hasStopIntent(input)).toBe(false)
        }).pipe(Effect.provide(StreamResumeService.layerMemory)),
      )
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('StreamResumeService replay', () => {
  const register = (streamId: string, threadId: string) =>
    Effect.gen(function* () {
      const streams = yield* StreamResumeService
      const abortController = new AbortController()
      yield* streams.registerActiveStream({
        userId: 'user-replay',
        threadId,
        requestId: `req-${streamId}`,
        streamId,
        abortController,
      })
      return { streams, abortController }
    })

  async function readAll(stream: ReadableStream<string>) {
    const chunks: string[] = []
    const reader = stream.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return chunks
      chunks.push(value)
    }
  }

  it('replays buffered chunks to a late reader, then follows the live stream to the end', async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const { streams } = yield* register('stream-replay', 'thread-replay')
        let push!: ReadableStreamDefaultController<string>
        const source = new ReadableStream<string>({
          start: (controller) => {
            push = controller
          },
        })
        const persisted = Effect.runPromise(
          streams.persistSseStream({
            streamId: 'stream-replay',
            requestId: 'req-persist',
            stream: source,
          }),
        )
        push.enqueue('a')
        push.enqueue('b')
        yield* Effect.promise(() => new Promise((r) => setTimeout(r, 0)))

        const resumed = yield* streams.resumeStream({
          userId: 'user-replay',
          threadId: 'thread-replay',
          requestId: 'req-resume',
        })
        expect(resumed).not.toBeNull()
        const reading = readAll(resumed!)
        push.enqueue('c')
        push.close()
        yield* Effect.promise(() => persisted)
        expect(yield* Effect.promise(() => reading)).toEqual(['a', 'b', 'c'])
      }).pipe(Effect.provide(StreamResumeService.layer)),
    )
  })

  it('closes a resumed reader that stops reading instead of queueing the whole answer', async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const { streams } = yield* register('stream-stalled', 'thread-stalled')
        let push!: ReadableStreamDefaultController<string>
        const source = new ReadableStream<string>({
          start: (controller) => {
            push = controller
          },
        })
        const persisted = Effect.runPromise(
          streams.persistSseStream({ streamId: 'stream-stalled', requestId: 'req-persist', stream: source }),
        )
        const resumed = yield* streams.resumeStream({
          userId: 'user-replay',
          threadId: 'thread-stalled',
          requestId: 'req-resume',
        })
        expect(resumed).not.toBeNull()

        // Nobody reads `resumed` while 6 MB of answer streams past.
        const chunk = 'x'.repeat(1_000_000)
        for (let i = 0; i < 6; i += 1) {
          push.enqueue(chunk)
          yield* Effect.promise(() => new Promise((r) => setTimeout(r, 0)))
        }
        push.close()
        yield* Effect.promise(() => persisted)

        const read = yield* Effect.promise(() => readAll(resumed!))
        const chars = read.reduce((total, part) => total + part.length, 0)
        expect(chars).toBeGreaterThan(0)
        expect(chars).toBeLessThan(6_000_000)
      }).pipe(Effect.provide(StreamResumeService.layer)),
    )
  })

  it('returns null once the generation released its stream (stored message wins)', async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const { streams } = yield* register('stream-released', 'thread-released')
        yield* streams.releaseLocalStream({
          streamId: 'stream-released',
          requestId: 'req-release',
        })
        const resumed = yield* streams.resumeStream({
          userId: 'user-replay',
          threadId: 'thread-released',
          requestId: 'req-resume',
        })
        expect(resumed).toBeNull()
      }).pipe(Effect.provide(StreamResumeService.layer)),
    )
  })

  it('aborts the generation from a separate stop call and exposes the owner for recovery', async () => {
    const { findActiveGenerationForThread } = await import('./stream-resume.service')
    await Effect.runPromise(
      Effect.gen(function* () {
        const { streams, abortController } = yield* register('stream-stop', 'thread-stop')
        expect(findActiveGenerationForThread('thread-stop')).toEqual({
          userId: 'user-replay',
          streamId: 'stream-stop',
        })
        const captured = yield* streams.recordStopIntent({
          userId: 'user-replay',
          threadId: 'thread-stop',
          requestId: 'req-stop',
        })
        expect(captured).toBe('stream-stop')
        yield* streams.stopStream({
          streamId: 'stream-stop',
          requestId: 'req-stop',
          reason: 'user-stop',
        })
        expect(abortController.signal.aborted).toBe(true)
        expect(abortController.signal.reason).toBe('user-stop')
        yield* streams.clearActiveStream({
          userId: 'user-replay',
          threadId: 'thread-stop',
          requestId: 'req-stop',
          expectedStreamId: 'stream-stop',
        })
        expect(findActiveGenerationForThread('thread-stop')).toBeNull()
      }).pipe(Effect.provide(StreamResumeService.layer)),
    )
  })
})
