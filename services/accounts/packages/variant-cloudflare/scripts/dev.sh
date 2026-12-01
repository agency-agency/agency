#!/usr/bin/env bash
# Local mock mode: faithful providers, D1 migrations and wrangler on loopback, all under .work/.
set -euo pipefail
cd "$(dirname "$0")/.."
export WRANGLER_SEND_METRICS=false
unset CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID CF_API_TOKEN CF_ACCOUNT_ID
exec node --experimental-strip-types scripts/dev.ts "$@"
