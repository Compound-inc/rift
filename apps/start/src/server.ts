import handler from '@tanstack/react-start/server-entry'
import { paraglideMiddleware } from './paraglide/server.js'
import { captureUnhandledServerErrorInPostHog } from './lib/backend/chat/observability/posthog.server'
import {
  releaseScopeWhenDone,
  runInRequestScope,
} from './lib/backend/platform/request-scope'
import type { PlatformBindings } from './lib/backend/platform/bindings'
import { installAiDefaultProviderOverride } from './lib/backend/platform/ai-default-provider'
import { handleSyncSocket } from './lib/backend/sync/sync-http'
import { SYNC_SOCKET_PATH } from './lib/shared/sync/protocol'
import {
  isMemoryPurgeConfigured,
  MEMORY_PURGE_COORDINATOR_NAME,
} from './lib/backend/chat/runtime/memory-purge-runtime'

/**
 * Cloudflare Worker entry for Rift.
 *
 * Every invocation runs inside a request scope (`platform/request-scope.ts`)
 * that carries the bindings, `waitUntil` and the per-request Postgres pool.
 * Durable Objects are exported by name so `wrangler.jsonc` can bind them.
 */
export { ChatThreadSession } from './lib/backend/chat/durable/chat-thread-session'
export { MemoryPurgeCoordinator } from './lib/backend/chat/durable/memory-purge-coordinator'
export { SyncHub } from './lib/backend/sync/sync-hub'

type WorkerContext = {
  waitUntil: (promise: Promise<unknown>) => void
}

/** Redirects www.rift.mx to the naked domain. */
function wwwRedirectMiddleware(
  request: Request,
  next: () => Promise<Response>,
): Promise<Response> {
  const url = new URL(request.url)
  if (url.host.startsWith('www.')) {
    url.host = url.host.slice(4)
    return Promise.resolve(Response.redirect(url.toString(), 301))
  }
  return next()
}

export default {
  fetch(
    request: Request,
    env: PlatformBindings,
    ctx: WorkerContext,
  ): Promise<Response> {
    installAiDefaultProviderOverride(env)
    return runInRequestScope(
      {
        bindings: env,
        waitUntil: (promise) => ctx.waitUntil(promise),
        label: 'worker.fetch',
      },
      async () => {
        // WebSocket upgrades bypass the router and middleware so nothing can
        // rewrite the 101 response.
        if (new URL(request.url).pathname === SYNC_SOCKET_PATH) {
          const response = await handleSyncSocket(request)
          releaseScopeWhenDone(null)
          return response
        }
        try {
          const response = await wwwRedirectMiddleware(request, () =>
            paraglideMiddleware(request, () => handler.fetch(request)),
          )
          return releaseScopeWhenDone(response)
        } catch (error) {
          releaseScopeWhenDone(null)
          await captureUnhandledServerErrorInPostHog({ error, request })
          throw error
        }
      },
    )
  },

  /** Per-minute Cron Trigger: let the purge coordinator drain due work. */
  async scheduled(
    _controller: unknown,
    env: PlatformBindings,
    ctx: WorkerContext,
  ): Promise<void> {
    if (!isMemoryPurgeConfigured() || !env.MEMORY_PURGE) return
    const namespace = env.MEMORY_PURGE
    const stub = namespace.get(namespace.idFromName(MEMORY_PURGE_COORDINATOR_NAME))
    ctx.waitUntil(
      stub
        .fetch(new Request('https://memory-purge.internal/tick', { method: 'POST' }))
        .then((response) => response.body?.cancel()),
    )
  },
}
