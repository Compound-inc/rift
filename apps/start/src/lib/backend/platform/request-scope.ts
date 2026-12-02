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
 * A scope is opened by every entry point that runs on Cloudflare:
 * the Worker `fetch`/`scheduled` handlers in `src/server.ts` and each Durable
 * Object method. Code running outside a scope (Vitest, CLI scripts) falls back
 * to process-wide behaviour, which is correct there.
 */
export type RequestScope = {
  readonly bindings: PlatformBindings | undefined
  /** Extends the invocation until the promise settles (Workers `waitUntil`). */
  readonly waitUntil: ((promise: Promise<unknown>) => void) | undefined
  /** Human-readable origin for diagnostics, e.g. `worker.fetch`, `do.chat`. */
  readonly label: string
  /** Lazily created Postgres pool owned by this invocation. */
  pool?: Pool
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
  }
  return storage.run(scope, fn)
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
  storage.getStore()?.waitUntil?.(settled)
}

/** True when running inside workerd (deployed Worker or `vite dev`). */
export const isWorkersRuntime =
  typeof navigator !== 'undefined' &&
  navigator.userAgent === 'Cloudflare-Workers'
