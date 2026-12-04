# Handoff: Cloudflare migration (PR #64)

Resume point for an agent picking this work up on another machine. It was
written on 2026-12-03, when the original dev machine was about to be wiped.

**Agent reading this: do not start any work from this file.** Load the context,
check the setup below, report what you found, and wait for the user to say
what to do next. Delete this file before PR #64 merges.

## Where things are

- Branch `feat/cloudflare-platform-migration`, PR
  [#64](https://github.com/Compound-inc/rift/pull/64). The last code commit is
  `3214195c`; the commit after it only adds this file.
- Intent and design: `docs/adr/0012-cloudflare-platform.md` (Workers, Durable
  Objects, Hyperdrive, R2, Workers AI) and `docs/adr/0013-rift-sync.md` (Rift
  sync, the Zero replacement).
- Staging setup and the commands to operate it: `infra/cf-staging/README.md`.
- The PR body holds the full history: what changed, proof, the council review
  table with every round's fixes and declines, the cutover checklist and known
  gaps. Read it with `gh pr view 64`.

## State

Everything the user asked for so far is done:

1. Migrate Rift to Cloudflare Workers while keeping instant navigation.
2. Remove Redis and run chat generation in one `ChatThreadSession` Durable
   Object per thread.
3. Benchmark Zero against plain router preloading (`bench/nav-latency`).
4. Host a staging deployment that does not affect production, on Cloudflare
   plus PlanetScale Postgres through Hyperdrive.
5. Replace Zero and zero-cache with Rift sync: server-run ZQL, Postgres
   triggers that bump per-scope versions, a `SyncHub` Durable Object that
   pokes WebSocket clients, and a client engine with optimistic writes and
   IndexedDB snapshots.
6. A council code-quality review (`/council /thermo-nuclear-code-quality-review`),
   seven rounds, ended after round 7. Scores: round 1 6/5/7, round 2 7/7,
   rounds 3 to 7 GPT Sol 7 each. Claude Fable was rate-limited from round 3 on
   and Grok was never available after round 1 (its CLI was not logged in).
   Every finding that held up is fixed; declines are listed in the PR body.

Last verification, on `3214195c`:

- typecheck and lint clean;
- unit tests pass with a dummy database URL. The only failures are the two
  integration tests that need a real Postgres, and they fail on `main` too;
- staging Worker deployed with migrations `20261203`–`20261207` applied, and
  the full staging regression passed. Chats stream and save, thread switches
  take 12–42 ms, a rename from another session shows up in about 0.5–1.6 s, a
  wrong identity gets 409 and a bad batch 400, a reload with the sync endpoint
  blocked still paints from cache, and finished turns stay `completed` after
  their recovery alarm.

Nothing is pending. Possible next steps, only when the user asks:

- one more council round with Claude Fable, and Grok after `grok login`;
- the production cutover (checklist in the PR body). Migration `20261207`
  changes the format of `rift.sync_changed`, which the old Worker code can't
  read, so that migration and the deploy go out together;
- the known gaps in the PR body: the Better Auth rate limiter counts per
  isolate on Workers, and Qdrant moves to Vectorize in a later phase.

## Rules that still apply

- **Do not merge PR #64.** Merging to `main` deploys to production, and this
  branch can only go out together with the cutover steps.
- Do not touch production. In the Cloudflare account, touch only the staging
  resources listed in `infra/cf-staging/README.md`. The other Workers,
  Hyperdrive configs and buckets there belong to live apps.
- Secrets live only in `~/.config/rift-cf-staging/env` (mode 600) and are never
  committed. The user declined entering secrets through a chat card: don't ask
  for them in chat.
- The user has given full autonomy on Rift: commit, push and open PRs without
  asking, and report afterwards. Merges are still theirs.
- Fight scope creep. Fix what was asked, and decline restructurings that add
  no behavior or clarity gain.

## Setting up the new machine

Not in git; the user carries these over in a private bundle:

- `~/.config/rift-cf-staging/env`: `CLOUDFLARE_API_TOKEN` (staging deploy
  token, created 2026-12-03 with a 30-day expiry), `CLOUDFLARE_ACCOUNT_ID`,
  `BETTER_AUTH_SECRET`, `BYOK_ENCRYPTION_KEY_B64`,
  `PLANETSCALE_STAGING_PASSWORD`, `STAGING_TEST_EMAIL`,
  `STAGING_TEST_PASSWORD`, and `DBADMIN_TOKEN` (left over from zero-cache, no
  longer used).
- The agent memory notes for this repo and the session transcripts.
- The scratch scripts used for the staging regression (`dbq.sh`,
  `migrate-staging.sh`, `staging-ui-test.sh` and the `agent-browser` checks
  `navtime.js`, `remote-rename.js`, `reload-paint.js`, `wrong-identity.js`,
  `thread-status.js`, `sidebar-visible.js`).

Tools: `bun`, `gh` logged in to Compound-inc, `wrangler` (the env token is
enough for deploys and tails; local `vite dev` needs `wrangler login` because
of the AI binding), `agent-browser` for UI checks, and optionally the Grok CLI
(`grok login`) for a third council seat.

Check commands:

```bash
cd apps/start
bunx tsc --noEmit -p .
ZERO_UPSTREAM_DB=postgres://x:y@127.0.0.1:1/none bunx vitest run
bun run lint                       # from the repo root
```

## Other work backed up from the old machine

Branches that existed only on the old machine were pushed under
`backup/2026-12-03/`. None of them are part of PR #64:

| Branch | What it is |
| --- | --- |
| `main-checkout-wip-rag-unified-context` | Uncommitted work from the main checkout (model selector groups, AI catalog provider updates, `docs/chat-ux-roadmap.md`), as one WIP commit on `rag-unified-context` |
| `rag-unified-context-local` | Local `rag-unified-context`, one commit ahead of the pushed one |
| `backup-Legacy-before-reset`, `commet`, `experimental-preserve-after-7133437`, `i18-1` | Old local-only branches |
| `stash-0-ee-admin-reset`, `stash-1-docs`, `stash-2-workos-migration`, `stash-3-threads` | The four git stashes, as stash commits (`git stash apply <branch>` restores one) |
