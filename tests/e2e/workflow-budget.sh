#!/usr/bin/env bash
# tests/e2e/workflow-budget.sh: a workflow budget reached on a private floor (N4). Two runs of a 2-node workflow, each node a
# fake worker that writes a Claude Code transcript of its turn (packages/testkit/src/fake-worker.mjs, FAKE_WORKER_TRANSCRIPT=
# claude: 145 + 91 + 98 output tokens before its report, 70 after it, as a real haiku floor worker did). No subscription.
#
#   tests/e2e/workflow-budget.sh [--transcript FILE] [--keep] [--haiku [--cwd DIR]]
#
#   --haiku            node workers are a real Claude Code (haiku) of the account E2E_CLAUDE_CONFIG_DIR names (default
#                      ~/.claude-work), in DIR (default /tmp/ff-overnight/real-claude-cwd-2, a directory the account trusts),
#                      under --budget 100: node one spends one short haiku turn, node two is refused and never launches, so
#                      a run costs one turn. Step 4 does not run. No spec runs this mode.
#   --transcript FILE  also write the transcript (every command, the answers that prove each step) to FILE, and the
#                      floor's own log beside it as <FILE without .txt>-floor.log. E2E_TRANSCRIPT=FILE does the same.
#   --keep             leave the test root (/var/tmp/ff-e2e-budget-*) in place.
#
# Outside ~/.local/bin/runtime-test it records the live user units (hc-*, dshd*, herdr*) and the entries of the real
# /run/user/<uid>/{herdr-core,agency-floor}, runs itself inside the wrapper (through scripts/with-node), and afterwards
# checks that both are unchanged and that no process of the test tree is left on the host (as tests/e2e/proof.sh does).
# Inside the wrapper it runs the steps:
#   1. asserts the private runtime and starts a private herdr-core (the fleet 0.1.22) from a cleared environment;
#   2. writes a host whose recipe fake-usage runs the fake worker as harness `claude` with bundle-chat's {sessionId} and a
#      private CLAUDE_CONFIG_DIR, adds bundle-chat to the profile, and starts bin/agency-service on web port 0;
#   3. `agency workflow start budget.workflow.js --budget 300`: node one's worker spends 404 output tokens, so the
#      interpreter refuses node two at its admission; the run completes with `refused: budget`, one node Ticket, and the
#      trace's result line for node one carries `tokens: 404` (the whole turn, read once the worker ended, not the 236
#      the transcript settles at the report's instant);
#      (with --haiku: under --budget 100, the tokens charged equal the sum over the real transcript's responses);
#   4. the same workflow with `--budget 1000`: both nodes run, 808 tokens spent (not with --haiku);
#   5. SIGTERM ends the floor with 0; the core stops; no process of the test tree is left.
# It exits 0 only when every step held.
set -euo pipefail

self=$(readlink -f "$0")
repo=$(cd "$(dirname "$self")/../.." && pwd)
uid=$(id -u)
MARK=FF_E2E_ROOT

transcript=${E2E_TRANSCRIPT:-}
keep=0
inner=0
root=''
haiku=0
given_cwd=${E2E_CLAUDE_CWD:-/tmp/ff-overnight/real-claude-cwd-2}
while [ "$#" -gt 0 ]; do
  case "$1" in
    --transcript) transcript="$2"; shift 2 ;;
    --keep) keep=1; shift ;;
    --haiku) haiku=1; shift ;;
    --cwd) given_cwd="$2"; shift 2 ;;
    --inner) inner=1; root="$2"; shift 2 ;;
    -h|--help) sed -n '2,31p' "$self"; exit 0 ;;
    *) echo "workflow-budget: unknown argument $1 (try --help)" >&2; exit 2 ;;
  esac
done
if [ -n "$transcript" ]; then
  mkdir -p "$(dirname "$transcript")"
  transcript=$(readlink -f "$transcript")
fi

note() {
  printf '%s\n' "$*" >&2
  if [ -n "$transcript" ]; then printf '%s\n' "$*" >>"$transcript"; fi
}
oneline() { printf '%s' "$1" | tr '\n' ' ' | cut -c1-200; }
fail() { note "FAIL: $*"; exit 1; }
inside() { [ "$(cat /proc/1/comm 2>/dev/null)" = bwrap ]; }

# The host pids of this user whose environment carries the test tree's marker.
marked() {
  local d pid
  for d in /proc/[0-9]*; do
    [ -O "$d" ] || continue
    pid=${d#/proc/}
    [ "$pid" = "$$" ] && continue
    if { tr '\0' '\n' <"$d/environ"; } 2>/dev/null | grep -qxF "$MARK=$1"; then echo "$pid"; fi
  done
}

# ---------------------------------------------------------------- outer: around runtime-test
if [ "$inner" = 0 ] && ! inside; then
  wrapper="$HOME/.local/bin/runtime-test"
  [ -x "$wrapper" ] || { echo "workflow-budget: $wrapper is missing; this never runs against the live runtime" >&2; exit 1; }
  units() { systemctl --user list-units 'hc-*' 'dshd*' 'herdr*' --all --no-legend --plain --no-pager 2>&1; }  # a failure is the caller's: an unreadable list is not an empty one
  entries() { find "/run/user/$uid/herdr-core" "/run/user/$uid/agency-floor" -maxdepth 1 -printf '%p %y %i %T@\n' 2>/dev/null | sort || true; }
  # The live floor (factory-floor.service) owns the real agency-floor/ entries: its manager may restart it while this
  # runs, which makes a new socket there. Its InvocationID and MainPID say whether that happened (as in proof.sh).
  live_floor() { systemctl --user show factory-floor.service -p InvocationID -p MainPID 2>/dev/null | sort | paste -sd' ' || true; }
  live_listens() { [ "${1:-0}" != 0 ] && ss -xlpn 2>/dev/null | grep -F " /run/user/$uid/agency-floor/floor.sock " | grep -qF "pid=$1,"; }
  root=$(mktemp -d /var/tmp/ff-e2e-budget-XXXXXX)
  chmod 0700 "$root"
  if [ -n "$transcript" ]; then : >"$transcript"; fi
  note "workflow-budget: $(date -Is) on $(hostname), checkout $repo at $(git -C "$repo" rev-parse --short HEAD 2>/dev/null || echo '?')"
  note "workflow-budget: root $root; the steps run inside $wrapper"
  units_before=$(units) || { rmdir -- "$root"; fail "cannot read the live user units, so 'unchanged' cannot be checked: $(oneline "$units_before")"; }
  entries_before=$(entries)
  live_before=$(live_floor)
  args=(--inner "$root")
  if [ -n "$transcript" ]; then args+=(--transcript "$transcript"); fi
  if [ "$keep" = 1 ]; then args+=(--keep); fi
  if [ "$haiku" = 1 ]; then args+=(--haiku --cwd "$given_cwd"); fi
  set +e
  "$repo/scripts/with-node" "$wrapper" -- "$self" "${args[@]}"
  code=$?
  set -e
  note ""
  note "== outer: after runtime-test (the steps exited $code)"
  left=$(marked "$root" | tr '\n' ' ')
  units_read=1; units_after=$(units) || units_read=0
  entries_after=$(entries)
  live_after=$(live_floor)
  live_pid=$(sed -n 's/.*MainPID=\([0-9]*\).*/\1/p' <<<"$live_after")
  bad=0
  if [ -n "$left" ]; then note "LEAK: processes of the test tree still run on the host: $left"; bad=1; else note "ok: no process on the host carries $MARK=$root"; fi
  if [ "$units_read" = 0 ]; then note "FAIL: cannot read the live user units, so 'unchanged' cannot be checked after the run: $(oneline "$units_after")"; bad=1
  elif [ "$units_after" = "$units_before" ]; then note "ok: the live user units are identical before and after"; else
    note "CHANGED: the live user units differ:"; note "$(diff <(printf '%s\n' "$units_before") <(printf '%s\n' "$units_after") || true)"; bad=1; fi
  if [ "$entries_after" = "$entries_before" ]; then note "ok: the real /run/user/$uid/{herdr-core,agency-floor} entries are identical before and after"
  elif [ "$(grep -v "^/run/user/$uid/agency-floor" <<<"$entries_after")" = "$(grep -v "^/run/user/$uid/agency-floor" <<<"$entries_before")" ] \
    && [ "$live_after" != "$live_before" ] && live_listens "$live_pid"; then
    note "ok: the real /run/user/$uid/herdr-core entries are identical; agency-floor/ changed because its manager restarted the live floor"
    note "  during the run ($live_before -> $live_after), whose MainPID $live_pid listens on the new socket"
  else
    note "CHANGED: the real /run/user/$uid entries differ:"; note "$(diff <(printf '%s\n' "$entries_before") <(printf '%s\n' "$entries_after") || true)"; bad=1; fi
  if [ "$keep" = 0 ]; then rm -rf -- "$root"; else note "workflow-budget: kept $root"; fi
  if [ "$code" = 0 ] && [ "$bad" = 0 ]; then note "WORKFLOW BUDGET OK"; exit 0; fi
  note "WORKFLOW BUDGET FAILED (steps $code, outer checks $bad)"
  [ "$code" = 0 ] && exit 1
  exit "$code"
fi

# ---------------------------------------------------------------- inner: the steps, inside runtime-test
inside || fail "not inside ~/.local/bin/runtime-test (pid 1 is $(cat /proc/1/comm 2>/dev/null)); run tests/e2e/workflow-budget.sh"
own_root=0
if [ -z "$root" ]; then
  own_root=1
  root=$(mktemp -d /var/tmp/ff-e2e-budget-XXXXXX)
  chmod 0700 "$root"
fi
for tool in jq node; do command -v "$tool" >/dev/null || fail "$tool is not on PATH"; done
hcbin=$(readlink -f "${FLOOR_TEST_HC_BIN:-/etc/profiles/per-user/$(id -un)/bin/herdr-core}")
case "$hcbin" in "$HOME"/bin/*|"$HOME"/.local/share/herdr-core/*) fail "refusing the hand-installed hc at $hcbin" ;; esac
node=$(readlink -f "$(command -v node)")
fake_worker="$repo/packages/testkit/src/fake-worker.mjs"

hcdir="$root/hc"
floor="$root/floor"
account="$root/fake-claude-config"
cwd="$root/cwd"
mkdir -p "$hcdir"/{home,state,config/herdr-core,run} "$floor"/{state,config,work/profiles/floor,home} "$account" "$cwd"
# The default profile has no web bundle: this run reads the panel, so its profile lists the web bundle itself.
printf '%s\n' '{"private":true,"type":"module","agency":{"profile":{"bundles":["@agency/bundle-core","@factory-floor/bundle-base","@factory-floor/bundle-web"]}}}' >"$floor/work/profiles/floor/package.json"
budget_one=300
argv_json="[\"$node\", \"$fake_worker\", \"{brief}\", \"--session-id\", \"{sessionId}\"]"
env_json="{ \"AGENCY_BIN\": \"$repo/bin/agency\", \"AGENCY_NODE\": \"$node\", \"CLAUDE_CONFIG_DIR\": \"$account\", \"FAKE_WORKER_TRANSCRIPT\": \"claude\", \"FAKE_WORKER_STEP_MS\": \"300\", \"FAKE_WORKER_TAIL_MS\": \"1500\" }"
if [ "$haiku" = 1 ]; then
  # A profile link, not its store path: the floor keeps no /nix/store entry for a worker (executor/brief.ts `inherited`).
  claude=${E2E_CLAUDE_BIN:-$(command -v claude || true)}
  account=${E2E_CLAUDE_CONFIG_DIR:-$HOME/.claude-work}
  [ -n "$claude" ] && [ -x "$claude" ] || fail "no claude program (E2E_CLAUDE_BIN or claude on PATH)"
  [ -f "$account/.credentials.json" ] || fail "the account dir $account holds no .credentials.json (checked by name only)"
  cwd=$(readlink -f "$given_cwd")
  trusted=$(jq -r --arg c "$cwd" '.projects[$c].hasTrustDialogAccepted // false' "$account/.claude.json" 2>/dev/null || echo '?')
  [ "$trusted" = true ] || fail "--cwd $cwd is not trusted in $account/.claude.json (hasTrustDialogAccepted: $trusted)"
  budget_one=100
  argv_json="[\"$claude\", \"{brief}\", \"--model\", \"haiku\", \"--permission-mode\", \"default\", \"--mcp-config\", \"{mcpConfig}\", \"--strict-mcp-config\", \"--allowedTools\", \"mcp__orchestrator__orchestrator_report\", \"--session-id\", \"{sessionId}\"]"
  env_json="{ \"CLAUDE_CONFIG_DIR\": \"$account\" }"
  note "workflow-budget: --haiku: the workers are $claude (haiku) with CLAUDE_CONFIG_DIR=$account in $cwd; budget $budget_one"
fi
chmod 0700 "$hcdir/run" "$floor/state" "$floor/home"
floor_log="$root/floor.log"
floor_pid=''
floor_socket="$root/floor.sock"

core_env=(PATH="$(dirname "$hcbin"):/run/current-system/sw/bin" HOME="$hcdir/home" LANG=C.UTF-8
  XDG_STATE_HOME="$hcdir/state" XDG_CONFIG_HOME="$hcdir/config" XDG_RUNTIME_DIR="$hcdir/run"
  HC_SESSION=e2e HC_SOCKET="$hcdir/run/hc.sock" HC_SETTLE_MS=0 "$MARK=$root")
hc() { env -i "${core_env[@]}" "$hcbin" --json "$@"; }
person_env=(PATH="$PATH" HOME="$floor/home" LANG=C.UTF-8 XDG_RUNTIME_DIR="$XDG_RUNTIME_DIR" AGENCY_FLOOR_SOCKET="$floor_socket")
agq() { env -i "${person_env[@]}" "$repo/bin/agency" "$@" 2>>"$root/agency.err"; }
ag() {
  local out code=0 compact
  out=$(env -i "${person_env[@]}" "$repo/bin/agency" "$@" 2>"$root/ag.err") || code=$?
  note "\$ agency $*"
  if [ -n "$out" ] && compact=$(jq -c . <<<"$out" 2>/dev/null); then
    if [ "${#compact}" -gt 900 ]; then compact="${compact:0:900}… (${#compact} chars)"; fi
    note "  $compact"
  elif [ -n "$out" ]; then note "$(printf '%s\n' "$out" | head -40 | sed 's/^/  /')"; fi
  if [ -s "$root/ag.err" ]; then note "$(head -10 "$root/ag.err" | sed 's/^/  stderr: /')"; fi
  if [ "$code" != 0 ]; then note "  (exit $code)"; fi
  printf '%s' "$out"
  return "$code"
}
until_true() {
  local desc=$1 seconds=$2 deadline
  shift 2
  deadline=$((SECONDS + seconds))
  until "$@"; do
    if [ "$SECONDS" -ge "$deadline" ]; then fail "no $desc within ${seconds}s"; fi
    if [ -n "$floor_pid" ] && ! kill -0 "$floor_pid" 2>/dev/null; then fail "the floor exited while waiting for $desc"; fi
    sleep 0.2
  done
}

finish() {
  local code=$?
  set +e
  if [ -n "$floor_pid" ] && kill -0 "$floor_pid" 2>/dev/null; then kill -KILL "$floor_pid"; wait "$floor_pid" 2>/dev/null; fi
  if [ -S "$hcdir/run/hc.sock" ]; then hc server stop >/dev/null 2>&1; fi
  if [ -n "$transcript" ] && [ -f "$floor_log" ]; then cp "$floor_log" "${transcript%.txt}-floor.log"; fi
  if [ "$code" != 0 ] && [ -f "$floor_log" ]; then
    note "-- the floor's last lines:"
    note "$(tail -40 "$floor_log" | sed 's/^/  /')"
  fi
  if [ "$own_root" = 1 ] && [ "$keep" = 0 ]; then rm -rf -- "$root"; fi
  exit "$code"
}
trap finish EXIT

# ---------------------------------------------------------------- 1. private runtime and core
note ""
note "== step 1: the private runtime and a private core"
[ "${XDG_RUNTIME_DIR:-}" = "/run/user/$uid" ] || fail "XDG_RUNTIME_DIR is ${XDG_RUNTIME_DIR:-unset}, not the private /run/user/$uid"
[ ! -e "/run/user/$uid/bus" ] || fail "/run/user/$uid/bus exists: this is the live runtime dir"
[ ! -e "/run/user/$uid/systemd/private" ] || fail "/run/user/$uid/systemd/private exists: a user manager is reachable"
[ ! -e "/run/user/$uid/herdr-core" ] || fail "/run/user/$uid/herdr-core exists inside the sandbox"
note "ok: pid 1 is bwrap; /run/user/$uid is the sandbox's own (no bus, no systemd/private, no herdr-core)"
version=$("$hcbin" --version)
[ "$version" = "hc 0.1.22" ] || fail "the fleet hc is '$version', not hc 0.1.22"
cat >"$hcdir/config/herdr-core/config.toml" <<'TOML'
shell = ["sh"]
notes = true
headless = "120x40"
history_mb = 8
wait_timeout = 60
TOML
started=$(hc server start) || fail "hc server start failed"
note "\$ hc server start   (HC_SOCKET=$hcdir/run/hc.sock, cleared environment)"
[ "$(jq -r .version <<<"$started")" = 0.1.22 ] || fail "the private core is not 0.1.22"
core_id=$(jq -r .core.id <<<"$started")
note "ok: private core $core_id, hc 0.1.22, binary $hcbin"

# ---------------------------------------------------------------- 2. host and floor
note ""
note "== step 2: a host with the fake-usage recipe (harness claude), bundle-chat in the profile, and bin/agency-service"
# The fake worker answers like a real Claude floor worker: bundle-chat's floor/worker-launch listener fills {sessionId} and
# sets the binding's transcript path under CLAUDE_CONFIG_DIR, where the worker writes its turn.
cat >"$floor/config/floor.jsonc" <<JSON
// floor.jsonc of the workflow-budget e2e run: a fake worker that writes a usage-bearing Claude transcript.
{
  "owner": { "id": "tom", "name": "Tom" },
  "defaultRecipe": "fake-usage",
  "cwd": "$cwd",
  "passEnv": ["HOME", "PATH"],
  "executor": { "watchSeconds": 2, "resumeDelaySeconds": 0, "stopGraceSeconds": 8 },
  "recipes": {
    "fake-usage": {
      "harness": "claude",
      "cwd": "$cwd",
      "argv": $argv_json,
      "env": $env_json,
      "reportsStatus": true,
      "use_when": "the workflow-budget end-to-end run",
      "caveat": "does no work: it writes a Claude-shaped transcript of 404 output tokens and reports ready"
    }
  }
}
JSON
note "host: $floor/config/floor.jsonc"
note "$(sed -n '/"argv"/,/"env"/p' "$floor/config/floor.jsonc" | sed 's/^/  /')"
added=$(env -i "${person_env[@]}" AGENCY_FLOOR_HOME="$floor/work" "$repo/bin/agency" plugin --profile floor add @factory-floor/bundle-chat 2>&1) \
  || fail "agency plugin add @factory-floor/bundle-chat failed: $added"
note "\$ AGENCY_FLOOR_HOME=$floor/work agency plugin --profile floor add @factory-floor/bundle-chat"
env -i PATH="$PATH" HOME="$floor/home" LANG=C.UTF-8 XDG_RUNTIME_DIR="$XDG_RUNTIME_DIR" "$MARK=$root" \
  FACTORY_FLOOR_STATE_DIR="$floor/state" FACTORY_FLOOR_CONFIG_DIR="$floor/config" FACTORY_FLOOR_WORK_DIR="$floor/work" \
  FACTORY_FLOOR_HOST=127.0.0.1 FACTORY_FLOOR_PORT=0 HC_SOCKET="$hcdir/run/hc.sock" AGENCY_FLOOR_SOCKET="$floor_socket" \
  "$repo/bin/agency-service" >"$floor_log" 2>&1 &
floor_pid=$!
note "\$ bin/agency-service &   (FACTORY_FLOOR_* under $floor, FACTORY_FLOOR_PORT=0, HC_SOCKET of the private core): pid $floor_pid"
status_ready() { agq status --json >"$root/status.json" && jq -e '.hc.connected == true' "$root/status.json" >/dev/null; }
until_true "agency status with hc connected" 60 status_ready
if grep -q 'start_failed' "$floor_log"; then fail "a row failed to start: $(grep -m1 start_failed "$floor_log")"; fi
[ "$(jq -r .hc.core "$root/status.json")" = "$core_id" ] || fail "the floor follows another core than $core_id"
web_port=$(jq -r '.web.port // empty' "$root/status.json")
[ "$web_port" != 3082 ] || fail "the floor's web port is 3082 (the live floor's)"
# bundle-chat's rows are headless (its page row is off): the chat plugin is up once its `agency chat ls` row answers
chat_up() { agq chat ls >/dev/null; }
until_true "the chat plugin's start (agency chat ls)" 30 chat_up
note "ok: floor on core $core_id, web port $web_port, the chat plugin is up (it answers floor/worker-usage)"

script="$root/budget.workflow.js"
cat >"$script" <<'JS'
export const meta = { name: 'e2e-budget', description: 'two nodes in a row under a token budget (N4)' }
const one = await agent('Reply with the single word ONE and nothing else, using no tool but orchestrator_report: call it once with state ready and summary ONE. FAKE:summary=one-done', { label: 'one' })
let two = null, refused = 'none'
try { two = await agent('Reply with the single word TWO and nothing else, using no tool but orchestrator_report: call it once with state ready and summary TWO. FAKE:summary=two-done', { label: 'two' }) } catch (e) { refused = /budget/i.test(String(e && e.message)) ? 'budget' : String(e && e.message) }
log('e2e-budget: spent ' + budget.spent() + ' of ' + budget.total + ', refused ' + refused)
return { one, two, refused, spent: budget.spent(), total: budget.total }
JS

# run_with BUDGET: starts the workflow with --budget BUDGET, waits for its end, leaves its status in $root/run.json and its
# trace in $root/trace.json, and sets $run.
run_with() {
  local started
  started=$(ag workflow start "$script" --recipe fake-usage --cwd "$cwd" --budget "$1" --json) || fail "workflow start --budget $1 failed"
  run=$(jq -r .run_id <<<"$started")
  [ -n "$run" ] && [ "$run" != null ] || fail "workflow start gave no run id"
  run_settled() {
    agq workflow status "$run" --json >"$root/run.json" || return 1
    jq -e '(.runs // .) | (if type == "array" then .[0] else . end) | .state != null and .state != "running"' "$root/run.json" >/dev/null
  }
  until_true "the end of run $run" 120 run_settled
  ag workflow status "$run" --json >/dev/null
  agq workflow trace "$run" --json >"$root/trace.json" || fail "workflow trace $run failed"
  note "\$ agency workflow trace $run --json   -> $(jq -c '[.lines[] | {type, label, tokens, budgetExhausted, error}]' "$root/trace.json" | cut -c1-1200)"
}
runjson() { jq -c '(.runs // .) | if type == "array" then .[0] else . end' "$root/run.json"; }
# The run's result as the Store keeps it (no verb prints it): read-only, while the floor runs.
result_of() {
  node -e "const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync(process.argv[1], { readOnly: true });
    const row = db.prepare('select value from kv where key = ?').get('workflow-run:' + process.argv[2]); console.log(JSON.stringify(JSON.parse(row.value).result))" \
    "$floor/state/orchestrator.sqlite" "$1" 2>/dev/null
}

# ---------------------------------------------------------------- 3. the budget is reached
note ""
note "== step 3: --budget $budget_one: node one's worker spends more than that, node two is refused"
: >"$root/before-run"
run_with "$budget_one"
[ "$(runjson | jq -r .state)" = completed ] || fail "run $run ended $(runjson | jq -c '{state, error}')"
[ "$(runjson | jq -r .budget)" = "$budget_one" ] || fail "run $run's status shows budget $(runjson | jq -r .budget)"
nodes=$(runjson | jq -c '[.nodes[] | {label, state, ticket_id}]')
note "nodes: $nodes"
[ "$(jq '[.[] | select(.ticket_id != null)] | length' <<<"$nodes")" = 1 ] || fail "run $run made $(jq length <<<"$nodes") node Tickets, not 1"
one_tokens=$(jq -r '[.lines[] | select(.type == "result")][0].tokens // empty' "$root/trace.json")
# What the worker's transcript says its responses spent, each response once (by message id, its last record).
ticket_one=$(jq -r '.[0].ticket_id' <<<"$nodes")
written=$(agq ps --all --json | jq -r --arg t "$ticket_one" '[.. | objects | select(.ticket? == $t and (.transcriptPath? // "") != "") | .transcriptPath][0] // empty')
[ -n "$written" ] && [ -f "$written" ] || fail "agency ps --all names no transcript for node one's worker (ticket $ticket_one)"
[ "$written" -nt "$root/before-run" ] || fail "node one's transcript $written was not written during the run"
counted=$(jq -s '[.[] | select(.type == "assistant") | {id: .message.id, o: (.message.usage.output_tokens // 0)}] | group_by(.id) | map(last.o) | add // 0' "$written")
note "node one's worker transcript: $written; its responses' output tokens sum to $counted"
[ "$one_tokens" = "$counted" ] || fail "node one's result line carries tokens '${one_tokens:-none}', not the transcript's whole turn ($counted)"
[ "$one_tokens" -ge "$budget_one" ] || fail "node one spent $one_tokens tokens, under the budget $budget_one"
result=$(result_of "$run") || fail "the Store has no result for run $run"
note "run $run's result (Store): $result"
# A refusal at the call's invocation takes no index and writes no journal line: the script sees it as a throw.
jq -e --argjson spent "$one_tokens" --argjson total "$budget_one" '.refused == "budget" and .two == null and .spent == $spent and .total == $total' <<<"$result" >/dev/null \
  || fail "run $run's result is not {two: null, refused: budget, spent: $one_tokens, total: $budget_one}"
if [ "$haiku" = 0 ]; then
  [ "$one_tokens" = 404 ] || fail "the fake worker's turn is 404 output tokens, not $one_tokens"
  [ "$(jq -r .one <<<"$result")" = one-done ] || fail "node one answered $(jq -c .one <<<"$result"), not one-done"
fi
usage=$(runjson | jq -c .usage)
[ "$(jq -r '.measured_nodes, .total.outputTokens' <<<"$usage" | paste -sd' ')" = "1 $one_tokens" ] || fail "the run's status usage is $usage, not 1 node of $one_tokens output tokens"
note "ok: run $run completed under budget $budget_one; node one charged $one_tokens output tokens (its whole turn, read once its worker ended), status usage $usage; node two refused (refused: budget)"

# ---------------------------------------------------------------- 4. a budget that holds both nodes
if [ "$haiku" = 0 ]; then
note ""
note "== step 4: --budget 1000: both nodes run, 808 output tokens spent"
run_with 1000
[ "$(runjson | jq -r .state)" = completed ] || fail "run $run ended $(runjson | jq -c '{state, error}')"
tokens=$(jq -c '[.lines[] | select(.type == "result") | .tokens]' "$root/trace.json")
[ "$tokens" = '[404,404]' ] || fail "the result lines carry tokens $tokens, not [404,404]"
[ "$(jq '[.lines[] | select(.budgetExhausted == true)] | length' "$root/trace.json")" = 0 ] || fail "run $run refused a node under budget 1000"
result=$(result_of "$run") || fail "the Store has no result for run $run"
note "run $run's result (Store): $result"
jq -e '.refused == "none" and .two == "two-done" and .spent == 808' <<<"$result" >/dev/null || fail "run $run's result is not {two: two-done, refused: none, spent: 808}"
note "ok: run $run completed under budget 1000; both nodes ran, tokens $tokens"
transcripts=$(find "$account/projects" -name '*.jsonl' | wc -l)
note "worker transcripts under the private CLAUDE_CONFIG_DIR: $transcripts (one per node worker)"
[ "$transcripts" = 3 ] || fail "$transcripts worker transcripts, not 3"
fi

# ---------------------------------------------------------------- 5. stop
note ""
note "== step 5: SIGTERM ends the floor; the core stops; nothing of the test tree is left"
kill -TERM "$floor_pid"
set +e
wait "$floor_pid"
floor_exit=$?
set -e
pid=$floor_pid
floor_pid=''
[ "$floor_exit" = 0 ] || fail "the floor exited $floor_exit on SIGTERM"
note "ok: the floor (pid $pid) exited 0 on SIGTERM"
for a in $(hc ls --all | jq -r '.terminals[].address'); do
  if [ "$(hc get "$a" | jq -r .state)" = live ]; then hc kill "$a" >/dev/null; fi
  hc rm "$a" >/dev/null
done
note "\$ hc server stop   -> $(hc server stop)"
# As in claude-worker.sh: the private /run/user has no session bus, so a real Claude's D-Bus client autolaunches
# `dbus-daemon --session --fork`, which outlives it (claude-worker.sh named two at 04:4x; this script's --haiku run at 04:52,
# before this check, left two unnamed processes). Those are stopped; anything else left fails the run.
autolaunched() {
  local pid
  for pid in $(marked "$root"); do
    [ "$(cat "/proc/$pid/comm" 2>/dev/null)" = dbus-daemon ] && tr '\0' ' ' <"/proc/$pid/cmdline" 2>/dev/null | grep -qE -- '(^| )--session( |$)' && tr '\0' ' ' <"/proc/$pid/cmdline" 2>/dev/null | grep -qE -- '(^| )--fork( |$)' && echo "$pid"
  done
  return 0
}
others() { comm -23 <(marked "$root" | sort) <(autolaunched | sort); }
settled() { [ -z "$(others)" ]; }
deadline=$((SECONDS + 20))
until settled || [ "$SECONDS" -ge "$deadline" ]; do sleep 0.5; done
settled || fail "processes of the test tree outlived the core by 20 s: $(others | tr '\n' ' ')"
dbus=$(autolaunched | tr '\n' ' ')
if [ -n "$dbus" ]; then
  note "the sandbox's D-Bus autolaunch daemons (no session bus in the private /run/user), stopped now: $dbus"
  kill $dbus 2>/dev/null || true
  gone() { [ -z "$(marked "$root")" ]; }
  until_true "the end of the autolaunched dbus-daemons" 10 gone
fi
note "ok: no process of the test tree is left in the sandbox"
note "STEPS OK"
