#!/usr/bin/env bash
# SHIM proof, not a product file. Usage (from the checkout root): ~/.local/bin/runtime-test -- packages/agency/shim-command/prove-client.sh
# A throwaway core (prove-core-tree.ts) and the client binary entry (packages/agency/cli/src/bin.ts) in a scratch home.
set -uo pipefail
root="$(cd "$(dirname "$0")/../../.." && pwd)"
mkdir -p /tmp/agency-1130/scratch-client
scratch="$(mktemp -d /tmp/agency-1130/scratch-client/prove.XXXXXX)"
export HOME="$scratch/home" AGENCY_HOME="$scratch/home/.agency/core" XDG_CONFIG_HOME="$scratch/config" XDG_DATA_HOME="$scratch/data" XDG_STATE_HOME="$scratch/state" XDG_CACHE_HOME="$scratch/cache"
mkdir -p "$HOME" "$XDG_CONFIG_HOME" "$XDG_DATA_HOME" "$XDG_STATE_HOME" "$XDG_CACHE_HOME"
export PROVE_SCRATCH="$scratch" AGENCY_CORE_SOCKET="$scratch/run/core.sock"
echo "XDG_RUNTIME_DIR=$XDG_RUNTIME_DIR scratch=$scratch"
cd "$root"
export TSX_TSCONFIG_PATH=packages/agency/shim-command/tsconfig.json
client() { node --import tsx packages/agency/cli/src/bin.ts "$@"; }
show() { echo "\$ agency $*"; client "$@"; echo "[exit $?]"; }

echo "=== no core running"
echo "\$ agency tree"; client tree; echo "[exit $?]"
[ -e "$AGENCY_CORE_SOCKET" ] && echo "SOCKET EXISTS: WRONG" || echo "(no socket was made)"

node --import tsx packages/agency/shim-command/prove-core-tree.ts > "$scratch/core.out" 2>&1 &
core=$!
for _ in $(seq 1 300); do [ -S "$AGENCY_CORE_SOCKET" ] && break; sleep 0.05; done
[ -S "$AGENCY_CORE_SOCKET" ] || { echo "core did not listen"; cat "$scratch/core.out"; exit 1; }

echo "=== tree"
show tree
echo "=== an unknown verb"
show nonesuch
echo "=== plugin verbs"
show set_plugin row-1 --no-enabled
show set_plugin protected --no-enabled
show set_plugin row-1
echo "=== a streamed call ends on its final state"
echo "\$ agency prove.login   (stdout | stderr shown with prefixes)"
client prove.login > "$scratch/login.out" 2> "$scratch/login.err"; code=$?
sed 's/^/stderr: /' "$scratch/login.err"; sed 's/^/stdout: /' "$scratch/login.out"; echo "[exit $code]"
echo "=== Ctrl-C on a streamed call"
exec node --import tsx packages/agency/cli/src/bin.ts prove.wait > "$scratch/wait.out" 2> "$scratch/wait.err" &
cli=$!
for _ in $(seq 1 200); do grep -q "wait started" "$scratch/core.log" 2>/dev/null && break; sleep 0.05; done
for _ in $(seq 1 100); do [ -s "$scratch/wait.err" ] && break; sleep 0.05; done
kill -INT "$cli"
wait "$cli"; code=$?
echo "client stderr before the interrupt: $(cat "$scratch/wait.err")"
echo "client exit after SIGINT: $code"
for _ in $(seq 1 100); do grep -q "wait aborted" "$scratch/core.log" && break; sleep 0.05; done
echo "core log:"; sed 's/^/  /' "$scratch/core.log"
echo "=== the core keeps running"
show commands.ls
kill -TERM $core; wait $core
echo "core exit status: $?"
echo "scratch left at $scratch"
