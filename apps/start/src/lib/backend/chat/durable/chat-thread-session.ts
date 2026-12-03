import { DurableObject } from 'cloudflare:workers'
import { Effect } from 'effect'
import type { PlatformBindings } from '@/lib/backend/platform/bindings'
import { installAiDefaultProviderOverride } from '@/lib/backend/platform/ai-default-provider'
import { withRequestScope } from '@/lib/backend/platform/request-scope'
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
 * - marker written by another (dead) instance: mark the thread failed so the
 *   client offers retry instead of a spinner, unless a newer turn is starting
 *   or streaming here. Recovery blocks incoming requests while it writes, and
 *   a failed recovery keeps the marker and retries.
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

export class ChatThreadSession extends DurableObject<PlatformBindings> {
  /** Distinguishes markers this instance wrote from ones a dead instance left. */
  private readonly instanceId = crypto.randomUUID()
  /**
   * POSTs still setting up a turn. A turn writes `generation_status` before
   * its stream is registered, so recovery must not run while one is in here.
   */
  private turnsStarting = 0

  override async fetch(request: Request): Promise<Response> {
    installAiDefaultProviderOverride(this.env)
    return withRequestScope(this.env, this.ctx, 'do.chat-thread', async () => {
      if (request.method !== 'POST') return handleChatRequest(request)
      this.turnsStarting += 1
      try {
        const response = await handleChatRequest(request)
        // The orchestrator registers the stream before returning headers, so
        // a turn that actually started is visible in the registry here.
        await this.recordGenerationMarker(request)
        return response
      } finally {
        this.turnsStarting -= 1
      }
    })
  }

  override async alarm(): Promise<void> {
    await withRequestScope(this.env, this.ctx, 'do.chat-thread.alarm', () =>
      this.reconcileGeneration(),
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

    // A turn for this thread is starting or streaming here: this instance's
    // own (keep watching, however long it runs), or one that began after a
    // dead instance's turn (it owns the thread status now and writes its own
    // marker). Check again later.
    if (this.turnsStarting > 0 || findActiveGenerationForThread(marker.threadId)) {
      await this.ctx.storage.setAlarm(Date.now() + RECHECK_INTERVAL_MS)
      return
    }

    // This instance's turn ended normally.
    if (marker.instanceId === this.instanceId) {
      await this.ctx.storage.delete(MARKER_KEY)
      return
    }

    // Written by an instance that no longer exists: its turn died with it.
    // No request is delivered while this runs, so no new turn can start
    // between the check above and the status write, and the marker read
    // above is still the current one afterwards.
    const recovered = await this.ctx.blockConcurrencyWhile(() =>
      ChatRuntime.run(
        Effect.gen(function* () {
          const threads = yield* ThreadService
          yield* threads.markThreadGenerationFailed({
            userId: marker.userId,
            threadId: marker.threadId,
            requestId: `recovery:${crypto.randomUUID()}`,
          })
        }),
      ).then(
        () => true,
        (error) => {
          console.error('chat_thread_session.recovery_failed', error)
          return false
        },
      ),
    )
    if (recovered) await this.ctx.storage.delete(MARKER_KEY)
    // Keep the marker and try again; the thread would otherwise stay stuck.
    else await this.ctx.storage.setAlarm(Date.now() + RECHECK_INTERVAL_MS)
  }
}

/** The handler consumed the POST body; the forwarding Worker stamped the id. */
function readThreadIdFromTurn(request: Request): string | null {
  const header = request.headers.get(THREAD_ID_HEADER)?.trim()
  return header ? header : null
}
