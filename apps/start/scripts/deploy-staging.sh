#!/usr/bin/env bash
# Builds and deploys the Cloudflare staging Worker (rift-cf-staging).
#
# Credentials come from ~/.config/rift-cf-staging/env (CLOUDFLARE_API_TOKEN,
# CLOUDFLARE_ACCOUNT_ID, BETTER_AUTH_SECRET, BYOK_ENCRYPTION_KEY_B64). The
# VITE_* values are baked into the client bundle at build time, so they are set
# here rather than in wrangler vars.
set -euo pipefail
cd "$(dirname "$0")/.."

ENV_FILE="${RIFT_CF_STAGING_ENV:-$HOME/.config/rift-cf-staging/env}"
set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a

export WRANGLER_CONFIG=./wrangler.staging.jsonc
export VITE_APP_INSTANCE_MODE=cloud
export VITE_BETTER_AUTH_URL=https://rift-staging.tucompound.com
export VITE_ZERO_CACHE_URL=https://rift-staging-zero.tucompound.com
# No vector store on staging yet (Vectorize is phase 2).
export VITE_ENABLE_EMBEDDING=false

bun run build

# Secrets first: the Worker reads them while its module loads, and Cloudflare
# validates that at upload time. `secret bulk` creates the Worker if needed.
if [ "${SKIP_SECRETS:-0}" != "1" ]; then
  printf '{"BETTER_AUTH_SECRET":"%s","BYOK_ENCRYPTION_KEY_B64":"%s"}' \
    "$BETTER_AUTH_SECRET" "$BYOK_ENCRYPTION_KEY_B64" |
    bunx wrangler secret bulk -c wrangler.staging.jsonc >/dev/null
fi

bunx wrangler deploy
