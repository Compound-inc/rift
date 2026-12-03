# Cloudflare staging (`rift-cf-staging`)

A full deployment of the Cloudflare migration branch, separate from production.

- App: https://rift-staging.tucompound.com (also `rift-cf-staging.cloudflare-diagnosis663.workers.dev`)
- Zero: https://rift-staging-zero.tucompound.com

## What runs where

| Piece | Where |
|---|---|
| Worker (SSR, API), `ChatThreadSession` and `MemoryPurgeCoordinator` Durable Objects, cron | Cloudflare, Worker `rift-cf-staging` |
| Uploads | R2 bucket `rift-cf-staging-uploads` |
| Markdown conversion and chat models | Workers AI binding (`AI_DEFAULT_PROVIDER_OVERRIDE` routes every model to `@cf/openai/gpt-oss-120b`) |
| Postgres access | Hyperdrive `rift-cf-staging-db` (caching off) |
| Postgres 18 + zero-cache 1.3 | This compose file, behind Cloudflare Tunnel `rift-cf-staging` (interim) |

The tunnel publishes `rift-staging-db.tucompound.com` (TCP, gated by the Access
app `rift-cf-staging-db` and its service token, which only Hyperdrive holds) and
`rift-staging-zero.tucompound.com`. The `tucompound.com` catch-all redirect
rule skips the three `rift-staging*` hosts.

Staging uses its own auth secret and cookie domain (`tucompound.com`), so
sessions never mix with production on `rift.mx`. Google/GitHub sign-in and
email are not configured; use anonymous chat or email + password. With no
Resend key, mark the address verified in the database.

## Operate

Secrets live in `~/.config/rift-cf-staging/env` (never committed):
`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `TUNNEL_TOKEN`,
`ACCESS_CLIENT_ID/SECRET`, `POSTGRES_PASSWORD`, `ZERO_ADMIN_PASSWORD`,
`BETTER_AUTH_SECRET`, `BYOK_ENCRYPTION_KEY_B64`.

```bash
# data plane (restarts automatically with Docker)
docker compose --env-file ~/.config/rift-cf-staging/env -f infra/cf-staging/docker-compose.yml up -d

# migrations
set -a; . ~/.config/rift-cf-staging/env; set +a
cd apps/start && ZERO_UPSTREAM_DB="postgresql://rift:$POSTGRES_PASSWORD@127.0.0.1:55440/rift" \
  BETTER_AUTH_URL=https://rift-staging.tucompound.com bun run zero:migrate
# new Zero tables must also be added to the zero_data publication

# deploy the Worker
cd apps/start && bun run deploy:staging      # SKIP_SECRETS=1 after the first run

# logs
bunx wrangler tail rift-cf-staging
```

## Moving to PlanetScale

Create the database, run migrations against it, create the `zero_data`
publication, then point Hyperdrive at it (`wrangler hyperdrive update
ba66574b970e4633911c01a9ccde5fde --origin-host=... --origin-user=...
--origin-password=...`) and run zero-cache against it (a Cloudflare Container
or any host). The tunnel and this compose file can then be removed.
