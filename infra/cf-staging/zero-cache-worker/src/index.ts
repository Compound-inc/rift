import { Container } from '@cloudflare/containers'

type Env = {
  ZERO_CACHE: DurableObjectNamespace<ZeroCache>
  ZERO_UPSTREAM_DB: string
  ZERO_ADMIN_PASSWORD: string
  ZERO_QUERY_URL: string
  ZERO_MUTATE_URL: string
}

/**
 * Runs rocicorp/zero (zero-cache) in a single Cloudflare Container.
 *
 * - One instance (`getByName('primary')`): zero-cache owns one replication
 *   slot and one SQLite replica, so it must not be scaled out naively.
 * - The replica lives on ephemeral disk. A cold start re-syncs from Postgres
 *   (seconds for staging-sized data).
 * - zero-cache drains itself when nothing probes `/keepalive` for ~20 s (it
 *   expects a load balancer health check). A small Node loop in the same
 *   container plays that role, so the container's lifetime is governed only
 *   by `sleepAfter` (no client traffic for that long lets it sleep).
 * - Connection pools are capped. zero-cache's defaults (20 upstream + 30 CVR +
 *   5 change-log + replication) exhaust a small PlanetScale node's
 *   max_connections (25, of which PlanetScale uses ~4 and Hyperdrive is
 *   capped at 6) and starve the app. With these caps zero-cache holds about 11
 *   (it keeps ~4 CVR connections regardless of a lower cap).
 */
export class ZeroCache extends Container<Env> {
  defaultPort = 4848
  sleepAfter = '2h'
  enableInternet = true
  entrypoint = [
    '/bin/sh',
    '-c',
    [
      `node -e "setInterval(() => fetch('http://127.0.0.1:4848/keepalive').catch(() => {}), 5000)" &`,
      'exec npx zero-cache',
    ].join(' '),
  ]

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.envVars = {
      ZERO_UPSTREAM_DB: env.ZERO_UPSTREAM_DB,
      ZERO_REPLICA_FILE: '/tmp/zero-replica.db',
      ZERO_APP_PUBLICATIONS: 'zero_data',
      ZERO_QUERY_URL: env.ZERO_QUERY_URL,
      ZERO_MUTATE_URL: env.ZERO_MUTATE_URL,
      ZERO_QUERY_FORWARD_COOKIES: 'true',
      ZERO_MUTATE_FORWARD_COOKIES: 'true',
      ZERO_ADMIN_PASSWORD: env.ZERO_ADMIN_PASSWORD,
      ZERO_WEBSOCKET_COMPRESSION: 'true',
      ZERO_LOG_LEVEL: 'info',
      ZERO_NUM_SYNC_WORKERS: '1',
      ZERO_UPSTREAM_MAX_CONNS: '2',
      ZERO_CVR_MAX_CONNS: '2',
      ZERO_CHANGE_MAX_CONNS: '2',
      ZERO_PORT: '4848',
    }
  }
}

const RESTART_PATH = '/__rift/restart'

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const stub = env.ZERO_CACHE.getByName('primary')
    const url = new URL(request.url)
    // Environment changes only apply when the container starts. Operators
    // restart it with the zero admin password; the next request starts it again.
    if (url.pathname === RESTART_PATH) {
      if (request.headers.get('authorization') !== `Bearer ${env.ZERO_ADMIN_PASSWORD}`) {
        return new Response('Unauthorized', { status: 401 })
      }
      await stub.destroy()
      return new Response('restarting', { status: 202 })
    }
    // WebSocket upgrades must be proxied from inside the Durable Object.
    return stub.fetch(request)
  },
}
