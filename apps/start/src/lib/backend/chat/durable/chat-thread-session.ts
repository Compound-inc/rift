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
 *   client offers retry instead of a spinner, unless a newer turn is already
 *   streaming here. A failed recovery keeps the marker and retries.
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

  override async fetch(request: Request): Promise<Response> {
    installAiDefaultProviderOverride(this.env)
    return withRequestScope(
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
        return response
      },
    )
  }

  override async alarm(): Promise<void> {
    await withRequestScope(
      {
        bindings: this.env,
        waitUntil: (promise) => this.ctx.waitUntil(promise),
        label: 'do.chat-thread.alarm',
      },
      () => this.reconcileGeneration(),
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

    if (marker.instanceId === this.instanceId) {
      // This instance owns the turn: keep watching while it streams (however
      // long), and drop the marker once the stream is gone.
      if (findActiveGenerationForThread(marker.threadId)) {
        await this.ctx.storage.setAlarm(Date.now() + RECHECK_INTERVAL_MS)
      } else {
        await this.ctx.storage.delete(MARKER_KEY)
      }
      return
    }

    // A turn for this thread is streaming in this instance: it started after
    // the dead instance's turn and owns the thread status now. Failing the
    // thread would cut it off; its own marker replaces this one.
    if (findActiveGenerationForThread(marker.threadId)) {
      await this.ctx.storage.setAlarm(Date.now() + RECHECK_INTERVAL_MS)
      return
    }

    // Written by an instance that no longer exists: its turn died with it.
    const recovered = await ChatRuntime.run(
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
    )
    if (!recovered) {
      // Keep the marker and try again; the thread would otherwise stay stuck.
      await this.ctx.storage.setAlarm(Date.now() + RECHECK_INTERVAL_MS)
      return
    }
    // A turn that started while recovery ran wrote its own marker: keep it.
    const current = await this.ctx.storage.get<GenerationMarker>(MARKER_KEY)
    if (current?.instanceId === marker.instanceId && current.startedAt === marker.startedAt) {
      await this.ctx.storage.delete(MARKER_KEY)
    }
  }
}

/** The handler consumed the POST body; the forwarding Worker stamped the id. */
function readThreadIdFromTurn(request: Request): string | null {
  const header = request.headers.get(THREAD_ID_HEADER)?.trim()
  return header ? header : null
}
