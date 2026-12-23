import { AsyncLocalStorage } from 'node:async_hooks'
import type { Pool } from 'pg'
import type { PlatformBindings } from './bindings'

/**
 * Per-invocation platform state.
 *
 * Cloudflare Workers forbid sharing I/O objects (sockets, streams) between
 * invocations: a `pg` connection opened while serving request A throws
 * "Cannot perform I/O on behalf of a different request" when request B touches
 * it. Rift's backend was written for a long-lived Bun process with one global
 * pool, so instead of threading a client through every Effect service we keep
 * the invocation's resources here and let the module-level facades
 * (`getZeroUpstreamPool`, `runDetached*`, `getPlatformBindings`) resolve them.
 *
 * Every entry point that runs on Cloudflare opens one with `withRequestScope`:
 * the Worker `fetch` handler in `src/server.ts` and each Durable Object method
 * that may touch Postgres. Code running outside a scope (Vitest, CLI scripts)
 * falls back to process-wide behaviour, which is correct there.
 */
export type RequestScope = {
  readonly bindings: PlatformBindings | undefined
  /** Extends the invocation until the promise settles (Workers `waitUntil`). */
  readonly waitUntil: ((promise: Promise<unknown>) => void) | undefined
  /** Human-readable origin for diagnostics, e.g. `worker.fetch`, `do.chat`. */
  readonly label: string
  /** Lazily created Postgres pool owned by this invocation. */
  pool?: Pool
  /** Background work registered through `keepAlive`, still running. */
  readonly pending: Set<Promise<unknown>>
}

const storage = new AsyncLocalStorage<RequestScope>()

/** Runs `fn` inside a fresh scope. Nested calls get their own scope. */
export function runInRequestScope<T>(
  input: {
    readonly bindings: PlatformBindings | undefined
    readonly waitUntil?: (promise: Promise<unknown>) => void
    readonly label: string
  },
  fn: () => T,
): T {
  const scope: RequestScope = {
    bindings: input.bindings,
    waitUntil: input.waitUntil,
    label: input.label,
    pending: new Set(),
  }
  return storage.run(scope, fn)
}

/**
 * Runs a Cloudflare entry point (Worker handler, Durable Object method) in a
 * fresh scope and always releases it: after the response body has been sent
 * when `fn` returns a `Response`, right away when it returns anything else or
 * throws. Every entry point should use this rather than pairing
 * `runInRequestScope` and `releaseScopeWhenDone` by hand.
 */
export function withRequestScope<T>(
  bindings: PlatformBindings | undefined,
  invocation: { readonly waitUntil: (promise: Promise<unknown>) => void },
  label: string,
  fn: () => Promise<T>,
): Promise<T> {
  const input = { bindings, label, waitUntil: (promise: Promise<unknown>) => invocation.waitUntil(promise) }
  return runInRequestScope(input, async () => {
    let result: T
    try {
      result = await fn()
    } catch (error) {
      releaseScopeWhenDone(null)
      throw error
    }
    if (result instanceof Response) return releaseScopeWhenDone(result) as T
    releaseScopeWhenDone(null)
    return result
  })
}

export function getRequestScope(): RequestScope | undefined {
  return storage.getStore()
}

/**
 * Bindings for the current invocation, or `undefined` outside Cloudflare
 * (tests, scripts, `bun` CLI tools).
 */
export function getPlatformBindings(): PlatformBindings | undefined {
  return storage.getStore()?.bindings
}

/**
 * Keeps background work alive after the response is sent. Outside a scope the
 * promise simply runs to completion in the host process.
 */
export function keepAlive(promise: Promise<unknown>): void {
  const settled = promise.catch(() => undefined)
  const scope = storage.getStore()
  if (!scope) return
  scope.pending.add(settled)
  void settled.finally(() => scope.pending.delete(settled))
  scope.waitUntil?.(settled)
}

/**
 * Closes the scope's Postgres pool once the response body has been fully sent
 * (or cancelled) and all `keepAlive` work has settled, so Hyperdrive
 * connections are returned promptly instead of idling until pg's timeout.
 *
 * Call it as the last step of a scoped handler; it returns the response to
 * send (wrapped to observe body completion). Pass `null` when there is no
 * response, e.g. from an alarm.
 */
export function releaseScopeWhenDone<T extends Response | null>(response: T): T {
  const scope = storage.getStore()
  if (!scope) return response

  let bodyDone: Promise<void> = Promise.resolve()
  let result = response
  // Only a scope that already used Postgres can still be using it while the
  // body streams. Everything else (forwarded Durable Object streams, R2 file
  // responses) passes through untouched, keeping native stream piping and
  // Content-Length. A pool created later is closed after background work.
  if (response?.body && scope.pool) {
    const observed = observeBodyCompletion(response.body)
    bodyDone = observed.done
    result = new Response(observed.stream, response) as T
  }

  const cleanup = bodyDone
    .then(() => drainPending(scope))
    .then(async () => {
      const pool = scope.pool
      scope.pool = undefined
      await pool?.end()
    })
    .catch(() => undefined)
  scope.waitUntil?.(cleanup)
  return result
}

async function drainPending(scope: RequestScope) {
  // Settled work removes itself; new work may be added while we wait.
  while (scope.pending.size > 0) {
    await Promise.allSettled([...scope.pending])
  }
}

function observeBodyCompletion(body: ReadableStream<Uint8Array>) {
  let finish!: () => void
  const done = new Promise<void>((resolve) => {
    finish = resolve
  })
  const reader = body.getReader()
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const chunk = await reader.read()
        if (chunk.done) {
          controller.close()
          finish()
          return
        }
        controller.enqueue(chunk.value)
      } catch (error) {
        controller.error(error)
        finish()
      }
    },
    async cancel(reason) {
      finish()
      await reader.cancel(reason).catch(() => undefined)
    },
  })
  return { stream, done }
}

/** True when running inside workerd (deployed Worker or `vite dev`). */
export const isWorkersRuntime =
  typeof navigator !== 'undefined' &&
  navigator.userAgent === 'Cloudflare-Workers'
