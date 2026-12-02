#!/usr/bin/env bash
# Donor: services/accounts/packages/variant-cloudflare/scripts/deploy-dry-run.sh (this repository, at d531ba1).
# Deploy dry run: builds the LIVE Worker exactly as a deploy would and writes the bundle to .work/live-bundle, without
# contacting Cloudflare (no login, no API token, no upload). Wrangler's banner is off, and with it its npm version check,
# so the check asks nothing of the network.
set -euo pipefail
cd "$(dirname "$0")/.."
export WRANGLER_SEND_METRICS=false WRANGLER_HIDE_BANNER=true
unset CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID CF_API_TOKEN CF_ACCOUNT_ID
out=.work/live-bundle
rm -rf "$out"
node_modules/.bin/wrangler deploy --dry-run --outdir "$out" --config wrangler.live.toml
test -s "$out/worker.js"
bytes=$(wc -c < "$out/worker.js")
echo "deploy-dry-run: $out/worker.js ${bytes} bytes"
