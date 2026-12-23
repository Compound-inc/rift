import { DurableObject } from 'cloudflare:workers'
import { Effect } from 'effect'
import type { PlatformBindings } from '@/lib/backend/platform/bindings'
import { installAiDefaultProviderOverride } from '@/lib/backend/platform/ai-default-provider'
import { withRequestScope } from '@/lib/backend/platform/request-scope'
import { ChatRuntime } from '../runtime/chat-runtime'
import { ThreadService } from '../services/thread.service'
import { findActiveGenerationForThread } from '../services/stream-resume.service'
import { handleChatRequest } from '../http/chat-route-handlers'
import { readForwardedThreadId } from '../http/forward-to-thread-session'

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
 * `generation`; so can a turn whose finalization failed to write its status.
 * Every POST stores a marker and arms an alarm **before** the turn runs, so no
 * status write can happen without recovery already in place (the handler
 * consumes the POST body, so the thread id comes from the forwarding Worker).
 * A request rejected without starting a turn restores the previous marker.
 * The alarm:
 * - a turn is starting or streaming here: check again later;
 * - otherwise the marked turn is over, however it ended (finished, failed, or
 *   killed with its instance): mark the thread failed if its
 *   status is still pending/generating, then drop the marker. Otherwise the
 *   update changes nothing.
 * The status update is one conditional statement, so it never overwrites a
 * completed turn, and recovery blocks incoming requests while it runs, so no
 * new turn can start in between. A failed recovery keeps the marker and
 * retries.
 */

type GenerationMarker = {
  readonly threadId: string
  readonly startedAt: number
}

const MARKER_KEY = 'generation'
const RECHECK_INTERVAL_MS = 30_000

export class ChatThreadSession extends DurableObject<PlatformBindings> {
  /**
   * POSTs still setting up a turn. A turn writes `generation_status` before
   * its stream is registered, so recovery must not run while one is in here.
   */
  private turnsStarting = 0
  /**
   * The marker as it was before the current run of overlapping POSTs began,
   * and whether any of them started a turn. Restored only when the last one
   * finishes and none did, so a rejected request never removes the marker of
   * one still setting up.
   */
  private setup: { readonly previous: Promise<GenerationMarker | undefined>; started: boolean } | null =
    null

  override async fetch(request: Request): Promise<Response> {
    installAiDefaultProviderOverride(this.env)
    return withRequestScope(this.env, this.ctx, 'do.chat-thread', async () => {
      if (request.method !== 'POST') return handleChatRequest(request)
      const threadId = readForwardedThreadId(request)
      if (!threadId) return handleChatRequest(request)
      this.turnsStarting += 1
      const setup = (this.setup ??= {
        previous: this.ctx.storage.get<GenerationMarker>(MARKER_KEY),
        started: false,
      })
      try {
        // Armed for the whole request, so a restart mid-request is covered.
        await this.armRecovery(threadId)
        const response = await handleChatRequest(request)
        if (response.ok || findActiveGenerationForThread(threadId)) setup.started = true
        return response
      } catch (error) {
        setup.started = true // unknown outcome: keep recovery armed
        throw error
      } finally {
        this.turnsStarting -= 1
        if (this.turnsStarting === 0) {
          this.setup = null
          // Every request in this run was rejected before starting a turn:
          // none owns a thread status, so none may leave recovery behind (a
          // new thread is `pending` until its first turn).
          if (!setup.started) {
            const previous = await setup.previous
            if (previous) await this.ctx.storage.put(MARKER_KEY, previous)
            else await this.ctx.storage.delete(MARKER_KEY)
          }
        }
      }
    })
  }

  override async alarm(): Promise<void> {
    await withRequestScope(this.env, this.ctx, 'do.chat-thread.alarm', () =>
      this.reconcileGeneration(),
    )
  }

  private async armRecovery(threadId: string) {
    await this.ctx.storage.put<GenerationMarker>(MARKER_KEY, { threadId, startedAt: Date.now() })
    await this.ctx.storage.setAlarm(Date.now() + RECHECK_INTERVAL_MS)
  }

  private async reconcileGeneration() {
    const marker = await this.ctx.storage.get<GenerationMarker>(MARKER_KEY)
    if (!marker) return

    // A turn for this thread is starting or streaming here (the marked one,
    // however long it runs, or a newer one, which re-armed the marker).
    if (this.turnsStarting > 0 || findActiveGenerationForThread(marker.threadId)) {
      await this.ctx.storage.setAlarm(Date.now() + RECHECK_INTERVAL_MS)
      return
    }

    // The marked turn is over. No request is delivered while this runs, so
    // no new turn can start between the check above and the status write.
    const recovered = await this.ctx.blockConcurrencyWhile(() =>
      ChatRuntime.run(
        Effect.gen(function* () {
          const threads = yield* ThreadService
          yield* threads.markThreadGenerationFailed({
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
