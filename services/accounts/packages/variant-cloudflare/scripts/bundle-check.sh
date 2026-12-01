#!/usr/bin/env bash
# Bundle check: `wrangler deploy --dry-run` builds the Worker exactly as a deploy would and writes the
# bundle to .work/cf-bundle, without contacting Cloudflare (no login, no API token, no upload).
set -euo pipefail
cd "$(dirname "$0")/.."
export WRANGLER_SEND_METRICS=false
unset CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID CF_API_TOKEN CF_ACCOUNT_ID
out=../../.work/cf-bundle
rm -rf "$out"
wrangler deploy --dry-run --outdir "$out" --config wrangler.toml
test -s "$out/worker.js"
bytes=$(wc -c < "$out/worker.js")
echo "bundle-check: $out/worker.js ${bytes} bytes"
