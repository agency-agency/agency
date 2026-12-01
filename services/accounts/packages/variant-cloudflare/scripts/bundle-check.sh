#!/usr/bin/env bash
# Bundle check: `wrangler deploy --dry-run` builds the local entry (wrangler.toml, src/dev-worker.ts) as a deploy
# would and writes the bundle to .work/cf-bundle, without contacting Cloudflare (no login, no API token, no upload).
# The live entry's bundle is scripts/deploy-dry-run.sh.
set -euo pipefail
cd "$(dirname "$0")/.."
export WRANGLER_SEND_METRICS=false
unset CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID CF_API_TOKEN CF_ACCOUNT_ID
out=../../.work/cf-bundle
rm -rf "$out"
wrangler deploy --dry-run --outdir "$out" --config wrangler.toml
test -s "$out/dev-worker.js"
bytes=$(wc -c < "$out/dev-worker.js")
echo "bundle-check: $out/dev-worker.js ${bytes} bytes"
