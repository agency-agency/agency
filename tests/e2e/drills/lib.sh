# shellcheck shell=bash
# tests/e2e/drills/lib.sh: the harness every drill under tests/e2e/drills runs on (plan P2 F22). It is tests/e2e/proof.sh's
# harness (F20) made reusable: a private hc core, a host, bin/agency-service exactly as factory-floor.service starts it,
# and the agency CLI as the floor's person. A drill sources this file (a whole file, never a fragment), then:
#
#   drill_init <name> "$@"     outside ~/.local/bin/runtime-test: record the live units and the real /run/user entries,
#                              re-run the drill inside the wrapper, check both are unchanged and no process is left, exit.
#                              Inside it: make the test root, the helpers below and the EXIT trap.
#   drill_floor_json='{…}'     optional: a JSON object merged (jq `*`) over the base floor.jsonc before start_floor.
#   floor_serve_args=(…)       optional: more arguments for bin/agency-service, such as `--patch FILE`, before start_floor.
#   start_core; write_host; start_floor
#   …the drill, asserting through `agency` verbs…
#   drill_done                 SIGTERM (exit 0, the control socket gone), no [E] line in the floor's log, no terminal left,
#                              the core stopped, no process of the test tree left; prints "STEPS OK".
#
# Arguments every drill takes: [--transcript FILE] [--keep]. --transcript writes every command with the answer that proves
# its step to FILE, and the floor's log beside it as <FILE without .txt>-floor.log; --keep leaves the root in place.
#
# Recipes of the base host: `fake` (the testkit fake worker) and `gated`, the same worker whose `agency` is
# gated-agency.sh: its report waits until the drill opens the Ticket's gate (`open_gate`), so a drill decides when a
# worker finishes. The executor block sets watchSeconds 2 and resumeDelaySeconds 0, so a relaunch after a cut runs at once.

MARK=FF_E2E_ROOT
drills=$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)
repo=$(cd "$drills/../../.." && pwd)
uid=$(id -u)
drill_floor_json='{}'
floor_serve_args=()

note() {
  printf '%s\n' "$*" >&2
  if [ -n "${transcript:-}" ]; then printf '%s\n' "$*" >>"$transcript"; fi
}
oneline() { printf '%s' "$1" | tr '\n' ' ' | cut -c1-200; }
fail() { note "FAIL: $*"; exit 1; }
inside() { [ "$(cat /proc/1/comm 2>/dev/null)" = bwrap ]; }
step() { note ""; note "== $drill: $*"; }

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

drill_init() {
  drill=$1
  shift
  self=$(readlink -f "$0")
  transcript=${E2E_TRANSCRIPT:-}
  keep=0
  local inner=0
  root=''
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --transcript) transcript="$2"; shift 2 ;;
      --keep) keep=1; shift ;;
      --inner) inner=1; root="$2"; shift 2 ;;
      -h|--help) sed -n '2,/^set -euo/p' "$self" | sed '$d'; exit 0 ;;
      *) echo "$drill: unknown argument $1 (try --help)" >&2; exit 2 ;;
    esac
  done
  if [ -n "$transcript" ]; then
    mkdir -p "$(dirname "$transcript")"
    transcript=$(readlink -f "$transcript")
  fi
  if [ "$inner" = 0 ] && ! inside; then drill_outer; fi
  drill_inner
}

# ---------------------------------------------------------------- outer: around runtime-test
drill_outer() {
  local wrapper="$HOME/.local/bin/runtime-test"
  [ -x "$wrapper" ] || { echo "$drill: $wrapper is missing; a drill never runs against the live runtime" >&2; exit 1; }
  units() { systemctl --user list-units 'hc-*' 'dshd*' 'herdr*' --all --no-legend --plain --no-pager 2>&1; }  # a failure is the caller's: an unreadable list is not an empty one
  entries() { find "$@" -maxdepth 1 -printf '%p %y %i %T@\n' 2>/dev/null | sort || true; }
  # The live floor (factory-floor.service) owns the real agency-floor dir: its entries are compared only while the same
  # live process ran throughout, as its own restart replaces its socket.
  live_floor() { systemctl --user show -p ExecMainPID --value factory-floor.service 2>/dev/null || true; }
  local core_dir="/run/user/$uid/herdr-core" floor_dir="/run/user/$uid/agency-floor"
  root=$(mktemp -d /var/tmp/ff-drill-XXXXXX)
  chmod 0700 "$root"
  if [ -n "$transcript" ]; then : >"$transcript"; fi
  note "$drill: $(date -Is) on $(hostname), checkout $repo at $(git -C "$repo" rev-parse --short HEAD 2>/dev/null || echo '?')"
  note "$drill: root $root; the steps run inside $wrapper"
  local units_before entries_before floor_before live_before units_after units_read entries_after floor_after live_after left code bad=0
  units_before=$(units) || { rmdir -- "$root"; fail "cannot read the live user units, so 'unchanged' cannot be checked: $(oneline "$units_before")"; }
  entries_before=$(entries "$core_dir")
  floor_before=$(entries "$floor_dir")
  live_before=$(live_floor)
  local args=(--inner "$root")
  if [ -n "$transcript" ]; then args+=(--transcript "$transcript"); fi
  set +e
  "$repo/scripts/with-node" "$wrapper" -- "$self" "${args[@]}"
  code=$?
  set -e
  note ""
  note "== $drill outer: after runtime-test (the steps exited $code)"
  left=$(marked "$root" | tr '\n' ' ')
  units_read=1; units_after=$(units) || units_read=0
  entries_after=$(entries "$core_dir")
  floor_after=$(entries "$floor_dir")
  live_after=$(live_floor)
  if [ -n "$left" ]; then note "LEAK: processes of the test tree still run on the host: $left"; bad=1; else note "ok: no process on the host carries $MARK=$root"; fi
  if [ "$units_read" = 0 ]; then note "FAIL: cannot read the live user units, so 'unchanged' cannot be checked after the run: $(oneline "$units_after")"; bad=1
  elif [ "$units_after" = "$units_before" ]; then note "ok: the live user units (hc-*, dshd*, herdr*) are identical before and after"; else
    note "CHANGED: the live user units differ:"; note "$(diff <(printf '%s\n' "$units_before") <(printf '%s\n' "$units_after") || true)"; bad=1; fi
  if [ "$entries_after" = "$entries_before" ]; then note "ok: the real $core_dir entries are identical before and after"; else
    note "CHANGED: the real $core_dir entries differ:"; note "$(diff <(printf '%s\n' "$entries_before") <(printf '%s\n' "$entries_after") || true)"; bad=1; fi
  if [ "$live_after" != "$live_before" ]; then
    note "note: the live factory-floor.service main pid went ${live_before:-none} -> ${live_after:-none} during the drill (restarted outside it), so $floor_dir was not compared"
  elif [ "$floor_after" = "$floor_before" ]; then note "ok: the real $floor_dir entries are identical before and after (live floor pid ${live_after:-none})"; else
    note "CHANGED: the real $floor_dir entries differ:"; note "$(diff <(printf '%s\n' "$floor_before") <(printf '%s\n' "$floor_after") || true)"; bad=1; fi
  if [ "$keep" = 0 ]; then rm -rf -- "$root"; else note "$drill: kept $root"; fi
  if [ "$code" = 0 ] && [ "$bad" = 0 ]; then note "DRILL OK: $drill"; exit 0; fi
  note "DRILL FAILED: $drill (steps $code, outer checks $bad)"
  [ "$code" = 0 ] && exit 1
  exit "$code"
}

# ---------------------------------------------------------------- inner: the helpers, inside runtime-test
drill_inner() {
  inside || fail "not inside ~/.local/bin/runtime-test (pid 1 is $(cat /proc/1/comm 2>/dev/null)); run the drill script or ./check-runtime"
  own_root=0
  if [ -z "$root" ]; then
    own_root=1
    root=$(mktemp -d /var/tmp/ff-drill-XXXXXX)
    chmod 0700 "$root"
    note "$drill: $(date -Is), root $root (inside runtime-test already: the outer host checks do not run)"
  fi
  local tool
  for tool in jq curl node; do command -v "$tool" >/dev/null || fail "$tool is not on PATH"; done
  node=$(readlink -f "$(command -v node)")
  hcbin=$(readlink -f "${FLOOR_TEST_HC_BIN:-/etc/profiles/per-user/$(id -un)/bin/herdr-core}")
  case "$hcbin" in "$HOME"/bin/*|"$HOME"/.local/share/herdr-core/*) fail "refusing the hand-installed hc at $hcbin" ;; esac
  fake_worker="$repo/packages/testkit/src/fake-worker.mjs"
  hcdir="$root/hc"
  floor="$root/floor"
  gates="$root/gates"
  mkdir -p "$hcdir"/{home,state,config/herdr-core,run} "$floor"/{state,config,work,home,cwd} "$gates"
  chmod 0700 "$hcdir/run" "$floor/state" "$floor/home"
  floor_log="$root/floor.log"
  : >"$floor_log"
  floor_pid=''
  floor_socket="$XDG_RUNTIME_DIR/agency-floor/floor.sock"
  # The core starts from a cleared environment; the marker rides along, so every process of the tree can be found.
  core_env=(PATH="$(dirname "$hcbin"):/run/current-system/sw/bin" HOME="$hcdir/home" LANG=C.UTF-8
    XDG_STATE_HOME="$hcdir/state" XDG_CONFIG_HOME="$hcdir/config" XDG_RUNTIME_DIR="$hcdir/run"
    HC_SESSION=e2e HC_SOCKET="$hcdir/run/hc.sock" HC_SETTLE_MS=0 "$MARK=$root")
  # The person at the floor: a cleared environment and the sandbox's own runtime dir (the floor's default control socket).
  person_env=(PATH="$PATH" HOME="$floor/home" LANG=C.UTF-8 XDG_RUNTIME_DIR="$XDG_RUNTIME_DIR")
  trap drill_finish EXIT
}

hc() { env -i "${core_env[@]}" "$hcbin" --json "$@"; }
agq() { env -i "${person_env[@]}" "$repo/bin/agency" "$@" 2>>"$root/agency.err"; }
# ag ARGS...: one verb, written to the transcript with its answer (cut to 700 characters); the answer also goes to stdout.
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
# exit_of ARGS...: the exit code of one logged verb (its answer goes to the transcript only).
exit_of() { local code=0; ag "$@" >/dev/null || code=$?; printf '%s' "$code"; }
# until_true DESC SECONDS FUNC ARGS...: poll FUNC every 200 ms until it succeeds.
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

drill_finish() {
  local code=$?
  set +e
  if [ -n "$floor_pid" ] && kill -0 "$floor_pid" 2>/dev/null; then kill -KILL "$floor_pid"; wait "$floor_pid" 2>/dev/null; fi
  if [ -S "$hcdir/run/hc.sock" ]; then hc server stop >/dev/null 2>&1; fi
  if [ -n "${transcript:-}" ] && [ -f "$floor_log" ]; then cp "$floor_log" "${transcript%.txt}-floor.log"; fi
  if [ "$code" != 0 ] && [ -f "$floor_log" ]; then
    note "-- the floor's last lines:"
    note "$(tail -60 "$floor_log" | sed 's/^/  /')"
  fi
  if [ "$own_root" = 1 ] && [ "$keep" = 0 ]; then rm -rf -- "$root"; fi
  exit "$code"
}

# ---------------------------------------------------------------- the core, the host, the floor
start_core() {
  local version started
  [ "${XDG_RUNTIME_DIR:-}" = "/run/user/$uid" ] || fail "XDG_RUNTIME_DIR is ${XDG_RUNTIME_DIR:-unset}, not the private /run/user/$uid"
  [ ! -e "/run/user/$uid/bus" ] || fail "/run/user/$uid/bus exists: this is the live runtime dir"
  [ ! -e "/run/user/$uid/systemd/private" ] || fail "/run/user/$uid/systemd/private exists: a user manager is reachable"
  [ ! -e "/run/user/$uid/herdr-core" ] || fail "/run/user/$uid/herdr-core exists inside the sandbox"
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
  [ "$(jq -r .version <<<"$started")" = 0.1.22 ] || fail "the private core is not 0.1.22"
  core_id=$(jq -r .core.id <<<"$started")
  core_pid=$(jq -r .pid <<<"$started")
  note "ok: pid 1 is bwrap, /run/user/$uid is the sandbox's own; private core $core_id (pid $core_pid), hc 0.1.22 at $hcdir/run/hc.sock"
}

write_host() {
  local base
  base=$(jq -n --arg cwd "$floor/cwd" --arg node "$node" --arg worker "$fake_worker" --arg agency "$repo/bin/agency" \
    --arg gated "$drills/gated-agency.sh" --arg gates "$gates" '{
    owner: {id: "tom", name: "Tom"},
    defaultRecipe: "fake",
    cwd: $cwd,
    passEnv: ["HOME", "PATH"],
    executor: {watchSeconds: 2, resumeDelaySeconds: 0},
    recipes: {
      fake: {harness: "fake", argv: [$node, $worker, "{brief}"], reportsStatus: true,
        env: {AGENCY_BIN: $agency, AGENCY_NODE: $node, FAKE_WORKER_STEP_MS: "400"},
        use_when: "a drill", caveat: "does no work: it reports with its summary marker"},
      gated: {harness: "fake", argv: [$node, $worker, "{brief}"], reportsStatus: true,
        env: {AGENCY_BIN: $gated, AGENCY_NODE: $node, DRILL_AGENCY: $agency, DRILL_GATES: $gates, FAKE_WORKER_STEP_MS: "200"},
        use_when: "a drill that decides when its worker reports", caveat: "its report waits for the drill to open the Ticket gate"}
    }}')
  jq -n --argjson base "$base" --argjson extra "$drill_floor_json" '$base * $extra' >"$floor/config/floor.jsonc"
  note "host: $floor/config/floor.jsonc: recipes $(jq -c '.recipes | keys' "$floor/config/floor.jsonc"), executor $(jq -c .executor "$floor/config/floor.jsonc")"
}

# start_floor: bin/agency-service as factory-floor.service runs it (FACTORY_FLOOR_* only, web on port 0, the core's
# HC_SOCKET), appending to the floor's log; waits for `agency status` with hc connected. Sets floor_pid, floor_id, web_port.
start_floor() {
  env -i PATH="$PATH" HOME="$floor/home" LANG=C.UTF-8 XDG_RUNTIME_DIR="$XDG_RUNTIME_DIR" "$MARK=$root" \
    FACTORY_FLOOR_STATE_DIR="$floor/state" FACTORY_FLOOR_CONFIG_DIR="$floor/config" FACTORY_FLOOR_WORK_DIR="$floor/work" \
    FACTORY_FLOOR_HOST=127.0.0.1 FACTORY_FLOOR_PORT=0 HC_SOCKET="$hcdir/run/hc.sock" \
    "$repo/bin/agency-service" ${floor_serve_args[@]+"${floor_serve_args[@]}"} >>"$floor_log" 2>&1 &
  floor_pid=$!
  note "\$ bin/agency-service &   (state $floor/state, web port 0, HC_SOCKET of the private core): pid $floor_pid"
  status_ready() { agq status --json >"$root/status.json" && jq -e '.hc.connected == true' "$root/status.json" >/dev/null; }
  until_true "agency status with hc connected" 60 status_ready
  if grep -q 'start_failed' "$floor_log"; then fail "a row failed to start: $(grep -m1 start_failed "$floor_log")"; fi
  [ "$(jq -r .hc.core "$root/status.json")" = "$core_id" ] || fail "the floor follows another core than $core_id"
  web_port=$(jq -r .web.port "$root/status.json")
  floor_id=$(agq whoami --json | jq -r .floor.id)
  [ -n "$floor_id" ] && [ "$floor_id" != null ] || fail "whoami names no floor id"
  note "ok: floor $floor_id (pid $floor_pid) follows core $core_id; web port $web_port; the CLI is its person"
}

# stop_floor: SIGTERM; the floor exits 0 and removes its control socket.
stop_floor() {
  local code pid=$floor_pid
  kill -TERM "$floor_pid"
  set +e
  wait "$floor_pid"
  code=$?
  set -e
  floor_pid=''
  [ "$code" = 0 ] || fail "the floor exited $code on SIGTERM"
  [ ! -e "$floor_socket" ] || fail "the control socket $floor_socket is still there"
  note "ok: the floor (pid $pid) exited 0 on SIGTERM and removed its control socket"
}

# drill_done: the floor stops clean, and nothing of the drill is left.
drill_done() {
  step "stop: SIGTERM ends the floor; the core stops; nothing of the test tree is left"
  local errors left gone_ok
  stop_floor
  errors=$(grep -c '\[E\]' "$floor_log" || true)
  [ "$errors" = 0 ] || fail "the floor logged $errors errors: $(grep -m3 '\[E\]' "$floor_log")"
  note "ok: the floor logged no error and $(grep -c '\[W\]' "$floor_log" || true) warning(s)"
  left=$(hc ls --all | jq -c '[.terminals[] | {address, name, state, reason}]')
  [ "$left" = '[]' ] || fail "terminals left on the private core: $left"
  note "\$ hc server stop   -> $(hc server stop | jq -c .)"
  gone_ok() { [ -z "$(marked "$root")" ]; }
  until_true "the end of every process of the test tree" 15 gone_ok
  note "ok: no terminal was left on the private core, and no process of the test tree is left in the sandbox"
  note "STEPS OK"
}

# ---------------------------------------------------------------- one Ticket's life
# ticket_on THREAD: the Ticket a rule opened on THREAD, as the event log records it (the accept's thread.subscribed row): one
# call, however many Tickets the floor holds. Sets ticket; false while there is none yet.
ticket_on() {
  ticket=$(agq view recent --limit 500 --json | jq -r --arg thread "$1" 'first(.rows[]
    | if type == "array" then {type: .[2], ticket: .[3], thread: .[4]} else . end
    | select(.type == "thread.subscribed" and .thread == $thread) | .ticket) // empty') && [ -n "$ticket" ]
}
# request TEXT RECIPE LABEL: a person says TEXT under RECIPE; a rule admits it, and the Ticket appears with no decision. LABEL
# only names the step in the transcript. Sets ticket.
request() {
  local text=$1 recipe=$2 label=$3 said trigger
  said=$(ag say "$text" --recipe "$recipe" --json)
  trigger=$(jq -r .trigger <<<"$said")
  until_true "the Ticket of $trigger" 40 ticket_on "$(jq -r .thread <<<"$said")"
  show && [ "$(jq -r '.ticket.origin.triggerIds[0]' "$root/show.json")" = "$trigger" ] || fail "Ticket $ticket is not the one $trigger asked for"
  note "ok: '$label' admitted by rule as Ticket $ticket under recipe $recipe (Trigger $trigger)"
}
# show [TICKET]: `agency ticket show --json` into $root/show.json.
show() { agq ticket show "${1:-$ticket}" --json >"$root/show.json"; }
# running K: the Ticket's K-th Assignment is its latest and its worker runs.
running_k() {
  show || return 1
  jq -e --argjson k "$1" '(.ticket.assignments | length) == $k and .binding.state == "running" and .binding.address != null' "$root/show.json" >/dev/null
}
# assignment_runs K: wait for the K-th Assignment's worker to run (named fl-…-<ticket12>-a<K>). Sets worker, address, assignment.
assignment_runs() {
  local k=${1:-1}
  until_true "a running Assignment $k of $ticket" 30 running_k "$k"
  worker=$(jq -r .binding.name "$root/show.json")
  address=$(jq -r .binding.address "$root/show.json")
  assignment=$(jq -r '.ticket.assignments[-1].id' "$root/show.json")
  # fl-<execution name>-a<k>, the execution name ending in the Ticket's 12-character id; past 32 characters the head is cut
  # and the id shortened to 8 (executor/names.ts).
  [[ "$worker" =~ ^fl-[a-z0-9._-]+-${ticket:0:8}[a-z0-9]{0,4}-a${k}$ ]] && [ "${#worker}" -le 32 ] \
    || fail "worker name '$worker' is not fl-<words>-<ticket ${ticket:0:12}>-a$k within 32 characters"
  [ "$(jq -r .binding.core "$root/show.json")" = "$core_id" ] || fail "the binding of $worker names another core"
  note "ok: Assignment $k ($assignment) runs as $worker at $address on core $core_id"
}
working() { agq ps --json >"$root/ps.json" && jq -e --arg w "$worker" 'any(.[]; .worker == $w and .hc.status == "working")' "$root/ps.json" >/dev/null; }
ended() { show && jq -e '.ticket.ended != null' "$root/show.json" >/dev/null; }
removed() { hc ls --all >"$root/terminals.json" && jq -e --arg a "$1" 'all(.terminals[]; .address != $a)' "$root/terminals.json" >/dev/null; }
# ticket_ends OUTCOME: the Ticket ends with OUTCOME and every terminal of its Assignments is removed from the core.
ticket_ends() {
  local outcome=$1 a
  until_true "the end of Ticket $ticket" 60 ended
  note "\$ agency ticket show $ticket --json   -> ended $(jq -c .ticket.ended "$root/show.json"), report $(jq -c '(.ticket.assignments[-1].report // {}) | {state, summary}' "$root/show.json")"
  [ "$(jq -r .ticket.ended.outcome "$root/show.json")" = "$outcome" ] || fail "Ticket $ticket ended $(jq -c .ticket.ended "$root/show.json"), not $outcome"
  for a in $(jq -r '.bindings[] | .address // empty' "$root/show.json"); do until_true "the removal of terminal $a" 30 removed "$a"; done
  show
  note "ok: Ticket $ticket $outcome; the terminals of its $(jq '.bindings | length' "$root/show.json") worker(s) are gone from the core"
}
# open_gate [TICKET]: the gated worker of TICKET may report now.
open_gate() { : >"$gates/${1:-$ticket}"; note "gate: opened for Ticket ${1:-$ticket}"; }
