/**
 * Starts the host-side processes (app server, zero-cache) and drives Toxiproxy.
 *
 * Network profiles are applied symmetrically to the app proxy and the
 * zero-cache proxy, so HTTP fetches and the Zero WebSocket see the same link.
 * Latency is split evenly between directions (RTT = 2 × one-way). Toxiproxy's
 * latency toxic delays each chunk relative to when it arrived, so streams stay
 * pipelined like a real long link; the bandwidth toxic serialises bytes.
 */
import { mkdirSync, rmSync } from 'node:fs'
import type { Subprocess } from 'bun'

const ROOT = new URL('..', import.meta.url).pathname
const TOXI = 'http://127.0.0.1:18474'
const WORK = '/tmp/rift-nav-bench'

export const BASE_URL = 'https://127.0.0.1:28443'
export const DB_URL = 'postgres://bench:bench@127.0.0.1:55432/bench'

export type Profile = {
  name: string
  label: string
  rttMs: number
  jitterMs: number
  /** KB/s; undefined = unlimited. */
  downKBps?: number
  upKBps?: number
  /** Chrome CPU slowdown factor (mobile devices). */
  cpuThrottle: number
}

export const PROFILES: Profile[] = [
  { name: 'local', label: 'Local (0 ms)', rttMs: 0, jitterMs: 0, cpuThrottle: 1 },
  { name: 'metro', label: 'Same region (20 ms RTT)', rttMs: 20, jitterMs: 2, cpuThrottle: 1 },
  { name: 'continental', label: 'Cross-region (80 ms RTT)', rttMs: 80, jitterMs: 5, cpuThrottle: 1 },
  {
    name: 'mobile-4g',
    label: '4G phone (150 ms, 9 Mbps, 4× CPU)',
    rttMs: 150,
    jitterMs: 15,
    downKBps: 1100,
    upKBps: 375,
    cpuThrottle: 4,
  },
  {
    name: 'poor-3g',
    label: 'Poor 3G (400 ms, 1.6 Mbps, 4× CPU)',
    rttMs: 400,
    jitterMs: 40,
    downKBps: 200,
    upKBps: 90,
    cpuThrottle: 4,
  },
]

const PROXIES = [
  { name: 'app', listen: '127.0.0.1:28443', upstream: '127.0.0.1:18443' },
  { name: 'zero', listen: '127.0.0.1:28444', upstream: '127.0.0.1:18444' },
]

async function toxi(path: string, init?: RequestInit) {
  const res = await fetch(`${TOXI}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json' },
  })
  if (!res.ok && res.status !== 404) throw new Error(`toxiproxy ${path}: ${res.status} ${await res.text()}`)
  return res
}

/** Recreates both proxies with the profile's toxics (drops open connections). */
export async function applyProfile(profile: Profile) {
  for (const p of PROXIES) {
    await toxi(`/proxies/${p.name}`, { method: 'DELETE' })
    await toxi('/proxies', { method: 'POST', body: JSON.stringify({ ...p, enabled: true }) })
    const add = (body: object) =>
      toxi(`/proxies/${p.name}/toxics`, { method: 'POST', body: JSON.stringify(body) })
    if (profile.rttMs > 0) {
      for (const stream of ['downstream', 'upstream']) {
        await add({
          name: `latency_${stream}`,
          type: 'latency',
          stream,
          attributes: { latency: Math.round(profile.rttMs / 2), jitter: Math.round(profile.jitterMs / 2) },
        })
      }
    }
    if (profile.downKBps) {
      await add({ name: 'bw_down', type: 'bandwidth', stream: 'downstream', attributes: { rate: profile.downKBps } })
    }
    if (profile.upKBps) {
      await add({ name: 'bw_up', type: 'bandwidth', stream: 'upstream', attributes: { rate: profile.upKBps } })
    }
  }
}

async function waitFor(url: string, timeoutMs: number, tls = false) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, tls ? ({ tls: { rejectUnauthorized: false } } as RequestInit) : undefined)
      if (res.status < 500) return
    } catch {}
    await Bun.sleep(250)
  }
  throw new Error(`timed out waiting for ${url}`)
}

export type Stack = { stop: () => Promise<void> }

/** Starts app server + a fresh zero-cache (new replica file every time). */
export async function startStack(): Promise<Stack> {
  // A stale server from an interrupted run would silently serve old code.
  for (const port of [18080, 14848, 14849]) {
    const inUse = await fetch(`http://127.0.0.1:${port}/`).then(() => true, () => false)
    if (inUse) throw new Error(`port ${port} is already in use; stop the old bench processes first`)
  }
  rmSync(WORK, { recursive: true, force: true })
  mkdirSync(WORK, { recursive: true })

  const procs: Subprocess[] = []
  const server = Bun.spawn(['bun', 'run', `${ROOT}src/server.ts`], {
    cwd: ROOT,
    stdout: Bun.file(`${WORK}/server.log`),
    stderr: Bun.file(`${WORK}/server.err.log`),
  })
  procs.push(server)

  const zero = Bun.spawn(['node', `${ROOT}node_modules/@rocicorp/zero/out/zero/src/cli.js`], {
    cwd: WORK,
    env: {
      ...process.env,
      ZERO_UPSTREAM_DB: DB_URL,
      ZERO_REPLICA_FILE: `${WORK}/zero.db`,
      ZERO_PORT: '14848',
      ZERO_CHANGE_STREAMER_PORT: '14849',
      ZERO_APP_PUBLICATIONS: 'zero_data',
      ZERO_APP_ID: 'navbench',
      ZERO_QUERY_URL: 'http://127.0.0.1:18080/api/zero/query',
      ZERO_MUTATE_URL: 'http://127.0.0.1:18080/api/zero/mutate',
      ZERO_ADMIN_PASSWORD: 'bench',
      ZERO_LOG_LEVEL: process.env.BENCH_ZERO_LOG ?? 'warn',
      // Off by default in zero-cache (and not set in Rift's env template).
      // BENCH_ZERO_COMPRESSION=1 enables permessage-deflate for comparison.
      ZERO_WEBSOCKET_COMPRESSION: process.env.BENCH_ZERO_COMPRESSION === '1' ? 'true' : 'false',
      NODE_ENV: 'production',
    },
    stdout: Bun.file(`${WORK}/zero.log`),
    stderr: Bun.file(`${WORK}/zero.err.log`),
  })
  procs.push(zero)

  // Never leave orphaned children behind if the driver dies or is interrupted.
  const killAll = () => procs.forEach((p) => p.kill())
  process.once('exit', killAll)
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => (killAll(), process.exit(130)))

  await waitFor('http://127.0.0.1:18080/api/threads?limit=1', 30_000)
  await waitFor('http://127.0.0.1:14848/keepalive', 120_000)
  // Production zero-cache drains itself when its load balancer stops probing
  // /keepalive for 20 s. Act as that load balancer.
  const heartbeat = setInterval(() => {
    fetch('http://127.0.0.1:14848/keepalive').catch(() => undefined)
  }, 5_000)
  // Through Caddy too, so its internal CA and certs exist before the browser connects.
  await applyProfile(PROFILES[0])
  await waitFor(`${BASE_URL}/api/threads?limit=1`, 30_000, true)

  return {
    stop: async () => {
      clearInterval(heartbeat)
      for (const p of procs) p.kill()
      await Promise.all(procs.map((p) => p.exited))
    },
  }
}

if (import.meta.main) {
  const stack = await startStack()
  console.log(`stack up: ${BASE_URL}/?mode=zero (Ctrl+C to stop)`)
  process.on('SIGINT', async () => {
    await stack.stop()
    process.exit(0)
  })
  await new Promise(() => {})
}
