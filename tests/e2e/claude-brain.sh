#!/usr/bin/env bash
# tests/e2e/claude-brain.sh: a real Claude Code brain (haiku) decides one candidate, on a private hc core (CHECKIN-2 F35).
#
#   tests/e2e/claude-brain.sh --cwd DIR [--transcript FILE] [--keep] [--seconds N]
#
#   --cwd DIR          the brain's directory: one the account already trusts (no folder-trust dialog, no new trust entry
#                      in the account's .claude.json). E2E_CLAUDE_CWD=DIR does the same. Required: a brain that starts on
#                      the trust dialog decides nothing until a person answers it.
#   --transcript FILE  also write the transcript (every command, the answers that prove each step) to FILE, and the
#                      floor's own log beside it as <FILE without .txt>-floor.log. E2E_TRANSCRIPT=FILE does the same.
#   --keep             leave the test root (/var/tmp/ff-e2e-brain-*) in place.
#   --seconds N        how long each wait on the brain may take: its first turn, its decision, its turn on the worker's
#                      report (default 240).
#
# One run is one attempt: run it at most twice (an attempt and one retry). Each run spends one short session of the Claude
# account that E2E_CLAUDE_CONFIG_DIR names (default ~/.claude-work): four brain turns (its brief, the candidate card, the
# worker's report, the notice that the Ticket ended). The account is used in place: this script never copies, prints or edits anything there; Claude itself
# writes its new session there. That is why no spec runs this script and ./check-runtime never reaches it. E2E_CLAUDE_BIN
# (default: claude on PATH) and E2E_CLAUDE_MODEL (default haiku) pick the program and the model.
#
# Outside ~/.local/bin/runtime-test it records the live user units (hc-*, dshd*, herdr*) and the entries of the real
# /run/user/<uid>/{herdr-core,agency-floor}, runs itself inside the wrapper (through scripts/with-node), and afterwards
# checks that both are unchanged and that no process of the test tree is left on the host (as tests/e2e/proof.sh does).
# Inside the wrapper it runs the steps:
#   1. asserts the private runtime, starts a private herdr-core (the fleet 0.1.22) from a cleared environment, and follows
#      its events (`hc events`) from the start, so every OSC 7501 report hc parses is on record;
#   2. the gates: claude --version is at least 2.1.286, the account dir holds its credentials file (checked by name only),
#      and --cwd is trusted in the account;
#   3. writes a host with two recipes, `fake` (the testkit fake worker, the default: it does a Ticket's work) and
#      `claude-brain` (Claude with the floor's {mcpConfig}, --permission-mode default, --allowedTools = Read for its brief
#      and the brain's mcp__orchestrator__* tools), and `"standing": [{name: brain, role: brain, recipe: claude-brain}]`;
#      starts bin/agency-service as factory-floor.service does;
#   4. `agency up --fresh` launches the brain; its first turn reads its brief; the script waits for that turn to end
#      (hc's `turn` event) and records the bridge's `connected … as brain` line;
#   5. `agency say` a request; brain delivery types its candidate card into the brain as one line of JSON; the brain
#      decides it through its own MCP tool (orchestrator_route, or orchestrator_eval_decide); a Ticket appears; the fake
#      worker completes it;
#   6. the worker's report reaches the brain (a `worker_report` relay, its third turn), then a `notice` that the Ticket
#      ended (a fourth); the script waits until the brain has ended its third turn and worked on nothing for 5 s, then
#      `agency down` stops the brain and its terminal is removed;
#   7. the evidence: the brain's MCP tool calls in its transcript (the recipe passes --session-id), the user messages it
#      got (whether the card arrived as one message that parses as JSON), the 7501 words around the typed card, the turn
#      words, and every file written under the account dir while it ran;
#   8. SIGTERM ends the floor with 0; the core stops; no process of the test tree is left (the D-Bus session daemons Claude
#      autolaunches in the sandbox, which has no session bus, are named and stopped).
# It exits 0 only when every step held. A brain that shows a permission dialog (a tool outside --allowedTools) ends the
# attempt with its screen on record.
set -euo pipefail

self=$(readlink -f "$0")
repo=$(cd "$(dirname "$self")/../.." && pwd)
uid=$(id -u)
MARK=FF_E2E_ROOT

transcript=${E2E_TRANSCRIPT:-}
keep=0
inner=0
root=''
wait_seconds=240
given_cwd=${E2E_CLAUDE_CWD:-}
while [ "$#" -gt 0 ]; do
  case "$1" in
    --transcript) transcript="$2"; shift 2 ;;
    --keep) keep=1; shift ;;
    --seconds) wait_seconds="$2"; shift 2 ;;
    --cwd) given_cwd="$2"; shift 2 ;;
    --inner) inner=1; root="$2"; shift 2 ;;
    -h|--help) sed -n '2,48p' "$self"; exit 0 ;;
    *) echo "claude-brain: unknown argument $1 (try --help)" >&2; exit 2 ;;
  esac
done
[[ "$wait_seconds" =~ ^[0-9]+$ ]] || { echo "claude-brain: --seconds takes a number" >&2; exit 2; }
[ -n "$given_cwd" ] || { echo "claude-brain: --cwd DIR (a directory the account trusts) is required" >&2; exit 2; }
if [ -n "$transcript" ]; then
  mkdir -p "$(dirname "$transcript")"
  transcript=$(readlink -f "$transcript")
fi

note() {
  printf '%s\n' "$*" >&2
  if [ -n "$transcript" ]; then printf '%s\n' "$*" >>"$transcript"; fi
}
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
  [ -x "$wrapper" ] || { echo "claude-brain: $wrapper is missing; this never runs against the live runtime" >&2; exit 1; }
  units() { systemctl --user list-units 'hc-*' 'dshd*' 'herdr*' --all --no-legend --plain --no-pager 2>&1 || true; }
  entries() { find "/run/user/$uid/herdr-core" "/run/user/$uid/agency-floor" -maxdepth 1 -printf '%p %y %i %T@\n' 2>/dev/null | sort || true; }
  root=$(mktemp -d /var/tmp/ff-e2e-brain-XXXXXX)
  chmod 0700 "$root"
  if [ -n "$transcript" ]; then : >"$transcript"; fi
  note "claude-brain: $(date -Is) on $(hostname), checkout $repo at $(git -C "$repo" rev-parse --short HEAD 2>/dev/null || echo '?')"
  note "claude-brain: root $root; the steps run inside $wrapper"
  units_before=$(units)
  entries_before=$(entries)
  note "claude-brain: live user units before (hc-*, dshd*, herdr*):"
  note "$(printf '%s\n' "$units_before" | sed 's/^/  /')"
  note "claude-brain: entries of the real /run/user/$uid/{herdr-core,agency-floor} before:"
  note "$(printf '%s\n' "$entries_before" | sed 's/^/  /')"
  args=(--inner "$root" --seconds "$wait_seconds" --cwd "$given_cwd")
  if [ -n "$transcript" ]; then args+=(--transcript "$transcript"); fi
  if [ "$keep" = 1 ]; then args+=(--keep); fi
  set +e
  "$repo/scripts/with-node" "$wrapper" -- "$self" "${args[@]}"
  code=$?
  set -e
  note ""
  note "== outer: after runtime-test (the steps exited $code)"
  left=$(marked "$root" | tr '\n' ' ')
  units_after=$(units)
  entries_after=$(entries)
  bad=0
  if [ -n "$left" ]; then note "LEAK: processes of the test tree still run on the host: $left"; bad=1; else note "ok: no process on the host carries $MARK=$root"; fi
  if [ "$units_after" = "$units_before" ]; then note "ok: the live user units are identical before and after"; else
    note "CHANGED: the live user units differ:"; note "$(diff <(printf '%s\n' "$units_before") <(printf '%s\n' "$units_after") || true)"; bad=1; fi
  if [ "$entries_after" = "$entries_before" ]; then note "ok: the real /run/user/$uid/{herdr-core,agency-floor} entries are identical before and after"; else
    note "CHANGED: the real /run/user/$uid entries differ:"; note "$(diff <(printf '%s\n' "$entries_before") <(printf '%s\n' "$entries_after") || true)"; bad=1; fi
  if [ "$keep" = 0 ]; then rm -rf -- "$root"; else note "claude-brain: kept $root"; fi
  if [ "$code" = 0 ] && [ "$bad" = 0 ]; then note "CLAUDE BRAIN OK"; exit 0; fi
  note "CLAUDE BRAIN FAILED (steps $code, outer checks $bad)"
  [ "$code" = 0 ] && exit 1
  exit "$code"
fi

# ---------------------------------------------------------------- inner: the steps, inside runtime-test
inside || fail "not inside ~/.local/bin/runtime-test (pid 1 is $(cat /proc/1/comm 2>/dev/null)); run tests/e2e/claude-brain.sh"
own_root=0
if [ -z "$root" ]; then
  own_root=1
  root=$(mktemp -d /var/tmp/ff-e2e-brain-XXXXXX)
  chmod 0700 "$root"
  note "claude-brain: $(date -Is), root $root (inside runtime-test already: the outer host checks do not run)"
fi
for tool in jq curl node; do command -v "$tool" >/dev/null || fail "$tool is not on PATH"; done
node=$(readlink -f "$(command -v node)")
hcbin=$(readlink -f "${FLOOR_TEST_HC_BIN:-/etc/profiles/per-user/$(id -un)/bin/herdr-core}")
case "$hcbin" in "$HOME"/bin/*|"$HOME"/.local/share/herdr-core/*) fail "refusing the hand-installed hc at $hcbin" ;; esac
# A profile link, not its store path: the floor keeps no /nix/store entry for a worker (executor/brief.ts `inherited`).
claude=${E2E_CLAUDE_BIN:-$(command -v claude || true)}
model=${E2E_CLAUDE_MODEL:-haiku}
account=${E2E_CLAUDE_CONFIG_DIR:-$HOME/.claude-work}
fake_worker="$repo/packages/testkit/src/fake-worker.mjs"
# The session id the recipe passes, so the transcript is found by name, never by time among the account's other sessions.
session_id=$(cat /proc/sys/kernel/random/uuid)

hcdir="$root/hc"
floor="$root/floor"
mkdir -p "$hcdir"/{home,state,config/herdr-core,run} "$floor"/{state,config,work/profiles/floor,home,cwd}
# The default profile has no web bundle: this run reads the panel, so its profile lists the web bundle itself.
printf '%s\n' '{"private":true,"type":"module","agency":{"profile":{"bundles":["@agency/bundle-core","@factory-floor/bundle-base","@factory-floor/bundle-web"]}}}' >"$floor/work/profiles/floor/package.json"
chmod 0700 "$hcdir/run" "$floor/state" "$floor/home"
floor_log="$root/floor.log"
floor_pid=''
events_pid=''
floor_socket="$XDG_RUNTIME_DIR/agency-floor/floor.sock"
mcp_log="$root/mcp.log"

# The core starts from a cleared environment: nothing of this shell (no SSH markers, no CLAUDECODE or CLAUDE_CODE_* of the
# session that runs this script, no HC_* of a live session) reaches it or the terminals it starts.
core_env=(PATH="$(dirname "$hcbin"):/run/current-system/sw/bin" HOME="$hcdir/home" LANG=C.UTF-8
  XDG_STATE_HOME="$hcdir/state" XDG_CONFIG_HOME="$hcdir/config" XDG_RUNTIME_DIR="$hcdir/run"
  HC_SESSION=e2e HC_SOCKET="$hcdir/run/hc.sock" HC_SETTLE_MS=0 "$MARK=$root")
hc() { env -i "${core_env[@]}" "$hcbin" --json "$@"; }
person_env=(PATH="$PATH" HOME="$floor/home" LANG=C.UTF-8 XDG_RUNTIME_DIR="$XDG_RUNTIME_DIR")
agq() { env -i "${person_env[@]}" "$repo/bin/agency" "$@" 2>>"$root/agency.err"; }
ag() {
  local out code=0 compact
  out=$(env -i "${person_env[@]}" "$repo/bin/agency" "$@" 2>"$root/ag.err") || code=$?
  note "\$ agency $*"
  if [ -n "$out" ] && compact=$(jq -c . <<<"$out" 2>/dev/null); then
    if [ "${#compact}" -gt 700 ]; then compact="${compact:0:700}… (${#compact} chars)"; fi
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
    sleep 0.3
  done
}
# brain_screen: what the brain's screen shows now, through the floor's own worker.read.
brain_screen() { agq read brain --lines 60 --json 2>/dev/null | jq -r '.text // empty' 2>/dev/null || true; }
# events: every hc event of the brain's terminal so far, one JSON object per line ({type, terminal, seq, data}).
events() { jq -c --arg a "$brain_address" 'select(.method == "event") | .params | select(.terminal == $a)' "$root/hc-events.jsonl" 2>/dev/null || true; }
# turns: how many turns the brain has ended, by hc's own counter (it counts up when the 7501 status leaves working).
turns() { hc get "$brain_address" 2>/dev/null | jq -r '.turn // 0' 2>/dev/null || echo 0; }
# A brain on a dialog decides nothing: a tool outside --allowedTools (permission mode default), or a trust dialog.
not_blocked() {
  local got
  got=$(hc get "$brain_address" 2>/dev/null | jq -c '.status // null' 2>/dev/null || echo null)
  if jq -e '.state == "blocked"' <<<"$got" >/dev/null 2>&1; then
    note "the brain shows $got; its screen:"
    note "$(brain_screen | grep -v '^[[:space:]]*$' | tail -25 | cut -c1-160 | sed 's/^/  | /')"
    fail "the brain is blocked on a dialog: no tool outside --allowedTools may run, and its cwd must be trusted"
  fi
  return 0
}
# turn_after N: the brain has ended more than N turns (hc's `turn` event), and is not on a dialog meanwhile.
turn_after() { not_blocked && [ "$(turns)" -gt "$1" ]; }

finish() {
  local code=$?
  set +e
  if [ -n "$floor_pid" ] && kill -0 "$floor_pid" 2>/dev/null; then kill -KILL "$floor_pid"; wait "$floor_pid" 2>/dev/null; fi
  if [ -n "$events_pid" ] && kill -0 "$events_pid" 2>/dev/null; then kill "$events_pid"; wait "$events_pid" 2>/dev/null; fi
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
note "== step 1: the private runtime, a private core, and its events from the start"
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
note "  $started"
[ "$(jq -r .version <<<"$started")" = 0.1.22 ] || fail "the private core is not 0.1.22"
core_id=$(jq -r .core.id <<<"$started")
hc events >"$root/hc-events.jsonl" 2>"$root/hc-events.err" &
events_pid=$!
note "ok: private core $core_id, hc 0.1.22, binary $hcbin; \`hc events\` (pid $events_pid) records every fact from here on"

# ---------------------------------------------------------------- 2. the gates
note ""
note "== step 2: the gates (Claude version, the account's credentials by name, a trusted directory)"
[ -n "$claude" ] && [ -x "$claude" ] || fail "no claude program (E2E_CLAUDE_BIN or claude on PATH)"
case "$claude" in /*) ;; *) fail "the claude program $claude is not an absolute path" ;; esac
claude_version=$("$claude" --version 2>/dev/null | head -1)
semver=$(grep -o '^[0-9]*\.[0-9]*\.[0-9]*' <<<"$claude_version" || true)
[ -n "$semver" ] || fail "claude --version said '$claude_version'"
[ "$(printf '%s\n%s\n' 2.1.286 "$semver" | sort -V | head -1)" = 2.1.286 ] || fail "claude $semver is older than 2.1.286"
note "ok: $claude is $claude_version (at least 2.1.286); the model is $model"
[ -d "$account" ] || fail "the account dir $account does not exist"
[ -f "$account/.credentials.json" ] || fail "the account dir $account holds no .credentials.json (checked by name only)"
note "ok: CLAUDE_CONFIG_DIR=$account holds .credentials.json (not read, not copied)"
# A directory the account already trusts (C12, C16, G1): Claude starts with no dialog and writes no new trust entry.
cwd=$(readlink -f "$given_cwd")
[ -d "$cwd" ] || fail "--cwd $given_cwd is not a directory"
project=$(sed 's/[^A-Za-z0-9]/-/g' <<<"$cwd")
trusted=$(jq -r --arg c "$cwd" '.projects[$c].hasTrustDialogAccepted // false' "$account/.claude.json" 2>/dev/null || echo '?')
[ "$trusted" = true ] || fail "--cwd $cwd is not trusted in $account/.claude.json (hasTrustDialogAccepted: $trusted)"
[ ! -e "$account/projects/$project/$session_id.jsonl" ] || fail "the account already has a session $session_id"
note "ok: the brain's directory is $cwd, trusted in the account; its Claude project dir is projects/$project"

# ---------------------------------------------------------------- 3. host and floor
note ""
note "== step 3: a host with the fake worker, the claude-brain recipe and a standing brain; bin/agency-service"
# claude-brain is packages/service/examples/floor.jsonc's recipe of that name, with the paths of this run:
# - {brief} comes right after the program (F21): for a standing worker it is "Read your brief at <file>", the file
#   holding BRAIN_NOTE and the brain's composed prompt, so Read is pre-allowed;
# - --permission-mode default: the account's own mode (auto, on this seat) would let the brain run any tool; with
#   default, a tool outside --allowedTools stops on a dialog, which this script reports;
# - --allowedTools: Read and the brain's orchestrator tools (packages/floor/src/app/tools/main.ts brainTools, and the
#   workflow Source's tools); the bridge offers a brain no others;
# - --session-id: a uuid this script made, so the transcript is the account's projects/<cwd>/<uuid>.jsonl, found by name;
# - AGENCY_MCP_LOG: the bridge writes its link lines there (Claude keeps a stdio server's stderr to itself, F21).
# HOME is the floor's own (passEnv), under the test root: Claude writes its MCP logs, browser native-messaging manifests
# and a URL handler there (F21), none of which belong in a real home.
brain_tools=Read
for name in read route eval eval_read eval_decide reply ticket_retry ticket_request_status ticket_note trigger_requeue \
  thread_unsubscribe settings_save policy_sync prompts_save workflow_start workflow_status workflow_abort workflow_trace; do
  brain_tools+=",mcp__orchestrator__orchestrator_$name"
done
cat >"$floor/config/floor.jsonc" <<JSON
// floor.jsonc of the real-brain e2e run: a fake worker does each Ticket; a real Claude is the standing brain.
{
  "owner": { "id": "tom", "name": "Tom" },
  "defaultRecipe": "fake",
  "cwd": "$floor/cwd",
  "passEnv": ["HOME", "PATH"],
  "executor": { "watchSeconds": 2, "resumeDelaySeconds": 0, "infraAttempts": 1 },
  "recipes": {
    "fake": {
      "harness": "fake",
      "argv": ["$node", "$fake_worker", "{brief}"],
      "reportsStatus": true,
      "maxWorkers": 1,
      "env": { "AGENCY_BIN": "$repo/bin/agency", "AGENCY_NODE": "$node", "FAKE_WORKER_STEP_MS": "500" },
      "use_when": "Every Ticket of this run: a stand-in worker that reports ready.",
      "caveat": "Does no work: it reports ready with a fixed summary."
    },
    "claude-brain": {
      "harness": "claude",
      "model": "$model",
      "cwd": "$cwd",
      "argv": ["$claude", "{brief}", "--model", "$model", "--permission-mode", "default",
               "--mcp-config", "{mcpConfig}", "--strict-mcp-config",
               "--session-id", "$session_id",
               "--allowedTools", "$brain_tools"],
      "env": { "CLAUDE_CONFIG_DIR": "$account", "AGENCY_MCP_LOG": "$mcp_log" },
      "reportsStatus": true,
      "maxWorkers": 1,
      "use_when": "Only the standing brain of this run; route no Ticket to it.",
      "caveat": "One short haiku session of the account CLAUDE_CONFIG_DIR names."
    }
  },
  "standing": [{ "name": "brain", "role": "brain", "recipe": "claude-brain" }]
}
JSON
note "host: $floor/config/floor.jsonc"
note "$(sed -n '/"claude-brain": {/,/"env"/p' "$floor/config/floor.jsonc" | sed 's/^/  /')"
env -i PATH="$PATH" HOME="$floor/home" LANG=C.UTF-8 XDG_RUNTIME_DIR="$XDG_RUNTIME_DIR" "$MARK=$root" \
  FACTORY_FLOOR_STATE_DIR="$floor/state" FACTORY_FLOOR_CONFIG_DIR="$floor/config" FACTORY_FLOOR_WORK_DIR="$floor/work" \
  FACTORY_FLOOR_HOST=127.0.0.1 FACTORY_FLOOR_PORT=0 HC_SOCKET="$hcdir/run/hc.sock" \
  "$repo/bin/agency-service" >"$floor_log" 2>&1 &
floor_pid=$!
note "\$ bin/agency-service &   (FACTORY_FLOOR_* under $floor, FACTORY_FLOOR_PORT=0, HC_SOCKET of the private core): pid $floor_pid"
status_ready() { agq status --json >"$root/status.json" && jq -e '.hc.connected == true' "$root/status.json" >/dev/null; }
until_true "agency status with hc connected" 60 status_ready
if grep -q 'start_failed' "$floor_log"; then fail "a row failed to start: $(grep -m1 start_failed "$floor_log")"; fi
[ "$(jq -r .hc.core "$root/status.json")" = "$core_id" ] || fail "the floor follows another core than $core_id"
[ "$(jq -c .brain "$root/status.json")" = null ] || fail "a brain is bound before agency up"
ag recipe check --json >/dev/null || fail "agency recipe check refused a recipe"
floor_id=$(agq whoami --json | jq -r .floor.id)
note "ok: floor $floor_id follows core $core_id; both recipes pass agency recipe check; no brain is bound yet"

# ---------------------------------------------------------------- 4. the brain comes up and reads its brief
note ""
note "== step 4: agency up --fresh; the brain's first turn reads its brief"
touch "$root/claude-start"
brain_address=''
up=$(ag up --fresh --json) || fail "agency up --fresh failed"
jq -e '.[] | select(.worker == "brain" and .role == "brain" and .action == "launched")' <<<"$up" >/dev/null || fail "agency up --fresh did not launch the brain"
brain_address=$(jq -r '.[] | select(.worker == "brain") | .address' <<<"$up")
up_at=$SECONDS
brain_up() { agq status --json >"$root/status.json" && jq -e '.brain.live == true' "$root/status.json" >/dev/null; }
until_true "the brain live in agency status" 30 brain_up
note "\$ agency status --json   -> brain $(jq -c .brain "$root/status.json")"
note "\$ hc get $brain_address   -> $(hc get "$brain_address" | jq -c '{name, state, identity, labels}')"
brief_file="$floor/state/briefs/standing-brain.md"
[ -f "$brief_file" ] || fail "no brief file $brief_file"
note "the brain's brief $brief_file: $(wc -c <"$brief_file") bytes, first line: $(head -1 "$brief_file" | cut -c1-160)"
until_true "the end of the brain's first turn (its brief)" "$wait_seconds" turn_after 0
note "+$((SECONDS - up_at))s the brain ended its first turn: $(events | jq -c 'select(.type == "turn") | .data' | head -1)"
note "the brain's screen after its first turn (agency read brain):"
note "$(brain_screen | grep -v '^[[:space:]]*$' | tail -12 | cut -c1-160 | sed 's/^/  | /')"
bridge_link() { grep -q 'agency mcp: connected .* as brain' "$mcp_log" 2>/dev/null; }
until_true "the bridge's link line as brain" 30 bridge_link
bridge_line=$(grep -o 'agency mcp: connected .* as brain.*' "$mcp_log" | head -1)
note "ok: the brain's bridge says: $bridge_line"
words_at_say=$(events | wc -l)

# ---------------------------------------------------------------- 5. a request; the brain decides it
note ""
note "== step 5: agency say a request; its card is typed into the brain; the brain decides it with its MCP tool"
said=$(ag say "Please write a one-line hello note for the owner in hello.txt." --json)
say_trigger=$(jq -r .trigger <<<"$said")
say_at=$SECONDS
eval_id=''
the_card() {
  agq eval ls --json >"$root/evals.json" 2>/dev/null || true
  eval_id=$(jq -r --arg want "$say_trigger" '[.[] | select(any(.triggers[]; .id == $want)) | .evalId][0] // empty' "$root/evals.json" 2>/dev/null || true)
  [ -n "$eval_id" ] || [ -n "$(agq ticket ls --json 2>/dev/null | jq -r '.[0].id // empty' 2>/dev/null)" ]
}
until_true "the say candidate (or its Ticket)" 30 the_card
note "+$((SECONDS - say_at))s candidate of $say_trigger: eval ${eval_id:-(already decided when first looked)}"
ticket=''
decided() {
  not_blocked
  agq ticket ls --json >"$root/tickets.json" || return 1
  ticket=$(jq -r '.[0].id // empty' "$root/tickets.json")
  [ -n "$ticket" ]
}
until_true "a Ticket from the brain's decision" "$wait_seconds" decided
note "+$((SECONDS - say_at))s the brain's decision made Ticket $ticket: $(jq -c '.[0] | {id, title, state}' "$root/tickets.json")"
completed() { agq ticket show "$ticket" --json >"$root/show.json" && jq -e '.ticket.ended != null' "$root/show.json" >/dev/null; }
until_true "the end of Ticket $ticket" "$wait_seconds" completed
note "+$((SECONDS - say_at))s Ticket $ticket ended: $(jq -c .ticket.ended "$root/show.json"); worker $(jq -c '.binding | {name, recipe}' "$root/show.json"); report $(jq -c '.ticket.assignments[-1].report | {state, summary}' "$root/show.json")"
[ "$(jq -r .ticket.ended.outcome "$root/show.json")" = completed ] || fail "Ticket $ticket ended $(jq -c .ticket.ended "$root/show.json"), not completed"
[ "$(jq -r '.binding.recipe // empty' "$root/show.json")" = fake ] || note "note: the Ticket's worker ran recipe $(jq -r '.binding.recipe // "?"' "$root/show.json"), not fake"

# ---------------------------------------------------------------- 6. the report reaches the brain; down
note ""
note "== step 6: the worker's report reaches the brain (its third turn); agency down"
turns_at_end=$(turns)
# The relay waits until the brain's card turn ended; after the report the floor also types a notice (the Ticket ended),
# which costs the brain a turn too (run 03:36). The brain has settled once it ended its third turn and has not worked for
# 5 s: nothing more was typed into it.
third=no quiet_since=''
deadline=$((SECONDS + wait_seconds))
while [ "$SECONDS" -lt "$deadline" ]; do
  got=$(hc get "$brain_address" 2>/dev/null || echo '{}')
  if jq -e '.status.state == "blocked"' <<<"$got" >/dev/null 2>&1; then third=blocked; break; fi
  if [ "$(jq -r '.turn // 0' <<<"$got")" -ge 3 ] && [ "$(jq -r '.status.state // "null"' <<<"$got")" != working ]; then
    [ -n "$quiet_since" ] || quiet_since=$SECONDS
    if [ $((SECONDS - quiet_since)) -ge 5 ]; then third=yes; break; fi
  else
    quiet_since=''
  fi
  sleep 0.5
done
note "+$((SECONDS - say_at))s the brain's turns so far: $(turns) (it had $turns_at_end when the Ticket ended); it ended its third turn and settled: $third"
note "the brain's screen before agency down (agency read brain):"
note "$(brain_screen | grep -v '^[[:space:]]*$' | tail -16 | cut -c1-160 | sed 's/^/  | /')"
down=$(ag down --reason 'the claude-brain e2e run is over' --json) || fail "agency down failed"
jq -e '.[] | select(.worker == "brain" and .action == "stopped")' <<<"$down" >/dev/null || fail "agency down did not stop the brain: $down"
brain_gone() { hc ls --all >"$root/terminals.json" && jq -e --arg a "$brain_address" 'all(.terminals[]; .address != $a)' "$root/terminals.json" >/dev/null; }
until_true "the brain's terminal removed" 30 brain_gone
brain_off() { agq status --json >"$root/status.json" && jq -e '.brain.live == false' "$root/status.json" >/dev/null; }
until_true "agency status saying the brain is not live" 15 brain_off
note "ok: agency down stopped the brain; its terminal $brain_address is gone; status brain $(jq -c .brain "$root/status.json")"
if [ "$third" = blocked ]; then fail "the brain stopped on a dialog in its turn on the worker's report"; fi

# ---------------------------------------------------------------- 7. the evidence
note ""
note "== step 7: what the brain did and what the run measured"
kill "$events_pid" 2>/dev/null || true
wait "$events_pid" 2>/dev/null || true
events_pid=''
note "the bridge's link lines ($mcp_log):"
note "$(head -10 "$mcp_log" | cut -c1-240 | sed 's/^/  /')"
transcript_file="$account/projects/$project/$session_id.jsonl"
[ -f "$transcript_file" ] || fail "no transcript $transcript_file for the session id the recipe passed"
calls=$(jq -r 'select(.type == "assistant") | .message.content[]? | select(.type == "tool_use") | .name' "$transcript_file" 2>/dev/null | tr '\n' ' ' || true)
used=$(jq -c 'select(.type == "tools-used") | .tools' "$transcript_file" 2>/dev/null | tail -1)
models=$(jq -r 'select(.type == "assistant") | .message.model // empty' "$transcript_file" 2>/dev/null | sort -u | tr '\n' ' ' || true)
mode=$(jq -r 'select(.type == "permission-mode") | .permissionMode' "$transcript_file" 2>/dev/null | sort -u | tr '\n' ' ' || true)
note "session $session_id: transcript $transcript_file ($(wc -l <"$transcript_file") lines)"
note "  permission mode: ${mode:-?}; models: ${models:-?}"
note "  assistant tool calls, in order: ${calls:-none}"
note "  tools-used (Claude's own record): ${used:-none}"
# The decision: the brain's own MCP call, its arguments' kind, and what the floor answered.
decide_use=$(jq -c 'select(.type == "assistant") | .message.content[]? | select(.type == "tool_use"
  and (.name == "mcp__orchestrator__orchestrator_route" or .name == "mcp__orchestrator__orchestrator_eval_decide"))
  | {id, name, input: (.input | tostring | .[0:400])}' "$transcript_file" 2>/dev/null | head -1 || true)
[ -n "$decide_use" ] || fail "the transcript holds no orchestrator_route or orchestrator_eval_decide call: the decision was not the brain's own"
decide_id=$(jq -r .id <<<"$decide_use")
decide_result=$(jq -c --arg id "$decide_id" 'select(.type == "user") | .message.content[]? | select(.type == "tool_result" and .tool_use_id == $id)
  | {is_error: (.is_error // false), content: (.content | tostring | .[0:400])}' "$transcript_file" 2>/dev/null | head -1 || true)
note "  the decision: $decide_use"
note "  its result: ${decide_result:-none}"
grep -qF "$ticket" <<<"$decide_result" || fail "the decision's tool_result does not name Ticket $ticket"
note "ok: the brain decided the candidate with its own MCP tool, and the floor answered with Ticket $ticket"
# The user messages the brain got: its brief line, the card, the report relay. Each is one record; a typed line that
# Claude split would show as two records, or as one whose text does not parse as JSON.
user_texts=$(jq -c 'select(.type == "user" and (.isMeta | not)) | .message.content
  | if type == "string" then . else ([.[]? | select(.type == "text") | .text] | join("")) end | select(. != "")' "$transcript_file" 2>/dev/null || true)
note "  the user messages in the transcript (text only, first 160 characters each):"
note "$(jq -r '.[0:160]' <<<"$user_texts" 2>/dev/null | sed 's/^/    /')"
card_lines=$(jq -c 'select(contains("\"kind\":\"candidate\""))' <<<"$user_texts" 2>/dev/null || true)
card_count=$(printf '%s' "$card_lines" | grep -c . || true)
[ "$card_count" -ge 1 ] || fail "no user message in the transcript holds the candidate card"
card_text=$(head -1 <<<"$card_lines" | jq -r .)
card_json=$(jq -c . <<<"$card_text" 2>/dev/null || true)
[ -n "$card_json" ] && [ "$(jq -r .kind <<<"$card_json")" = candidate ] \
  || fail "the candidate card arrived, but its message is not one JSON object (split or wrapped): $(cut -c1-200 <<<"$card_text")"
note "ok: the card arrived as $card_count user message(s); the first is one JSON object of ${#card_text} characters, keys $(jq -c 'keys' <<<"$card_json")"
[ -z "$eval_id" ] || [ "$(jq -r .eval_id <<<"$card_json")" = "$eval_id" ] || fail "the card in the transcript names eval $(jq -r .eval_id <<<"$card_json"), not $eval_id"
relays=$(jq -c 'select(contains("\"kind\":\"worker_report\""))' <<<"$user_texts" 2>/dev/null | wc -l)
notices=$(jq -c 'select(contains("\"kind\":\"notice\""))' <<<"$user_texts" 2>/dev/null | wc -l)
note "  user messages holding a worker_report relay: $relays; holding a notice: $notices"
# The 7501 words: every status event hc recorded for the brain, in order, and which came after the say.
words=$(events | jq -c 'select(.type == "status") | {seq, reported: .data.reported, status: (if .data.status == null then null else (.data.status | {state, kind, msg}) end)}' 2>/dev/null || true)
note "hc events for $brain_address: $(events | jq -r .type | uniq -c | awk '{printf "%s×%s ", $2, $1}')"
seven() { jq -r 'if .status == null then "null" else "\(.status.state)\(if .status.kind then ":" + .status.kind else "" end)" end' 2>/dev/null | uniq | tr '\n' ' '; }
note "measured: 7501 words before the say (brief turn): $(events | head -n "$words_at_say" | jq -c 'select(.type == "status") | {status: .data.status}' | seven)"
note "measured: 7501 words around the typed card and after (from the say on): $(events | tail -n +"$((words_at_say + 1))" | jq -c 'select(.type == "status") | {status: .data.status}' | seven)"
note "status events (seq, reported, status):"
note "$(printf '%s\n' "${words:-none}" | cut -c1-200 | sed 's/^/  /')"
note "measured: turn events (the word each turn ended on): $(events | jq -c 'select(.type == "turn") | .data' | tr '\n' ' ')"
note "measured: claude $semver ($model), permission mode ${mode:-?}; the bridge: $bridge_line"
note "measured: the candidate card arrived as $card_count user message(s), parsing as one JSON object: yes"
note "measured: the brain's decision tool: $(jq -r .name <<<"$decide_use"); the worker_report relay reached the transcript: $([ "$relays" -ge 1 ] && echo yes || echo no); notices: $notices"
# What changed under the account dir while the brain ran: this session's own files by name, the rest only counted (the
# account is shared with every live session on this seat).
own='' others=''
while IFS= read -r path; do
  [ -n "$path" ] || continue
  if [[ "$path" == *"$session_id"* ]]; then own+="$path"$'\n'; else others+="$path"$'\n'; fi
done < <(find "$account" -xdev -type f -newer "$root/claude-start" -printf '%P\n' 2>/dev/null | sort)
note "files written under $account while the brain ran:"
note "  this session's own: $(printf '%s' "$own" | tr '\n' ' ')"
note "  others (other live sessions on the seat, or shared files), by top-level entry: $(printf '%s' "$others" | sed 's|/.*||' | sort | uniq -c | awk '{printf "%s×%s ", $2, $1}')"

# ---------------------------------------------------------------- 8. stop
note ""
note "== step 8: SIGTERM ends the floor; the core stops; nothing of the test tree is left"
kill -TERM "$floor_pid"
set +e
wait "$floor_pid"
floor_exit=$?
set -e
pid=$floor_pid
floor_pid=''
[ "$floor_exit" = 0 ] || fail "the floor exited $floor_exit on SIGTERM"
[ ! -e "$floor_socket" ] || fail "the control socket $floor_socket is still there"
note "ok: the floor (pid $pid) exited 0 on SIGTERM and removed $floor_socket"
errors=$(grep -c '\[E\]' "$floor_log" || true)
[ "$errors" = 0 ] || fail "the floor logged $errors errors: $(grep -m3 '\[E\]' "$floor_log")"
left=$(hc ls --all | jq -c '[.terminals[] | {address, name, state}]')
[ "$left" = '[]' ] || fail "terminals left on the private core: $left"
note "\$ hc server stop   -> $(hc server stop)"
# As in claude-worker.sh (G1): the private /run/user has no session bus, so a D-Bus client in Claude autolaunches
# `dbus-daemon --session --fork`, which outlives it and carries the test marker. Those are named and stopped; anything
# else left fails the run.
autolaunched() {
  local pid
  for pid in $(marked "$root"); do
    [ "$(cat "/proc/$pid/comm" 2>/dev/null)" = dbus-daemon ] && tr '\0' ' ' <"/proc/$pid/cmdline" 2>/dev/null | grep -qE -- '(^| )--session( |$)' && tr '\0' ' ' <"/proc/$pid/cmdline" 2>/dev/null | grep -qE -- '(^| )--fork( |$)' && echo "$pid"
  done
  return 0
}
others() { comm -23 <(marked "$root" | sort) <(autolaunched | sort); }
settled() { [ -z "$(others)" ]; }
wait_end=$((SECONDS + 15))
until settled || [ "$SECONDS" -ge "$wait_end" ]; do sleep 0.2; done
describe() { note "  pid $1 ppid $(awk '{print $4}' "/proc/$1/stat" 2>/dev/null) $(cat "/proc/$1/comm" 2>/dev/null): $(tr '\0' ' ' <"/proc/$1/cmdline" 2>/dev/null | cut -c1-200)"; }
if ! settled; then
  # Named by pid, parent, program and arguments; never by environment.
  note "processes of the test tree still running 15 s after the core stopped:"
  for pid in $(marked "$root"); do describe "$pid"; done
  fail "processes of the test tree outlived the floor and the core"
fi
dbus=$(autolaunched | tr '\n' ' ')
if [ -n "$dbus" ]; then
  note "the sandbox's D-Bus autolaunch daemons (no session bus in the private /run/user), stopped now:"
  for pid in $dbus; do describe "$pid"; done
  kill $dbus 2>/dev/null || true
  gone() { [ -z "$(marked "$root")" ]; }
  until_true "the end of the autolaunched dbus-daemons" 10 gone
fi
note "ok: the private core listed no terminal before it stopped, and no process of the test tree is left in the sandbox"
note ""
note "evidence: floor $floor_id on core $core_id; brain $brain_address, session $session_id, cwd $cwd; Ticket $ticket"
note "STEPS OK"
if [ "$own_root" = 1 ]; then note "CLAUDE BRAIN OK (inside runtime-test; the outer host checks ran only for a direct run)"; fi
