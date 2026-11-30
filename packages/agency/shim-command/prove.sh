#!/usr/bin/env bash
# SHIM proof, not a product file. Usage (from the checkout root): ~/.local/bin/runtime-test -- packages/agency/shim-command/prove.sh
set -euo pipefail
root="$(cd "$(dirname "$0")/../../.." && pwd)"
mkdir -p /tmp/agency-1130/scratch-command
scratch="$(mktemp -d /tmp/agency-1130/scratch-command/prove.XXXXXX)"
export HOME="$scratch/home" AGENCY_HOME="$scratch/home/.agency/core" XDG_CONFIG_HOME="$scratch/config" XDG_DATA_HOME="$scratch/data" XDG_STATE_HOME="$scratch/state" XDG_CACHE_HOME="$scratch/cache"
mkdir -p "$HOME" "$XDG_CONFIG_HOME" "$XDG_DATA_HOME" "$XDG_STATE_HOME" "$XDG_CACHE_HOME"
echo "XDG_RUNTIME_DIR=$XDG_RUNTIME_DIR scratch=$scratch"
cd "$root"
run() { TSX_TSCONFIG_PATH=packages/agency/shim-command/tsconfig.json exec node --import tsx packages/agency/shim-command/prove-core.ts; }
wait_for() { for _ in $(seq 1 300); do [ -S "$1" ] && return 0; sleep 0.05; done; echo "no socket at $1" >&2; return 1; }

echo "--- override path"
export AGENCY_CORE_SOCKET="$scratch/run/core.sock"
run & core=$!
wait_for "$AGENCY_CORE_SOCKET"
ls -ld "$scratch/run" "$AGENCY_CORE_SOCKET"
node packages/agency/shim-command/prove-client.mjs "$AGENCY_CORE_SOCKET"
echo "--- a second core on the same socket"
rc=0; (run) >"$scratch/second.log" 2>&1 || rc=$?
grep -E "HarnessError|code:" "$scratch/second.log"; echo "second core exit status: $rc"
kill -TERM $core; wait $core || true
[ -e "$AGENCY_CORE_SOCKET" ] && echo "socket still there: WRONG" || echo "socket gone after SIGTERM"

echo "--- default path of a profile"
unset AGENCY_CORE_SOCKET
export PROVE_PROFILE="prove-$(date +%s%N)"
sock="/tmp/agency-core-$(id -u)/$PROVE_PROFILE.sock"
run & core=$!
wait_for "$sock"
ls -ld "/tmp/agency-core-$(id -u)" "$sock"
node packages/agency/shim-command/prove-client.mjs "$sock"
kill -TERM $core; wait $core || true
[ -e "$sock" ] && echo "socket still there: WRONG" || echo "socket gone after SIGTERM"
echo "scratch left at $scratch"
