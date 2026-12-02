#!/usr/bin/env bash
# Donor: services/accounts/packages/variant-cloudflare/scripts/dev.sh (this repository, at d531ba1).
# The Worker on loopback with a local KV under .work/, nothing deployed and no network asked: see scripts/dev.ts.
set -euo pipefail
cd "$(dirname "$0")/.."
export WRANGLER_SEND_METRICS=false
unset CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID CF_API_TOKEN CF_ACCOUNT_ID
exec node --experimental-strip-types scripts/dev.ts "$@"
