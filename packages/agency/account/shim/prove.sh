#!/usr/bin/env bash
# SHIM proof, not a product file. Usage (from the checkout root): ~/.local/bin/runtime-test -- packages/agency/account/shim/prove.sh
# A throwaway core (prove-core.ts) with the real credentials provider and authorization service, the donor's fakeService (prove-service.ts) and the client entry (packages/agency/cli/src/bin.ts), in a scratch home.
set -uo pipefail
root="$(cd "$(dirname "$0")/../../../.." && pwd)"
mkdir -p /tmp/agency-1130/scratch-account
scratch="$(mktemp -d /tmp/agency-1130/scratch-account/prove.XXXXXX)"
export HOME="$scratch/home" AGENCY_HOME="$scratch/home/.agency/core" XDG_CONFIG_HOME="$scratch/config" XDG_DATA_HOME="$scratch/data" XDG_STATE_HOME="$scratch/state" XDG_CACHE_HOME="$scratch/cache"
mkdir -p "$HOME" "$XDG_CONFIG_HOME" "$XDG_DATA_HOME" "$XDG_STATE_HOME" "$XDG_CACHE_HOME"
export PROVE_SCRATCH="$scratch" AGENCY_CORE_SOCKET="$scratch/run/core.sock"
echo "XDG_RUNTIME_DIR=$XDG_RUNTIME_DIR HOME=$HOME AGENCY_HOME=$AGENCY_HOME"
cd "$root"
export TSX_TSCONFIG_PATH=packages/agency/shim-command/tsconfig.json
agency() { node --import tsx packages/agency/cli/src/bin.ts "$@"; }
show() { echo "\$ agency $*"; agency "$@" > "$scratch/o" 2> "$scratch/e"; local c=$?; sed 's/^/  stdout| /' "$scratch/o"; sed 's/^/  stderr| /' "$scratch/e"; echo "  [exit $c]"; }
waitfor() { for _ in $(seq 1 400); do eval "$1" && return 0; sleep 0.05; done; return 1; }
# The person's half: open what login printed (it carries the code) and approve or deny it at the service.
person() { local how="$1"; waitfor "grep -q user_code= '$scratch/e'"; code="$(grep -o 'user_code=[A-Z0-9]*' "$scratch/e" | head -1 | cut -d= -f2)"; echo "$how $code" > "$scratch/service.cmd"; }
creds="$AGENCY_HOME/.credentials.yaml"

echo "=== no core running"
for v in login logout status; do show $v; done
[ -e "$AGENCY_CORE_SOCKET" ] && echo "SOCKET EXISTS: WRONG" || echo "(no socket was made)"

node --import tsx packages/agency/account/shim/prove-service.ts > "$scratch/service.out" 2>&1 &
svc=$!
waitfor "[ -s '$scratch/service.url' ]" || { echo "service did not start"; cat "$scratch/service.out"; exit 1; }
export PROVE_SERVICE="$(cat "$scratch/service.url")"
echo "fake service at $PROVE_SERVICE (a port chosen free at run time, 127.0.0.1 only)"
node --import tsx packages/agency/account/shim/prove-core.ts > "$scratch/core.out" 2>&1 &
core=$!
waitfor "[ -S '$AGENCY_CORE_SOCKET' ]" || { echo "core did not listen"; cat "$scratch/core.out"; exit 1; }
echo "core listening; outbound requests so far:"; echo "  (none expected) credentials file exists: $([ -e "$creds" ] && echo yes || echo no)"

echo "=== signed out"
show status
show logout

echo "=== login, approved"
echo '$ agency login'
agency login > "$scratch/o" 2> "$scratch/e" &
cli=$!
person approve
wait $cli; c=$?
sed 's/^/  stdout| /' "$scratch/o"; sed 's/^/  stderr| /' "$scratch/e" | cat -A | sed 's/\$$//'; echo "  [exit $c]"
echo "credential file: $creds"; stat -c '  mode %a size %s' "$creds"; stat -c '  home dir mode %a' "$AGENCY_HOME"
echo "  record lines:"; grep -n "cordis-accounts/session\|kind: grant\|alias\|schema" "$creds" | sed 's/sessionToken.*/sessionToken: <present>/' | sed 's/^/    /'
show status
echo "=== login again (already signed in)"
show login

echo "=== logout"
show logout
echo "  record still in file: $(grep -c cordis-accounts/session "$creds")"
show status

echo "=== login, denied"
agency login > "$scratch/o" 2> "$scratch/e" &
cli=$!
person deny
wait $cli; c=$?
echo '$ agency login'; sed 's/^/  stdout| /' "$scratch/o"; sed 's/^/  stderr| /' "$scratch/e"; echo "  [exit $c]"
show status

echo "=== login, the code expires (proof-only clock seam: the clock jumps past the code's 30 minutes)"
agency login > "$scratch/o" 2> "$scratch/e" &
cli=$!
waitfor "grep -q user_code= '$scratch/e'"; touch "$scratch/skew"
wait $cli; c=$?
rm -f "$scratch/skew"
echo '$ agency login'; sed 's/^/  stdout| /' "$scratch/o"; sed 's/^/  stderr| /' "$scratch/e"; echo "  [exit $c]"
show status

echo "=== login, Ctrl-C"
exec node --import tsx packages/agency/cli/src/bin.ts login > "$scratch/o" 2> "$scratch/e" &
cli=$!
waitfor "grep -q user_code= '$scratch/e'"
kill -INT "$cli"; wait "$cli"; c=$?
echo '$ agency login  (SIGINT after the address)'; sed 's/^/  stderr| /' "$scratch/e"; echo "  [exit $c]"
sleep 0.3
show status

echo "=== login, then the service goes away (signed in, service down)"
agency login > "$scratch/o" 2> "$scratch/e" &
cli=$!
person approve
wait $cli; echo "  login exit $?"
echo down > "$scratch/service.cmd"; sleep 2.5
echo "=== service down: status, logout"
show status
show logout
show status
echo "  record still in file: $(grep -c cordis-accounts/session "$creds")"
echo "=== service down: login"
show login

echo "=== the core keeps running"
show commands.ls
kill -TERM $core; wait $core; echo "core exit status: $?"
kill -TERM $svc 2>/dev/null; wait $svc 2>/dev/null
echo "scratch left at $scratch"
