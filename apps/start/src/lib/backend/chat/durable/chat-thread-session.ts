import { DurableObject } from 'cloudflare:workers'
import { Effect } from 'effect'
import type { PlatformBindings } from '@/lib/backend/platform/bindings'
import { runInRequestScope } from '@/lib/backend/platform/request-scope'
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
 * `generation`. While a generation runs, the object keeps a small marker in
 * its storage and re-checks it from an alarm. An instance that wakes up to a
 * marker it did not create knows the previous instance died mid-turn and marks
 * the thread failed, so the client can show retry instead of a spinner.
 * `markThreadGenerationFailed` only touches threads still pending/generating,
 * which makes a late or duplicate recovery harmless.
 */

type GenerationMarker = {
  readonly threadId: string
  readonly userId: string
  readonly startedAt: number
}

const MARKER_KEY = 'generation'
const RECHECK_INTERVAL_MS = 30_000
/** A POST can spend a while in setup (RAG, compaction) before registering. */
const SETUP_GRACE_MS = 120_000

export class ChatThreadSession extends DurableObject<PlatformBindings> {
  /** Set when this instance handled a turn; distinguishes "mine" from "lost". */
  private lastTurnStartedAt: number | undefined

  override async fetch(request: Request): Promise<Response> {
    return runInRequestScope(
      {
        bindings: this.env,
        waitUntil: (promise) => this.ctx.waitUntil(promise),
        label: 'do.chat-thread',
      },
      async () => {
        if (request.method !== 'POST') return handleChatRequest(request)

        this.lastTurnStartedAt = Date.now()
        const response = await handleChatRequest(request)
        // The orchestrator registers the stream before returning headers, so
        // the owner is known here for a successful turn.
        await this.recordGenerationMarker(request)
        return response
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
      startedAt: Date.now(),
    })
    await this.ctx.storage.setAlarm(Date.now() + RECHECK_INTERVAL_MS)
  }

  private async reconcileGeneration() {
    const marker = await this.ctx.storage.get<GenerationMarker>(MARKER_KEY)
    if (!marker) return

    if (findActiveGenerationForThread(marker.threadId)) {
      await this.ctx.storage.setAlarm(Date.now() + RECHECK_INTERVAL_MS)
      return
    }

    if (this.lastTurnStartedAt !== undefined) {
      // This instance ran the turn; it either finished or is still in setup.
      if (Date.now() - this.lastTurnStartedAt < SETUP_GRACE_MS) {
        await this.ctx.storage.setAlarm(Date.now() + RECHECK_INTERVAL_MS)
        return
      }
      await this.ctx.storage.delete(MARKER_KEY)
      return
    }

    // A fresh instance found a marker: the previous one died mid-generation.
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
