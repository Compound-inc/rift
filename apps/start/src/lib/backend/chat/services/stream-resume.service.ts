import { Effect, Layer, ServiceMap } from 'effect'
import type { StreamStopReason } from './chat-orchestrator/stream-stop'
import type { StreamProtocolError } from '../domain/errors'
import { keepAlive } from '@/lib/backend/platform/request-scope'

/**
 * Active-generation registry, stop signalling and stream resume for chat.
 *
 * ## Why this is in-memory
 *
 * Every `/api/chat` request for a thread (POST new turn, GET resume, DELETE
 * stop) is routed to that thread's `ChatThreadSession` Durable Object
 * (`lib/backend/chat/durable/chat-thread-session.ts`). Cloudflare guarantees a
 * single live instance per thread, so all requests that need to see each
 * other's state run in the same isolate. That turns the problems Redis used to
 * solve (cross-instance stop pub/sub, active-stream leases, a shared resume
 * buffer) into plain in-process maps.
 *
 * State lives at module scope, i.e. once per isolate. Several Durable Object
 * instances can share an isolate, so every key includes the thread (and user)
 * it belongs to.
 *
 * ## Lifecycle of one generation
 *
 * 1. `registerActiveStream` records the stream as the thread's active one and
 *    applies any stop that arrived before registration (stop intents).
 * 2. `persistSseStream` mirrors the SSE body into a replay buffer while the
 *    client reads its own branch of the tee.
 * 3. `resumeStream` (reload, second tab) replays the buffer, then tails it live.
 * 4. `stopStream` aborts the generation's `AbortController`.
 * 5. `clearActiveStream` / `releaseLocalStream` drop the state once the
 *    assistant message is persisted to Postgres. Later resumes get `null`
 *    (HTTP 204) and the client reads the stored message instead.
 *
 * If the Durable Object restarts mid-generation (deploys restart Durable Objects)
 * the maps are empty, so resume returns `null` and the thread's
 * `generation_status` is reconciled by the session's recovery path.
 */

type ActiveStreamRecord = {
  readonly userId: string
  readonly threadId: string
  readonly streamId: string
  readonly requestId: string
  readonly startedAt: number
}

type LiveStream = {
  readonly chunks: string[]
  readonly listeners: Set<ReadableStreamDefaultController<string>>
  bufferedChars: number
  /** False once the buffer dropped early chunks; a replay would be partial. */
  canReplayFromStart: boolean
  done: boolean
  released: boolean
}

const STOP_INTENT_TTL_MS = 60_000

/**
 * Upper bound on buffered SSE text per generation (about 4 MB as UTF-16).
 * Several thread objects can share one isolate's 128 MB, so this is kept
 * modest. Past it, resume returns `null` and the client waits for the stored
 * message, which is written when the turn finishes.
 */
const REPLAY_MAX_BUFFER_CHARS = 2_000_000

const activeStreams = new Map<string, ActiveStreamRecord>()
const abortControllers = new Map<string, AbortController>()
const liveStreams = new Map<string, LiveStream>()
const stopIntents = new Map<string, { value: string; expiresAt: number }>()

function activeKey(userId: string, threadId: string): string {
  return `${userId}:${threadId}`
}

function stopIntentKey(
  userId: string,
  threadId: string,
  targetRequestId = '',
): string {
  return `${userId}:${threadId}:${targetRequestId}`
}

/**
 * Intents are only evicted when read; one for a generation that already
 * ended is never read again. Sweeping on each write keeps retention to the
 * cancellation window.
 */
function sweepExpiredStopIntents() {
  const now = Date.now()
  for (const [key, intent] of stopIntents) {
    if (now >= intent.expiresAt) stopIntents.delete(key)
  }
}

function readStopIntent(key: string): string | undefined {
  const intent = stopIntents.get(key)
  if (!intent) return undefined
  if (Date.now() >= intent.expiresAt) {
    stopIntents.delete(key)
    return undefined
  }
  return intent.value
}

/**
 * A targeted intent (stop for a specific client generation id) always applies.
 * A thread-wide intent only applies to the stream that was active when the
 * DELETE arrived, so a late stop can never cancel the user's next turn.
 */
function hasMatchingStopIntent(input: {
  readonly userId: string
  readonly threadId: string
  readonly requestId: string
  readonly streamId: string
}): boolean {
  if (
    readStopIntent(stopIntentKey(input.userId, input.threadId, input.requestId)) !==
    undefined
  ) {
    return true
  }
  return (
    readStopIntent(stopIntentKey(input.userId, input.threadId)) ===
    input.streamId
  )
}

function closeLiveStream(live: LiveStream) {
  if (live.released) return
  live.released = true
  live.done = true
  live.bufferedChars = 0
  live.canReplayFromStart = false
  live.chunks.length = 0
  for (const listener of Array.from(live.listeners)) {
    try {
      listener.close()
    } catch {
      // Listener already closed by its reader.
    }
  }
  live.listeners.clear()
}

function releaseStream(streamId: string) {
  abortControllers.delete(streamId)
  const live = liveStreams.get(streamId)
  if (live) {
    closeLiveStream(live)
    liveStreams.delete(streamId)
  }
}

function pushReplayChunk(live: LiveStream, chunk: string) {
  live.chunks.push(chunk)
  live.bufferedChars += chunk.length
  while (live.bufferedChars > REPLAY_MAX_BUFFER_CHARS && live.chunks.length > 0) {
    const removed = live.chunks.shift()
    if (removed === undefined) break
    live.bufferedChars -= removed.length
    live.canReplayFromStart = false
  }
  for (const listener of Array.from(live.listeners)) {
    try {
      // A resumed reader that is a whole replay window behind (a stalled
      // client) is closed instead of queueing the rest of the answer in
      // memory; the client then loads the stored answer.
      if ((listener.desiredSize ?? 0) <= 0) {
        live.listeners.delete(listener)
        listener.close()
        continue
      }
      listener.enqueue(chunk)
    } catch {
      live.listeners.delete(listener)
    }
  }
}

/**
 * A resumed reader starts with the retained buffer queued (up to one replay
 * window) and may fall one more window behind before it is closed.
 */
const replayReaderQueue: QueuingStrategy<string> = {
  highWaterMark: 2 * REPLAY_MAX_BUFFER_CHARS,
  size: (chunk) => chunk.length,
}

/** Replays everything buffered so far, then follows the live stream. */
function createReplayStream(live: LiveStream): ReadableStream<string> {
  let registered: ReadableStreamDefaultController<string> | null = null
  return new ReadableStream<string>(
    {
      start(controller) {
        for (const chunk of live.chunks) controller.enqueue(chunk)
        if (live.done) {
          controller.close()
          return
        }
        live.listeners.add(controller)
        registered = controller
      },
      cancel() {
        if (registered) {
          live.listeners.delete(registered)
          registered = null
        }
      },
    },
    replayReaderQueue,
  )
}

/** Reads the generation's SSE branch to the end, feeding the replay buffer. */
async function mirrorIntoReplayBuffer(
  live: LiveStream | undefined,
  stream: ReadableStream<string>,
) {
  const reader = stream.getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      // Keep draining even when nobody can resume: the tee would otherwise
      // buffer the whole response for the never-read branch.
      if (!live || live.released) continue
      pushReplayChunk(live, value)
    }
  } catch {
    if (live && !live.released) {
      for (const listener of Array.from(live.listeners)) {
        try {
          listener.error(new Error('Chat stream failed while resuming'))
        } catch {
          // Listener already closed.
        }
      }
      live.listeners.clear()
    }
  } finally {
    if (live) {
      live.done = true
      for (const listener of Array.from(live.listeners)) {
        try {
          listener.close()
        } catch {
          // Listener already closed.
        }
      }
      live.listeners.clear()
    }
    reader.releaseLock()
  }
}

type StopIntentInput = {
  readonly userId: string
  readonly threadId: string
  readonly requestId: string
  readonly targetRequestId?: string
}

/** Service contract for stream resume/stop lifecycle management. */
export type StreamResumeServiceShape = {
  /** Retain targeted stops before registration and return the captured active stream. */
  readonly recordStopIntent: (
    input: StopIntentInput,
  ) => Effect.Effect<string | null, StreamProtocolError>
  readonly hasStopIntent: (
    input: StopIntentInput & { readonly streamId: string },
  ) => Effect.Effect<boolean, StreamProtocolError>
  readonly getActiveStreamId: (input: {
    readonly userId: string
    readonly threadId: string
    readonly requestId: string
    readonly targetRequestId?: string
  }) => Effect.Effect<string | null, StreamProtocolError>
  readonly registerActiveStream: (input: {
    readonly userId: string
    readonly threadId: string
    readonly requestId: string
    readonly streamId: string
    readonly abortController: AbortController
    readonly generationRequestId?: string
    readonly startedAt?: number
  }) => Effect.Effect<void, StreamProtocolError>
  readonly persistSseStream: (input: {
    readonly streamId: string
    readonly requestId: string
    readonly stream: ReadableStream<string>
    readonly onPhaseChange?: (phase: string) => void
  }) => Effect.Effect<void, StreamProtocolError>
  readonly resumeStream: (input: {
    readonly userId: string
    readonly threadId: string
    readonly requestId: string
  }) => Effect.Effect<ReadableStream<string> | null, StreamProtocolError>
  readonly stopStream: (input: {
    readonly reason?: StreamStopReason
    readonly streamId: string
    readonly requestId: string
  }) => Effect.Effect<void, StreamProtocolError>
  readonly clearActiveStream: (input: {
    readonly userId: string
    readonly threadId: string
    readonly requestId: string
    readonly expectedStreamId?: string
  }) => Effect.Effect<void, StreamProtocolError>
  readonly releaseLocalStream: (input: {
    readonly streamId: string
    readonly requestId: string
  }) => Effect.Effect<void, StreamProtocolError>
}

const implementation: StreamResumeServiceShape = {
  recordStopIntent: Effect.fn('StreamResumeService.recordStopIntent')(
    (input: StopIntentInput) =>
      Effect.sync(() => {
        const active = activeStreams.get(activeKey(input.userId, input.threadId))
        const captured =
          active &&
          (!input.targetRequestId || active.requestId === input.targetRequestId)
            ? active.streamId
            : null
        // A targeted stop is kept even without an active stream so it can
        // cancel a POST that has not registered yet.
        if (input.targetRequestId || captured) {
          sweepExpiredStopIntents()
          stopIntents.set(
            stopIntentKey(input.userId, input.threadId, input.targetRequestId),
            {
              value: input.targetRequestId ?? captured!,
              expiresAt: Date.now() + STOP_INTENT_TTL_MS,
            },
          )
        }
        return captured
      }),
  ),

  hasStopIntent: Effect.fn('StreamResumeService.hasStopIntent')(
    (input: StopIntentInput & { readonly streamId: string }) =>
      Effect.sync(() =>
        hasMatchingStopIntent({
          userId: input.userId,
          threadId: input.threadId,
          requestId: input.targetRequestId ?? input.requestId,
          streamId: input.streamId,
        }),
      ),
  ),

  getActiveStreamId: Effect.fn('StreamResumeService.getActiveStreamId')(
    (input: {
      readonly userId: string
      readonly threadId: string
      readonly requestId: string
      readonly targetRequestId?: string
    }) =>
      Effect.sync(() => {
        const active = activeStreams.get(activeKey(input.userId, input.threadId))
        return active &&
          (!input.targetRequestId || active.requestId === input.targetRequestId)
          ? active.streamId
          : null
      }),
  ),

  registerActiveStream: Effect.fn('StreamResumeService.registerActiveStream')(
    (input: {
      readonly userId: string
      readonly threadId: string
      readonly requestId: string
      readonly streamId: string
      readonly abortController: AbortController
      readonly generationRequestId?: string
      readonly startedAt?: number
    }) =>
      Effect.sync(() => {
        const { streamId, abortController } = input
        const generationId = input.generationRequestId ?? input.requestId

        abortControllers.set(streamId, abortController)
        liveStreams.set(streamId, {
          chunks: [],
          listeners: new Set(),
          bufferedChars: 0,
          canReplayFromStart: true,
          done: false,
          released: false,
        })
        activeStreams.set(activeKey(input.userId, input.threadId), {
          userId: input.userId,
          threadId: input.threadId,
          streamId,
          requestId: generationId,
          startedAt: input.startedAt ?? Date.now(),
        })

        abortController.signal.addEventListener(
          'abort',
          () => releaseStream(streamId),
          { once: true },
        )

        if (
          hasMatchingStopIntent({
            userId: input.userId,
            threadId: input.threadId,
            requestId: generationId,
            streamId,
          })
        ) {
          abortController.abort('user-stop')
        }
      }),
  ),

  persistSseStream: Effect.fn('StreamResumeService.persistSseStream')(
    (input: {
      readonly streamId: string
      readonly requestId: string
      readonly stream: ReadableStream<string>
      readonly onPhaseChange?: (phase: string) => void
    }) =>
      Effect.promise(async () => {
        input.onPhaseChange?.('mirror_replay_buffer')
        const mirrored = mirrorIntoReplayBuffer(
          liveStreams.get(input.streamId),
          input.stream,
        )
        // The caller's detached wrapper stops waiting after its timeout; the
        // generation itself must keep the invocation (and its pool) alive.
        keepAlive(mirrored)
        await mirrored
        input.onPhaseChange?.('completed')
      }),
  ),

  resumeStream: Effect.fn('StreamResumeService.resumeStream')(
    (input: {
      readonly userId: string
      readonly threadId: string
      readonly requestId: string
    }) =>
      Effect.sync(() => {
        const key = activeKey(input.userId, input.threadId)
        const active = activeStreams.get(key)
        if (!active) return null
        const live = liveStreams.get(active.streamId)
        if (!live || live.released) {
          activeStreams.delete(key)
          return null
        }
        return live.canReplayFromStart ? createReplayStream(live) : null
      }),
  ),

  stopStream: Effect.fn('StreamResumeService.stopStream')(
    (input: {
      readonly reason?: StreamStopReason
      readonly streamId: string
      readonly requestId: string
    }) =>
      Effect.sync(() => {
        abortControllers.get(input.streamId)?.abort(input.reason ?? 'replaced')
      }),
  ),

  clearActiveStream: Effect.fn('StreamResumeService.clearActiveStream')(
    (input: {
      readonly userId: string
      readonly threadId: string
      readonly requestId: string
      readonly expectedStreamId?: string
    }) =>
      Effect.sync(() => {
        const key = activeKey(input.userId, input.threadId)
        const current = activeStreams.get(key)
        if (!current) return
        if (input.expectedStreamId && current.streamId !== input.expectedStreamId)
          return
        activeStreams.delete(key)
      }),
  ),

  releaseLocalStream: Effect.fn('StreamResumeService.releaseLocalStream')(
    (input: { readonly streamId: string; readonly requestId: string }) =>
      Effect.sync(() => releaseStream(input.streamId)),
  ),
}

/** Injectable stream resume service token. */
export class StreamResumeService extends ServiceMap.Service<
  StreamResumeService,
  StreamResumeServiceShape
>()('chat-backend/StreamResumeService') {
  static readonly layer = Layer.succeed(this, implementation)

  /** Same implementation; kept so tests read as "no external services". */
  static readonly layerMemory = this.layer
}

/**
 * The active generation for a thread in this isolate, if any. Used by the
 * thread's Durable Object to persist a recovery marker; never crosses users
 * because a thread has exactly one owner.
 */
export function findActiveGenerationForThread(
  threadId: string,
): { readonly userId: string; readonly streamId: string } | null {
  for (const record of activeStreams.values()) {
    if (record.threadId !== threadId) continue
    // An aborted stream releases its buffer before the orchestrator clears
    // the active record; only a stream that is still producing counts.
    const live = liveStreams.get(record.streamId)
    if (!live || live.released || live.done) return null
    return { userId: record.userId, streamId: record.streamId }
  }
  return null
}
