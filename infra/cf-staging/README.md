# Cloudflare staging (`rift-cf-staging`)

A full deployment of the Cloudflare migration branch, separate from
production. Nothing runs outside Cloudflare and PlanetScale.

- App: https://rift-staging.tucompound.com (also `rift-cf-staging.cloudflare-diagnosis663.workers.dev`)
- Zero: https://rift-staging-zero.tucompound.com

## What runs where

| Piece | Where |
|---|---|
| SSR, API, `ChatThreadSession` and `MemoryPurgeCoordinator` Durable Objects, cron | Worker `rift-cf-staging` (placed in aws:us-east-1) |
| Postgres 18 | PlanetScale `aws-us-east-1`, created through Cloudflare billing |
| Postgres access from the app | Hyperdrive `rift-db` (`bb89e69d…`), caching off, 6 origin connections |
| zero-cache 1.3 | Cloudflare Container behind Worker `rift-cf-staging-zero` (`zero-cache-worker/`) |
| Uploads | R2 bucket `rift-cf-staging-uploads` |
| Markdown conversion and chat models | Workers AI binding (`AI_DEFAULT_PROVIDER_OVERRIDE` routes every model to `@cf/openai/gpt-oss-120b`) |

Staging uses its own auth secret and cookie domain (`tucompound.com`), so
sessions never mix with production on `rift.mx`. The `tucompound.com`
catch-all redirect rule skips the two `rift-staging*` hosts. Google/GitHub
sign-in and email are not configured; use anonymous chat or email + password,
marking the address verified in the database.

### Database roles

- `pscale_api_…` (created by the integration, used by Hyperdrive): read/write
  on all tables via `pg_read_all_data`/`pg_write_all_data` plus explicit
  grants and default privileges from `rift_staging`.
- `rift_staging` (`LOGIN REPLICATION`, created by setting role to `postgres`):
  owns the schema, runs migrations, and is zero-cache's upstream user.
  PlanetScale usernames carry the branch: `rift_staging.os7kgfz61451`.

### Connection budget

The smallest PlanetScale node has `max_connections = 25` (3 reserved, ~4 used
by PlanetScale). zero-cache's defaults alone open ~56, so the container caps
its pools (about 11 in practice) and Hyperdrive's origin limit is 6. Size
production pools the same way, or use a larger node.

## Operate

Secrets live in `~/.config/rift-cf-staging/env` (never committed):
`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `BETTER_AUTH_SECRET`,
`BYOK_ENCRYPTION_KEY_B64`, `ZERO_ADMIN_PASSWORD`,
`PLANETSCALE_STAGING_PASSWORD`, `STAGING_TEST_EMAIL/PASSWORD`.

```bash
set -a; . ~/.config/rift-cf-staging/env; set +a
PS_URL="postgresql://rift_staging.os7kgfz61451:$PLANETSCALE_STAGING_PASSWORD@aws-us-east-1-2.pg.psdb.cloud:5432/postgres?sslmode=require"

# migrations (new Zero tables must also be added to the zero_data publication)
cd apps/start && ZERO_UPSTREAM_DB="$PS_URL" BETTER_AUTH_URL=https://rift-staging.tucompound.com bun run zero:migrate

# deploy the app Worker
cd apps/start && bun run deploy:staging            # SKIP_SECRETS=1 after the first run

# deploy zero-cache, then restart it so new settings apply
cd infra/cf-staging/zero-cache-worker && bunx wrangler deploy
curl -X POST https://rift-staging-zero.tucompound.com/__rift/restart -H "authorization: Bearer $ZERO_ADMIN_PASSWORD"

# logs
bunx wrangler tail rift-cf-staging
```

A zero-cache restart re-syncs its replica from Postgres (seconds at staging
size). Restart requests are served by the Durable Object's current code, so
wait a minute after a deploy before restarting.
