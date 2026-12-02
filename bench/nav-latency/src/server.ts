/**
 * Benchmark app server (runs on the host, behind Caddy + Toxiproxy).
 *
 * Serves:
 * - the SPA shell and the per-family client bundle (`zero` or `query`), so each
 *   approach pays for its own JS size;
 * - a plain REST API used by the fetch/prefetch modes;
 * - Zero's query/mutate endpoints that zero-cache calls (colocated, no injected
 *   latency, like Rift's API sitting next to zero-cache in one region).
 *
 * Neither path does auth: Rift's endpoints both resolve a session first, so
 * dropping it keeps the comparison symmetric.
 */
import { handleQueryRequest, PushProcessor } from '@rocicorp/zero/server'
import { zeroNodePg } from '@rocicorp/zero/server/adapters/pg'
import { addContextToQuery } from '@rocicorp/zero/bindings'
import { mustGetQuery } from '@rocicorp/zero'
import pg from 'pg'
import { BENCH_USER_ID, mutators, queries, schema, type ZeroContext } from './zero'
import { DB_URL } from './seed'

const PORT = Number(process.env.BENCH_APP_PORT ?? 18080)
const DIST = new URL('../dist/', import.meta.url).pathname
const MODES = ['zero', 'zero-eager', 'fetch', 'hover', 'eager'] as const
type Mode = (typeof MODES)[number]

const pool = new pg.Pool({ connectionString: DB_URL, max: 20 })
const zeroDb = zeroNodePg(schema, pool)
const context: ZeroContext = { userID: BENCH_USER_ID }

const json = (body: unknown, init?: ResponseInit) =>
  new Response(JSON.stringify(body), {
    ...init,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...init?.headers },
  })

/** Mode comes from `?mode=` and sticks via cookie so deep links and reloads keep it. */
function resolveMode(req: Request, url: URL): { mode: Mode; setCookie?: string } {
  const fromQuery = url.searchParams.get('mode') as Mode | null
  if (fromQuery && MODES.includes(fromQuery)) {
    return { mode: fromQuery, setCookie: `bench_mode=${fromQuery}; Path=/; SameSite=Lax; Secure` }
  }
  const cookie = req.headers.get('cookie')?.match(/bench_mode=([a-z-]+)/)?.[1] as Mode | undefined
  return { mode: cookie && MODES.includes(cookie) ? cookie : 'fetch' }
}

function shell(mode: Mode): string {
  const bundle = mode.startsWith('zero') ? 'zero' : 'query'
  return `<!doctype html><html><head><meta charset="utf-8"><title>nav bench (${mode})</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/assets/app.css">
<script>window.__BENCH_MODE=${JSON.stringify(mode)}</script>
<script type="module" src="/assets/${bundle}.js"></script></head>
<body><div id="root"></div></body></html>`
}

Bun.serve({
  port: PORT,
  hostname: '127.0.0.1',
  idleTimeout: 120,
  async fetch(req) {
    const url = new URL(req.url)
    const path = url.pathname

    if (path.startsWith('/assets/')) {
      const file = Bun.file(DIST + path.slice('/assets/'.length))
      if (!(await file.exists())) return new Response('not found', { status: 404 })
      // Bundles are rebuilt per run, so treat them like hashed assets.
      return new Response(file, { headers: { 'cache-control': 'public, max-age=31536000, immutable' } })
    }

    if (path === '/api/threads' && req.method === 'GET') {
      const limit = Math.min(Number(url.searchParams.get('limit') ?? 100), 500)
      const { rows } = await pool.query(
        `SELECT id, user_id AS "userId", title, pinned, updated_at AS "updatedAt"
         FROM thread WHERE user_id = $1
         ORDER BY pinned DESC, updated_at DESC, id DESC LIMIT $2`,
        [BENCH_USER_ID, limit],
      )
      return json(rows)
    }

    const messagesMatch = path.match(/^\/api\/threads\/([^/]+)\/messages$/)
    if (messagesMatch && req.method === 'GET') {
      // Same ownership semantics as the Zero query (message.user_id + parent thread owner).
      const { rows } = await pool.query(
        `SELECT m.id, m.thread_id AS "threadId", m.user_id AS "userId", m.role, m.content, m.created_at AS "createdAt"
         FROM message m JOIN thread t ON t.id = m.thread_id AND t.user_id = $2
         WHERE m.thread_id = $1 AND m.user_id = $2 ORDER BY m.created_at ASC`,
        [messagesMatch[1], BENCH_USER_ID],
      )
      return json(rows)
    }

    const renameMatch = path.match(/^\/api\/threads\/([^/]+)\/rename$/)
    if (renameMatch && req.method === 'POST') {
      const { title } = (await req.json()) as { title: string }
      const { rows } = await pool.query(
        `UPDATE thread SET title = $1, updated_at = $2 WHERE id = $3 AND user_id = $4
         RETURNING id, user_id AS "userId", title, pinned, updated_at AS "updatedAt"`,
        [title, Date.now(), renameMatch[1], BENCH_USER_ID],
      )
      return json(rows[0] ?? null, { status: rows[0] ? 200 : 404 })
    }

    if (path === '/api/zero/query' && req.method === 'POST') {
      const result = await handleQueryRequest(
        (name, args) => addContextToQuery(mustGetQuery(queries, name)(args as never) as never, context),
        schema,
        req,
        'error',
      )
      return json(result, { status: result[0] === 'transformFailed' ? 400 : 200 })
    }

    if (path === '/api/zero/mutate' && req.method === 'POST') {
      const processor = new PushProcessor(zeroDb, context, 'error')
      return json(await processor.process(mutators, req))
    }

    if (path === '/favicon.ico') return new Response(null, { status: 204 })

    // Everything else is the SPA shell.
    const { mode, setCookie } = resolveMode(req, url)
    return new Response(shell(mode), {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        ...(setCookie ? { 'set-cookie': setCookie } : {}),
      },
    })
  },
})

console.log(`bench app server on http://127.0.0.1:${PORT}`)
