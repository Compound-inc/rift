import { Pool } from 'pg'
import type { PoolClient, PoolConfig } from 'pg'
import {
  getRequestScope,
  isWorkersRuntime,
} from '@/lib/backend/platform/request-scope'

/**
 * Upstream Postgres access for every backend service.
 *
 * Callers receive one long-lived `Pool` object (Effect layers, Better Auth and
 * Zero's `zeroNodePg` all capture it once at construction), but the object is
 * a facade: each `connect()`/`query()` is routed to a pool owned by the
 * current request scope (see `platform/request-scope.ts`).
 *
 * - On Cloudflare every Worker request and Durable Object invocation gets its
 *   own pool built from the Hyperdrive connection string. Hyperdrive keeps the
 *   real connections to Postgres warm, so a per-request pool is cheap, and it
 *   is the only safe option: sockets cannot cross request boundaries.
 * - Outside a scope (Vitest, CLI scripts) a single process-wide pool is used,
 *   matching the old Bun server behaviour.
 *
 * The facade extends `pg.Pool` because `zeroNodePg` checks `instanceof Pool`
 * to decide whether to check out a client per transaction.
 */

/** Concurrent queries a single request may run (Effect `concurrency` fan-out). */
const SCOPED_POOL_MAX_CONNECTIONS = 5

let processPool: Pool | undefined
let facade: UpstreamPoolFacade | null | undefined

function readEnvConnectionString(): string | null {
  const raw = process.env.ZERO_UPSTREAM_DB?.trim()
  return raw && raw.length > 0 ? raw : null
}

function resolveConnectionString(): string | null {
  const hyperdrive = getRequestScope()?.bindings?.HYPERDRIVE?.connectionString
  return hyperdrive ?? readEnvConnectionString()
}

function createBackingPool(config: PoolConfig): Pool {
  const pool = new Pool(config)
  // An idle client error is emitted on the pool; without a listener Node's
  // EventEmitter would throw and take the invocation down.
  // Test doubles of `pg` may omit the EventEmitter surface.
  if (typeof pool.on === 'function') {
    pool.on('error', (error) => {
      console.error('Unexpected upstream Postgres pool error', error)
    })
  }
  return pool
}

function resolveBackingPool(): Pool {
  const scope = getRequestScope()
  if (scope) {
    if (!scope.pool) {
      const connectionString = resolveConnectionString()
      if (!connectionString) throw missingDatabaseError()
      scope.pool = createBackingPool({
        connectionString,
        max: SCOPED_POOL_MAX_CONNECTIONS,
      })
    }
    return scope.pool
  }

  if (isWorkersRuntime) {
    // A query that escaped its scope would reuse another request's socket.
    throw new Error(
      'Upstream Postgres used outside a request scope. Wrap the entry point in runInRequestScope().',
    )
  }

  if (!processPool) {
    const connectionString = readEnvConnectionString()
    if (!connectionString) throw missingDatabaseError()
    processPool = createBackingPool({ connectionString })
  }
  return processPool
}

function missingDatabaseError() {
  return new Error(
    'Missing Postgres connection: bind HYPERDRIVE or set ZERO_UPSTREAM_DB.',
  )
}

class UpstreamPoolFacade extends Pool {
  constructor() {
    // No connection settings here: the facade never opens sockets itself.
    super({ application_name: 'rift-upstream-postgres' })
  }

  override connect(): Promise<PoolClient>
  override connect(
    callback: (
      err: Error | undefined,
      client: PoolClient | undefined,
      done: (release?: unknown) => void,
    ) => void,
  ): void
  override connect(callback?: (...args: Array<any>) => void): any {
    let backing: Pool
    try {
      backing = resolveBackingPool()
    } catch (error) {
      if (callback) {
        callback(error, undefined, () => undefined)
        return
      }
      return Promise.reject(error)
    }
    return callback ? backing.connect(callback) : backing.connect()
  }

  override query(...args: Array<any>): any {
    let backing: Pool
    try {
      backing = resolveBackingPool()
    } catch (error) {
      const callback = args.find((arg) => typeof arg === 'function')
      if (callback) {
        callback(error)
        return
      }
      return Promise.reject(error)
    }
    return (backing.query as (...a: Array<any>) => unknown)(...args)
  }

  /**
   * Scoped pools die with their invocation, so ending the facade only closes
   * the process-wide pool used by scripts and tests.
   */
  override end(): Promise<void>
  override end(callback: () => void): void
  override end(callback?: () => void): any {
    const pool = processPool
    processPool = undefined
    const done = pool ? pool.end() : Promise.resolve()
    if (callback) {
      void done.then(callback, callback)
      return
    }
    return done
  }
}

/** Shared pool facade, or `null` when no database is configured at all. */
export function getZeroUpstreamPool(): Pool | null {
  if (facade !== undefined) return facade
  // Workers only learn their Hyperdrive binding per request, so a missing
  // env string there does not mean "no database".
  facade =
    isWorkersRuntime || readEnvConnectionString()
      ? new UpstreamPoolFacade()
      : null
  return facade
}

export function requireZeroUpstreamPool(): Pool {
  const pool = getZeroUpstreamPool()
  if (pool) return pool
  throw new Error('Missing required environment variable ZERO_UPSTREAM_DB.')
}
