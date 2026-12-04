# Run Rift on Cloudflare with no extra services

## Context

Rift ran as one long-lived Bun process on Railway, with Postgres, Redis,
zero-cache and Qdrant as separate services. Redis was used for three things:
the active stream per thread, stop signals across instances (pub/sub plus Lua
scripts), and the replay buffer for resuming a stream. Those jobs only existed
because any app instance could receive any request for a thread.

The goal is to run everything on Cloudflare primitives while keeping instant
navigation. The navigation benchmark (`bench/nav-latency`) showed that instant
navigation comes from having data before the click, not from Zero itself.

## Decision

One Worker (TanStack Start through `@cloudflare/vite-plugin`) serves SSR, the
API, static assets and background jobs. Postgres stays the source of truth and
is reached through Hyperdrive with query caching disabled: the app reads its
own writes (sessions, generation status, branch versions, quotas) and cannot
tolerate cached SELECTs.

### Chat runs in one Durable Object per thread

`/api/chat` (POST turn, GET resume, DELETE stop) is forwarded to
`ChatThreadSession`, addressed by `idFromName(threadId)`. The object runs the
unchanged chat orchestrator and authenticates the forwarded request itself.

- Cloudflare runs one instance per thread, so the stream registry, stop
  intents and replay buffer are in-process maps (`StreamResumeService`).
  Redis, `resumable-stream`, leases and Lua scripts are gone.
- Generation is not tied to the client. An open outbound connection to the
  model keeps the object alive (up to 15 minutes per connection) and detached
  work goes through `waitUntil`.
- The object is pinned near the database with `DURABLE_OBJECT_LOCATION_HINT`.
  Chat setup makes dozens of sequential queries; streaming tokens to the user
  crosses the backbone once.
- Deploys restart Durable Objects. A storage marker plus an alarm detects a
  generation that died with its instance and marks the thread failed.

### Per-request database access

Workers cannot share sockets between requests. Each invocation opens a request
scope (`platform/request-scope.ts`, `AsyncLocalStorage`) holding its bindings,
`waitUntil` and a lazily created `pg` pool built from Hyperdrive. The pool that
services capture at startup is a facade that routes each call to the current
scope. Effect services, Better Auth and `zeroNodePg` needed no changes. Effect
v4 already gives every root fiber its own scheduler, so fibers from different
requests never run in each other's I/O context. Code outside a scope (Vitest,
CLI scripts) keeps a process-wide pool.

### Other replacements

| Before | After |
|---|---|
| Redis purge lease + 60 s in-process loop | `MemoryPurgeCoordinator` singleton Durable Object, alarm-driven, kicked by a per-minute Cron Trigger and after deletions |
| `Bun.S3Client` | R2 binding (`UPLOADS`); `aws4fetch` for S3-compatible stores |
| `workers/markdown-converter` over HTTP | Workers AI binding (`AI.toMarkdown`) in the app Worker |
| `/qr` read from disk | `ASSETS` binding |
| Fire-and-forget promises | `keepAlive` → `waitUntil` |
| Nitro `bun` preset, `bun .output/server/index.mjs` | `vite build` + `wrangler deploy` |

## Phases

1. **This change.** Workers + Hyperdrive + Durable Objects + R2 + Workers AI.
   Redis is removed. Zero keeps working: zero-cache runs where it does today
   and calls the Worker's `/api/zero/query` and `/api/zero/mutate`.
2. **Vectorize replaces Qdrant.** Same metadata filters (`scopeType`, `userId`,
   `projectId`, `ownerOrgId`, `attachmentId`). Copy the existing vectors, so no
   re-embedding. Delete by id, since Vectorize has no delete-by-filter.
3. **PlanetScale Postgres behind Hyperdrive.** It supports logical replication,
   so zero-cache keeps working during the move.
4. **Replace Zero.** Done on the branch; see `0013-rift-sync.md`. Originally planned as: scope-partitioned sync (per-scope version bumped in the
   write transaction), Durable Objects fan out pokes over hibernatable
   WebSockets, TanStack DB collections with router intent preloading on the
   client. Migrate one collection at a time in shadow mode, then retire
   zero-cache. After this phase nothing runs outside Cloudflare and PlanetScale.

## Consequences

- Production moves from Railway to Cloudflare in one cutover. `main` deploys
  to production, so this merges only alongside the deploy work: create the
  Hyperdrive config and R2 bucket, set secrets, point DNS.
- The Railway template and Bun self-hosting no longer work as they are.
  Self-hosting becomes "deploy this Worker to your Cloudflare account".
- Local development runs the server in workerd (`vite dev`). The `AI` binding
  needs `wrangler login`. Point `WRANGLER_CONFIG` at a copy without `ai` to work
  offline (markdown conversion then falls back to `CF_MARKDOWN_WORKER_URL`).
- Hyperdrive pools per transaction, so session-level Postgres state (advisory
  locks, `SET`) must be transaction-scoped. The self-host setup lock already
  uses `pg_advisory_xact_lock`.
- Better Auth's built-in rate limiter counts in memory, which on Workers is per
  isolate. Sign-in throttling needs shared storage (a Durable Object-backed
  `secondaryStorage`) before relying on it.
- A thread's stream replay lives in the memory of its Durable Object. A restart
  mid-turn loses the partial answer; the thread is marked failed and can be
  retried.

## Staging results (2026-12-03)

`rift-cf-staging` (see `infra/cf-staging/README.md`) runs this branch on
Cloudflare with Postgres behind Hyperdrive and a real Workers AI model.
Verified there: streaming turns with reasoning, client disconnect + resume
replaying the whole answer, stop from a second request, cross-user 403,
concurrent threads, AI titles, R2 uploads with signed reads, PDF conversion
through the AI binding, attachments reaching the model, and thread switching
in the UI in 7-40 ms. Deploying a new version mid-generation did not interrupt
it: the in-flight request finished on the old version.

Findings fixed along the way:
- Bodies read from R2 have no MIME type, which `AI.toMarkdown` rejects; the
  type now comes from R2 metadata or the file extension.
- Better Auth did not see client IPs on Workers; it now reads
  `cf-connecting-ip`.
- Workers AI Llama models stream each token in two formats and
  `workers-ai-provider` emits both, doubling text. Staging uses
  `@cf/openai/gpt-oss-120b`, with extra output headroom for reasoning.

Later the same day staging moved fully onto Cloudflare and PlanetScale: the
database to a Cloudflare-billed PlanetScale Postgres behind Hyperdrive, and
zero-cache to a Cloudflare Container (`infra/cf-staging/zero-cache-worker`).
That surfaced a production-relevant constraint: the smallest PlanetScale node
allows 25 connections, while zero-cache's default pools open about 56. Phase 3
must cap zero-cache pools (`ZERO_NUM_SYNC_WORKERS`, `ZERO_*_MAX_CONNS`) and
Hyperdrive's origin limit, or use a larger node. zero-cache also needs a role
with `REPLICATION`; the integration's role lacks it, so a dedicated role is
created by switching to the `postgres` role.
