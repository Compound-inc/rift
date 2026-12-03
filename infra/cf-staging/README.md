# Cloudflare staging (`rift-cf-staging`)

A full deployment of the Cloudflare migration branch, separate from
production. Nothing runs outside Cloudflare and PlanetScale.

- App: https://rift-staging.tucompound.com (also `rift-cf-staging.cloudflare-diagnosis663.workers.dev`)

## What runs where

| Piece | Where |
|---|---|
| SSR, API, `ChatThreadSession` and `MemoryPurgeCoordinator` Durable Objects, cron | Worker `rift-cf-staging` (placed in aws:us-east-1) |
| Postgres 18 | PlanetScale `aws-us-east-1`, created through Cloudflare billing |
| Postgres access from the app | Hyperdrive `rift-db` (`bb89e69d…`), caching off, 6 origin connections |
| Sync (live queries, pokes) | `SyncHub` Durable Object in the same Worker (docs/adr/0013-rift-sync.md) |
| Uploads | R2 bucket `rift-cf-staging-uploads` |
| Markdown conversion and chat models | Workers AI binding (`AI_DEFAULT_PROVIDER_OVERRIDE` routes every model to `@cf/openai/gpt-oss-120b`) |

Staging uses its own auth secret and host-only cookies on a domain unrelated
to `rift.mx`, so sessions never mix with production. The `tucompound.com`
catch-all redirect rule skips `rift-staging.tucompound.com`. Google/GitHub
sign-in and email are not configured; use anonymous chat or email + password,
marking the address verified in the database.

### Database roles

- `pscale_api_…` (created by the integration, used by Hyperdrive): read/write
  on all tables, plus explicit grants and default privileges from
  `rift_staging`.
- `rift_staging` (created by setting role to `postgres`): owns the schema and
  runs migrations. PlanetScale usernames carry the branch:
  `rift_staging.os7kgfz61451`. It still has `REPLICATION` from the zero-cache
  era; nothing needs it now.

## Operate

Secrets live in `~/.config/rift-cf-staging/env` (never committed):
`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `BETTER_AUTH_SECRET`,
`BYOK_ENCRYPTION_KEY_B64`, `PLANETSCALE_STAGING_PASSWORD`,
`STAGING_TEST_EMAIL/PASSWORD`.

```bash
set -a; . ~/.config/rift-cf-staging/env; set +a
PS_URL="postgresql://rift_staging.os7kgfz61451:$PLANETSCALE_STAGING_PASSWORD@aws-us-east-1-2.pg.psdb.cloud:5432/postgres?sslmode=require"

# migrations (a new synced table also needs the rift_sync trigger and scopes)
cd apps/start && ZERO_UPSTREAM_DB="$PS_URL" BETTER_AUTH_URL=https://rift-staging.tucompound.com bun run zero:migrate

# deploy the app Worker
cd apps/start && bun run deploy:staging            # SKIP_SECRETS=1 after the first run

# logs
bunx wrangler tail rift-cf-staging
```
