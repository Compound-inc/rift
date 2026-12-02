import { DurableObject } from 'cloudflare:workers'
import { Effect } from 'effect'
import type { PlatformBindings } from '@/lib/backend/platform/bindings'
import {
  releaseScopeWhenDone,
  runInRequestScope,
} from '@/lib/backend/platform/request-scope'
import { ChatRuntime } from '../runtime/chat-runtime'
import { ThreadService } from '../services/thread.service'
import { findActiveGenerationForThread } from '../services/stream-resume.service'
import { handleChatRequest } from '../http/chat-route-handlers'
import { THREAD_ID_HEADER } from '../http/forward-to-thread-session'

/**
 * One Durable Object per chat thread (`idFromName(threadId)`).
 *
 * It replaces the Redis-backed pieces of the chat backend:
 * - **Generation host.** The POST handler runs the full chat orchestrator here.
 *   Generation is not tied to the client connection: an open outbound
 *   connection to the model provider keeps the object alive (up to 15 minutes
 *   per connection), and detached work is registered with `waitUntil`.
 * - **Single writer per thread.** Cloudflare runs at most one instance per
 *   thread, so stop, resume and "replace the running turn" coordinate through
 *   the in-memory `StreamResumeService` registry instead of Redis
 *   pub/sub, Lua scripts and TTL leases.
 *
 * ## Recovery
 *
 * Deploys and host moves restart Durable Objects, which kills an in-flight
 * generation and would leave `threads.generation_status` stuck at
 * `generation`. Once a turn has registered its stream, the object stores a
 * marker tagged with a per-instance id and re-checks it from an alarm:
 * - stream still active in this instance: check again later;
 * - marker written by this instance and the stream is gone: the turn ended
 *   normally, drop the marker;
 * - marker written by another (dead) instance, or older than any generation
 *   can live: mark the thread failed so the client offers retry instead of a
 *   spinner.
 * `markThreadGenerationFailed` only touches threads still pending/generating,
 * so a late or duplicate recovery is harmless.
 */

type GenerationMarker = {
  readonly threadId: string
  readonly userId: string
  readonly instanceId: string
  readonly startedAt: number
}

const MARKER_KEY = 'generation'
const RECHECK_INTERVAL_MS = 30_000
/**
 * Outbound connections keep a Durable Object alive for at most 15 minutes, so
 * a generation older than this cannot still be running.
 */
const MAX_GENERATION_AGE_MS = 20 * 60_000

export class ChatThreadSession extends DurableObject<PlatformBindings> {
  /** Distinguishes markers this instance wrote from ones a dead instance left. */
  private readonly instanceId = crypto.randomUUID()

  override async fetch(request: Request): Promise<Response> {
    return runInRequestScope(
      {
        bindings: this.env,
        waitUntil: (promise) => this.ctx.waitUntil(promise),
        label: 'do.chat-thread',
      },
      async () => {
        const response = await handleChatRequest(request)
        // The orchestrator registers the stream before returning headers, so
        // a turn that actually started is visible in the registry here.
        if (request.method === 'POST') await this.recordGenerationMarker(request)
        return releaseScopeWhenDone(response)
      },
    )
  }

  override async alarm(): Promise<void> {
    await runInRequestScope(
      {
        bindings: this.env,
        waitUntil: (promise) => this.ctx.waitUntil(promise),
        label: 'do.chat-thread.alarm',
      },
      async () => {
        await this.reconcileGeneration()
        releaseScopeWhenDone(null)
      },
    )
  }

  private async recordGenerationMarker(request: Request) {
    const threadId = readThreadIdFromTurn(request)
    if (!threadId) return
    const active = findActiveGenerationForThread(threadId)
    if (!active) return
    await this.ctx.storage.put<GenerationMarker>(MARKER_KEY, {
      threadId,
      userId: active.userId,
      instanceId: this.instanceId,
      startedAt: Date.now(),
    })
    await this.ctx.storage.setAlarm(Date.now() + RECHECK_INTERVAL_MS)
  }

  private async reconcileGeneration() {
    const marker = await this.ctx.storage.get<GenerationMarker>(MARKER_KEY)
    if (!marker) return

    const expired = Date.now() - marker.startedAt > MAX_GENERATION_AGE_MS
    const mine = marker.instanceId === this.instanceId

    if (!expired && findActiveGenerationForThread(marker.threadId)) {
      await this.ctx.storage.setAlarm(Date.now() + RECHECK_INTERVAL_MS)
      return
    }

    if (mine && !expired) {
      // This instance ran the turn and its stream is gone: it finished.
      await this.ctx.storage.delete(MARKER_KEY)
      return
    }

    // Written by a dead instance, or stuck past any possible lifetime.
    await ChatRuntime.run(
      Effect.gen(function* () {
        const threads = yield* ThreadService
        yield* threads.markThreadGenerationFailed({
          userId: marker.userId,
          threadId: marker.threadId,
          requestId: `recovery:${crypto.randomUUID()}`,
        })
      }),
    ).catch((error) => {
      console.error('chat_thread_session.recovery_failed', error)
    })
    await this.ctx.storage.delete(MARKER_KEY)
  }
}

/** The handler consumed the POST body; the forwarding Worker stamped the id. */
function readThreadIdFromTurn(request: Request): string | null {
  const header = request.headers.get(THREAD_ID_HEADER)?.trim()
  return header ? header : null
}
