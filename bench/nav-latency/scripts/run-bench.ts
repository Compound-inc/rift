/**
 * Benchmark driver.
 *
 *   bun run scripts/run-bench.ts [--modes zero,fetch,...] [--profiles local,metro,...] [--reps 2] [--navs 24]
 *
 * One "session" = one fresh Chromium + one mode + one network profile:
 *  1. cold load `/` → time until the sidebar shows threads
 *  2. 2 s settle (what a user spends looking at the page)
 *  3. N first-visit navigations, cycling hover dwell 0 / 150 / 400 ms before click
 *  4. 8 revisits to threads already opened
 *  5. rename in the same tab → time until the sidebar shows the new title
 *  6. rename seen by a second client → time until client B shows it (20 s cap)
 *  7. reload of an opened thread in the same browser (warm cache)
 *  8. deep link to an unopened thread from a brand-new browser context
 * Bytes on the wire are captured via CDP for the main tab.
 *
 * Mode order is shuffled per repetition so drift (thermal, Postgres cache)
 * doesn't systematically favour one mode.
 */
import { chromium } from 'playwright'
import type { Browser, CDPSession, Page } from 'playwright'
import { mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { BASE_URL, PROFILES, applyProfile, startStack } from './stack'
import type { Profile } from './stack'
import { resetRenames } from '../src/seed'

const ALL_MODES = ['zero', 'zero-eager', 'fetch', 'hover', 'eager'] as const
type Mode = (typeof ALL_MODES)[number]

const args = new Map<string, string>()
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i].replace(/^--/, ''), process.argv[i + 1])
const modes = (args.get('modes')?.split(',') ?? [...ALL_MODES]) as Mode[]
const profiles = args.get('profiles')
  ? PROFILES.filter((p) => args.get('profiles')!.split(',').includes(p.name))
  : PROFILES
const reps = Number(args.get('reps') ?? 2)
const navCount = Number(args.get('navs') ?? 24)
const DWELLS = [0, 150, 400]
const REVISITS = 8
const SETTLE_MS = 2000
const READ_MS = 400

const CHROME =
  process.env.BENCH_CHROME ?? `${homedir()}/.cache/ms-playwright/chromium-1243/chrome-linux64/chrome`

/** Seeded shuffle so every mode visits the same threads in the same order. */
function shuffled<T>(items: T[], seed: number): T[] {
  const out = [...items]
  for (let i = out.length - 1; i > 0; i--) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    const j = seed % (i + 1)
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

/**
 * http = bytes on the wire (compressed), httpDecoded = application payload,
 * ws = WebSocket frame payloads (CDP only exposes the decoded payload; whether
 * permessage-deflate shrank it on the wire is recorded in wsExtensions).
 */
type Bytes = { http: number; httpDecoded: number; ws: number; requests: number; wsExtensions: string[] }

async function trackBytes(cdp: CDPSession) {
  const bytes: Bytes = { http: 0, httpDecoded: 0, ws: 0, requests: 0, wsExtensions: [] }
  await cdp.send('Network.enable')
  cdp.on('Network.dataReceived', (e) => (bytes.httpDecoded += e.dataLength))
  cdp.on('Network.webSocketHandshakeResponseReceived', (e) => {
    const headers = e.response.headers as Record<string, string>
    const ext = Object.entries(headers).find(([k]) => k.toLowerCase() === 'sec-websocket-extensions')?.[1]
    bytes.wsExtensions.push(ext ?? 'none')
  })
  cdp.on('Network.loadingFinished', (e) => {
    bytes.http += e.encodedDataLength
    bytes.requests++
  })
  cdp.on('Network.webSocketFrameReceived', (e) => (bytes.ws += e.response.payloadData.length))
  cdp.on('Network.webSocketFrameSent', (e) => (bytes.ws += e.response.payloadData.length))
  return bytes
}

async function newPage(browser: Browser, profile: Profile) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 900 } })
  const page = await context.newPage()
  const cdp = await context.newCDPSession(page)
  if (profile.cpuThrottle > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: profile.cpuThrottle })
  const bytes = await trackBytes(cdp)
  // Keep the page's own errors so a failed session explains itself.
  const logs: string[] = []
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') logs.push(`${m.type()}: ${m.text()}`.slice(0, 300))
  })
  page.on('pageerror', (e) => logs.push(`pageerror: ${e.message}`.slice(0, 300)))
  return { context, page, bytes, logs }
}

/**
 * Other containers on this host create/destroy docker networks, which Chrome
 * reports as ERR_NETWORK_CHANGED and aborts the navigation. Retry that only.
 */
async function goto(page: Page, url: string) {
  for (let attempt = 0; ; attempt++) {
    try {
      await page.goto(url, { waitUntil: 'commit' })
      return
    } catch (error) {
      if (attempt >= 3 || !String(error).includes('ERR_NETWORK_CHANGED')) throw error
    }
  }
}

const state = <T>(page: Page, fn: string) => page.evaluate(fn) as Promise<T>

async function waitBench(page: Page, expr: string, timeout = 60_000) {
  await page.waitForFunction(expr, undefined, { timeout, polling: 'raf' })
}

/** Waits in-page until a sidebar row shows `title`; returns ms from `start` (Date.now based). */
async function waitTitle(page: Page, threadId: string, title: string, timeoutMs: number) {
  return page.evaluate(
    ({ threadId, title, timeoutMs }) =>
      new Promise<number | null>((resolve) => {
        const deadline = Date.now() + timeoutMs
        const tick = () => {
          const el = document.querySelector(`[data-thread-id="${threadId}"]`)
          if (el?.textContent?.includes(title)) return resolve(Date.now())
          if (Date.now() > deadline) return resolve(null)
          requestAnimationFrame(tick)
        }
        tick()
      }),
    { threadId, title, timeoutMs },
  )
}

async function runSession(browser: Browser, mode: Mode, profile: Profile, rep: number) {
  const a = await newPage(browser, profile)
  const result: Record<string, unknown> = { mode, profile: profile.name, rep }
  try {
    return await runSteps(a, mode, profile, rep, browser, result)
  } catch (error) {
    const bench = await a.page.evaluate('JSON.stringify(window.__bench ?? null)').catch(() => 'n/a')
    const shot = new URL(`../results/raw/fail-${profile.name}-${mode}-${rep}.png`, import.meta.url).pathname
    await a.page.screenshot({ path: shot }).catch(() => undefined)
    throw new Error(`${String(error).split('\n')[0]} | step=${result.step} | bench=${bench} | logs=${a.logs.slice(-8).join(' || ')}`)
  }
}

async function runSteps(
  a: Awaited<ReturnType<typeof newPage>>,
  mode: Mode,
  profile: Profile,
  rep: number,
  browser: Browser,
  result: Record<string, unknown>,
) {
  result.step = 'cold'

  // 1. Cold load.
  await goto(a.page, `${BASE_URL}/?mode=${mode}`)
  await waitBench(a.page, 'window.__bench?.sidebarReady != null')
  result.coldSidebarMs = await state<number>(a.page, 'window.__bench.sidebarReady')
  result.bytesCold = { ...a.bytes, wsExtensions: [...a.bytes.wsExtensions] }

  // 2. Settle.
  await a.page.waitForTimeout(SETTLE_MS)
  result.eagerDoneMs = await state<number | null>(a.page, 'window.__bench.eagerDone')
  result.eagerCountAtFirstNav = await state<number>(a.page, 'window.__bench.eagerCount')

  // 3. First-visit navigations.
  result.step = 'navs'
  const ids = await a.page.$$eval('[data-thread-id]', (els) => els.map((e) => (e as HTMLElement).dataset.threadId!))
  // Skip pinned rows and the renamed rows used later; same order for every mode.
  const pool = shuffled(ids.slice(10, 100), 7)
  const firstVisits = pool.slice(0, navCount)
  const deepLinkTarget = pool[navCount + 1]
  const navs: Array<{ threadId: string; dwell: number; ms: number; kind: 'first' | 'revisit' }> = []

  const navigate = async (threadId: string, dwell: number, kind: 'first' | 'revisit') => {
    const link = a.page.locator(`[data-thread-id="${threadId}"]`)
    await link.scrollIntoViewIfNeeded()
    const before = await state<number>(a.page, 'window.__bench.navs.length')
    if (dwell > 0) {
      await link.hover()
      await a.page.waitForTimeout(dwell)
    }
    await link.click()
    await waitBench(a.page, `window.__bench.navs.length > ${before}`, 60_000)
    const ms = await state<number>(a.page, 'window.__bench.navs.at(-1).ms')
    navs.push({ threadId, dwell, ms, kind })
    await a.page.waitForTimeout(READ_MS)
  }

  for (let i = 0; i < firstVisits.length; i++) await navigate(firstVisits[i], DWELLS[i % DWELLS.length], 'first')
  for (const id of shuffled(firstVisits, 11).slice(0, REVISITS)) await navigate(id, 150, 'revisit')
  result.navs = navs
  result.bytesAfterNavs = { ...a.bytes, wsExtensions: [...a.bytes.wsExtensions] }

  // 5. Rename, same tab.
  result.step = 'rename-local'
  const renameLocal = ids[4]
  const t1 = `renamed-local-${mode}-${rep}`
  const t1Start = await a.page.evaluate(
    ([id, title]) => {
      const start = Date.now()
      window.__bench.rename!(id, title)
      return start
    },
    [renameLocal, t1] as const,
  )
  const t1Seen = await waitTitle(a.page, renameLocal, t1, 20_000)
  result.renameLocalMs = t1Seen == null ? null : t1Seen - t1Start

  // 6. Rename seen by another client (same user, separate browser profile).
  result.step = 'rename-remote'
  const b = await newPage(browser, profile)
  await goto(b.page, `${BASE_URL}/?mode=${mode}`)
  await waitBench(b.page, 'window.__bench?.sidebarReady != null')
  await b.page.waitForTimeout(1500)
  const renameRemote = ids[6]
  const t2 = `renamed-remote-${mode}-${rep}`
  const seenByB = waitTitle(b.page, renameRemote, t2, 20_000)
  const t2Start = await a.page.evaluate(
    ([id, title]) => {
      const start = Date.now()
      window.__bench.rename!(id, title)
      return start
    },
    [renameRemote, t2] as const,
  )
  const t2Seen = await seenByB
  result.renameRemoteMs = t2Seen == null ? null : t2Seen - t2Start
  await b.context.close()

  // 7. Warm reload of an opened thread.
  result.step = 'warm-reload'
  await goto(a.page, `${BASE_URL}/t/${firstVisits[0]}`)
  await waitBench(a.page, 'window.__bench?.firstThreadReady != null')
  result.warmReloadThreadMs = await state<number>(a.page, 'window.__bench.firstThreadReady')
  result.warmReloadSidebarMs = await state<number | null>(a.page, 'window.__bench.sidebarReady')
  await a.context.close()

  // 8. Cold deep link from a brand-new context.
  result.step = 'deep-link'
  const c = await newPage(browser, profile)
  await goto(c.page, `${BASE_URL}/t/${deepLinkTarget}?mode=${mode}`)
  await waitBench(c.page, 'window.__bench?.firstThreadReady != null')
  result.coldDeepLinkMs = await state<number>(c.page, 'window.__bench.firstThreadReady')
  result.bytesDeepLink = { ...c.bytes }
  await c.context.close()

  delete result.step
  return result
}

const stack = await startStack()
const outDir = new URL('../results/raw/', import.meta.url).pathname
mkdirSync(outDir, { recursive: true })
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const tag = process.env.BENCH_ZERO_COMPRESSION === '1' ? '-zero-compressed' : ''
const outFile = `${outDir}${stamp}${tag}.json`
const results: unknown[] = []

try {
  for (const profile of profiles) {
    await applyProfile(profile)
    for (let rep = 0; rep < reps; rep++) {
      for (const mode of shuffled(modes, 100 + rep)) {
        const browser = await chromium.launch({ executablePath: CHROME, args: ['--ignore-certificate-errors'] })
        const started = Date.now()
        try {
          const r = await runSession(browser, mode, profile, rep)
          results.push(r)
          const navs = r.navs as Array<{ ms: number; kind: string }>
          const first = navs.filter((n) => n.kind === 'first').map((n) => n.ms).sort((x, y) => x - y)
          console.log(
            `${profile.name.padEnd(12)} rep${rep} ${mode.padEnd(10)} cold=${Math.round(r.coldSidebarMs as number)}ms ` +
              `nav p50=${Math.round(first[first.length >> 1])}ms remote=${r.renameRemoteMs ?? 'never'} ` +
              `(${((Date.now() - started) / 1000).toFixed(0)}s)`,
          )
        } catch (error) {
          console.error(`${profile.name} rep${rep} ${mode} FAILED:`, error)
          results.push({ mode, profile: profile.name, rep, error: String(error) })
        } finally {
          await browser.close()
          await resetRenames()
          writeFileSync(
            outFile,
            JSON.stringify({ zeroCompression: process.env.BENCH_ZERO_COMPRESSION === '1', profiles, results }, null, 2),
          )
        }
      }
    }
  }
} finally {
  await stack.stop()
}
console.log(`wrote ${outFile}`)
