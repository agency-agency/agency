#!/usr/bin/env bash
# Donor: cordis-accounts@bf7414f tools/ci/check.sh. Changed: the demo, journey, e2e, notices and dev-launcher
# steps are gone with the folders they ran; what remains is the version check, hygiene, typecheck, build and test.
# The one gate: `pnpm run ci`.
set -euo pipefail
cd "$(dirname "$0")/../.."
step() { printf '\n== %s\n' "$*"; }

step "node $(node --version), pnpm $(pnpm --version)"
node -e "const [a,b]=process.versions.node.split('.').map(Number); if(a<24||(a===24&&b<9)){console.error('Node >=24.9.0 required');process.exit(1)}"

step hygiene
bash tools/ci/hygiene.sh

step typecheck
pnpm -r --if-present run typecheck

step build
pnpm -r --if-present run build

step test
pnpm -r --if-present run test

step "ci ok"
