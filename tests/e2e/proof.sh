#!/usr/bin/env bash
# tests/e2e/proof.sh: the whole floor end to end on a private hc core, driven only through the `agency` CLI, as a person
# would drive it (plan P2 F20).
#
#   tests/e2e/proof.sh [--transcript FILE] [--keep]
#
#   --transcript FILE  also write the transcript (every command, the answers that prove each step) to FILE, and the
#                      floor's own log beside it as <FILE without .txt>-floor.log. E2E_TRANSCRIPT=FILE does the same.
#   --keep             leave the test root (/var/tmp/ff-e2e-*) in place.
#
# Outside ~/.local/bin/runtime-test it first records the live user units (hc-*, dshd*, herdr*) and the entries of the real
# /run/user/<uid>/{herdr-core,agency-floor}, then runs itself inside the wrapper (through scripts/with-node), and afterwards
# checks that both are unchanged and that no process of the test tree is left on the host. Inside the wrapper (this re-run,
# or ./check-runtime through tests/e2e/proof.spec.ts) it runs the steps:
#   1. asserts the private runtime, starts a private herdr-core (the fleet 0.1.22) from a cleared environment, checks 0.1.22;
#   2. writes a host: floor.jsonc with the testkit fake worker as recipe `fake`, an agency root holding
#      .agency/intent/hello.md, and the profile patch that turns the intent Source on; starts bin/agency-service exactly as
#      factory-floor.service does (FACTORY_FLOOR_* only, web on port 0, the core's HC_SOCKET) and waits for `agency status`;
#   3. the Intent is admitted by rule, with no decision: a Ticket for it appears on its own, and `agency commands ls` lists no
#      eval command;
#   4. the Ticket's Assignment runs: one terminal on the private core carries the floor.* labels and an fl-… name, and
#      `agency ps` shows its worker working. Each such worker's text carries FAKE:hold, so it stays working until the proof
#      has seen all of that and releases it with `agency send <worker> … --if working`: no step races a worker's clock;
#   5. the fake worker runs the real `agency report ready …` with its launch token; the Ticket completes, the terminal is
#      removed, and `agency view recent` holds trigger.received … ticket.ended. Then the same for `agency say --recipe fake`,
#      admitted by rule; a person's closure (`agency ticket close --reason canceled`) of a worker that never reports; and the
#      one honest `agency status` screen, with no brain line;
#   6. `agency workflow start tests/e2e/fixture-3.workflow.js --recipe fake`: three node Tickets and never a candidate,
#      the run completed with each node's reply carried into the next wave, and no `tokens` of 0 in its journal;
#   6b. a scoped file dropped in a second agency's Intent folder (home/design/.agency/intent) while the floor runs becomes a
#      Ticket by rule, and its worker starts in that agency's folder labelled floor.agency=design; beside it, an Intent with no
#      "Done means" section and a scoped file outside the Intent folder make nothing. Steps 4 and 5b check the agency and the
#      folder of the Intent of the agency `agency` and of a request of the master agency;
#   6b2. a scoped file in the master agency's Intent folder (the home folder) becomes a Ticket of the agency `master`, and its
#      worker starts in a folder of its own under the floor's work root, never in the home folder;
#   6c. the pull-request path, with tests/e2e/gh-stub.sh as gh (no network): a worker's ready report names pull request 7, the
#      Ticket follows it, the worker exits and the Ticket stays open, pull 7 turns merged, and the Ticket ends merged. 6d: the
#      plain path, a ready report with no number ends the Ticket completed (the Ticket of step 5b);
#   7. the panel, /healthz and /api/floor/overview answer on the port `agency status` reports;
#   8. SIGTERM ends the floor with 0 and removes its control socket; the core stops; no process of the test tree is left.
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
while [ "$#" -gt 0 ]; do
  case "$1" in
    --transcript) transcript="$2"; shift 2 ;;
    --keep) keep=1; shift ;;
    --inner) inner=1; root="$2"; shift 2 ;;
    -h|--help) sed -n '2,41p' "$self"; exit 0 ;;
    *) echo "proof: unknown argument $1 (try --help)" >&2; exit 2 ;;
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
  [ -x "$wrapper" ] || { echo "proof: $wrapper is missing; the proof never runs against the live runtime" >&2; exit 1; }
  units() { systemctl --user list-units 'hc-*' 'dshd*' 'herdr*' --all --no-legend --plain --no-pager 2>&1; }  # a failure is the caller's: an unreadable list is not an empty one
  entries() { find "/run/user/$uid/herdr-core" "/run/user/$uid/agency-floor" -maxdepth 1 -printf '%p %y %i %T@\n' 2>/dev/null | sort || true; }
  # The live floor (factory-floor.service) owns the real agency-floor/ entries: its manager may restart it while the proof
  # runs, which makes a new socket there. Its InvocationID and MainPID say whether that happened.
  live_floor() { systemctl --user show factory-floor.service -p InvocationID -p MainPID 2>/dev/null | sort | paste -sd' ' || true; }
  # Whether the live floor's own process (MainPID $1) listens on the real control socket.
  live_listens() { [ "${1:-0}" != 0 ] && ss -xlpn 2>/dev/null | grep -F " /run/user/$uid/agency-floor/floor.sock " | grep -qF "pid=$1,"; }
  root=$(mktemp -d /var/tmp/ff-e2e-XXXXXX)
  chmod 0700 "$root"
  if [ -n "$transcript" ]; then : >"$transcript"; fi
  note "proof: $(date -Is) on $(hostname), checkout $repo at $(git -C "$repo" rev-parse --short HEAD 2>/dev/null || echo '?')"
  note "proof: root $root; the steps run inside $wrapper"
  units_before=$(units) || { rmdir -- "$root"; fail "cannot read the live user units, so 'unchanged' cannot be checked: $(oneline "$units_before")"; }
  entries_before=$(entries)
  live_before=$(live_floor)
  note "proof: live user units before (hc-*, dshd*, herdr*):"
  note "$(printf '%s\n' "$units_before" | sed 's/^/  /')"
  note "proof: entries of the real /run/user/$uid/{herdr-core,agency-floor} before:"
  note "$(printf '%s\n' "$entries_before" | sed 's/^/  /')"
  args=(--inner "$root")
  if [ -n "$transcript" ]; then args+=(--transcript "$transcript"); fi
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
    note "  during the proof ($live_before -> $live_after), whose MainPID $live_pid listens on the new socket:"
    note "$(diff <(printf '%s\n' "$entries_before") <(printf '%s\n' "$entries_after") | sed 's/^/  /' || true)"
  else
    note "CHANGED: the real /run/user/$uid entries differ:"; note "$(diff <(printf '%s\n' "$entries_before") <(printf '%s\n' "$entries_after") || true)"; bad=1; fi
  if [ "$keep" = 0 ]; then rm -rf -- "$root"; else note "proof: kept $root"; fi
  if [ "$code" = 0 ] && [ "$bad" = 0 ]; then note "PROOF OK"; exit 0; fi
  note "PROOF FAILED (steps $code, outer checks $bad)"
  [ "$code" = 0 ] && exit 1
  exit "$code"
fi

# ---------------------------------------------------------------- inner: the steps, inside runtime-test
inside || fail "not inside ~/.local/bin/runtime-test (pid 1 is $(cat /proc/1/comm 2>/dev/null)); run tests/e2e/proof.sh or ./check-runtime"
own_root=0
if [ -z "$root" ]; then
  own_root=1
  root=$(mktemp -d /var/tmp/ff-e2e-XXXXXX)
  chmod 0700 "$root"
  note "proof: $(date -Is), root $root (inside runtime-test already: the outer host checks do not run)"
fi
for tool in jq curl node; do command -v "$tool" >/dev/null || fail "$tool is not on PATH"; done
node=$(readlink -f "$(command -v node)")
hcbin=$(readlink -f "${FLOOR_TEST_HC_BIN:-/etc/profiles/per-user/$(id -un)/bin/herdr-core}")
case "$hcbin" in "$HOME"/bin/*|"$HOME"/.local/share/herdr-core/*) fail "refusing the hand-installed hc at $hcbin" ;; esac
fake_worker="$repo/packages/testkit/src/fake-worker.mjs"
fixture="$repo/tests/e2e/fixture-3.workflow.js"

hcdir="$root/hc"
floor="$root/floor"
mkdir -p "$hcdir"/{home,state,config/herdr-core,run} "$floor"/{state,config,work/profiles/floor,home,cwd,home/agency/.agency/intent,gh}
# The default profile has no web bundle: this run reads the panel, so its profile lists the web bundle itself.
printf '%s\n' '{"private":true,"type":"module","agency":{"profile":{"bundles":["@agency/bundle-core","@factory-floor/bundle-base","@factory-floor/bundle-web"]}}}' >"$floor/work/profiles/floor/package.json"
chmod 0700 "$hcdir/run" "$floor/state" "$floor/home"
floor_log="$root/floor.log"
floor_pid=''
floor_socket="$XDG_RUNTIME_DIR/agency-floor/floor.sock"

# The core starts from a cleared environment: nothing of this shell (no SSH markers, no tokens, no HC_* of a live session)
# reaches it or the terminals it starts. The marker rides along, so every process of the tree can be found afterwards.
core_env=(PATH="$(dirname "$hcbin"):/run/current-system/sw/bin" HOME="$hcdir/home" LANG=C.UTF-8
  XDG_STATE_HOME="$hcdir/state" XDG_CONFIG_HOME="$hcdir/config" XDG_RUNTIME_DIR="$hcdir/run"
  HC_SESSION=e2e HC_SOCKET="$hcdir/run/hc.sock" HC_SETTLE_MS=0 "$MARK=$root")
hc() { env -i "${core_env[@]}" "$hcbin" --json "$@"; }
# The person at the floor: a cleared environment, the sandbox's private runtime dir, so the CLI finds the floor's default
# control socket there (as `agency` does in a shell of your own), and no HC_TERMINAL_ID or token file, so the floor takes it as its person.
person_env=(PATH="$PATH" HOME="$floor/home" LANG=C.UTF-8 XDG_RUNTIME_DIR="$XDG_RUNTIME_DIR")
agq() { env -i "${person_env[@]}" "$repo/bin/agency" "$@" 2>>"$root/agency.err"; }
# ag ARGS...: one verb, written to the transcript with its answer (cut to 40 lines); the answer also goes to stdout.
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

finish() {
  local code=$?
  set +e
  if [ -n "$floor_pid" ] && kill -0 "$floor_pid" 2>/dev/null; then kill -KILL "$floor_pid"; wait "$floor_pid" 2>/dev/null; fi
  if [ -S "$hcdir/run/hc.sock" ]; then hc server stop >/dev/null 2>&1; fi
  if [ -n "$transcript" ] && [ -f "$floor_log" ]; then cp "$floor_log" "${transcript%.txt}-floor.log"; fi
  if [ "$code" != 0 ] && [ -f "$floor_log" ]; then
    note "-- the floor's last lines:"
    note "$(tail -60 "$floor_log" | sed 's/^/  /')"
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
note "  $started"
[ "$(jq -r .version <<<"$started")" = 0.1.22 ] || fail "the private core is not 0.1.22"
core_id=$(jq -r .core.id <<<"$started")
note "ok: private core $core_id, hc $(jq -r .version <<<"$started"), binary $hcbin"

# ---------------------------------------------------------------- 2. host, profile, Intent, floor
note ""
note "== step 2: a host, an Intent, the profile patch, and bin/agency-service"
cat >"$floor/config/floor.jsonc" <<JSON
// floor.jsonc of the e2e proof: the testkit fake worker as the only recipe.
{
  "owner": { "id": "tom", "name": "Tom" },
  "defaultRecipe": "fake",
  "cwd": "$floor/cwd",
  "passEnv": ["HOME", "PATH"],
  "executor": { "watchSeconds": 2, "resumeDelaySeconds": 0 },
  "recipes": {
    "fake": {
      "harness": "fake",
      "argv": ["$node", "$fake_worker", "{brief}"],
      "reportsStatus": true,
      "env": { "AGENCY_BIN": "$repo/bin/agency", "AGENCY_NODE": "$node", "FAKE_WORKER_STEP_MS": "1500" },
      "use_when": "the end-to-end proof",
      "caveat": "does no work: it reports ready with its summary marker"
    },
    "pr": {
      "harness": "fake",
      "argv": ["$node", "$fake_worker", "{brief}"],
      "reportsStatus": true,
      "env": { "AGENCY_BIN": "$repo/bin/agency", "AGENCY_NODE": "$node", "FAKE_WORKER_STEP_MS": "1500",
        "FAKE_WORKER_REPORT": "[\"report\",\"{state}\",\"{summary}\",\"--pr\",\"7\"]" },
      "use_when": "the end-to-end proof's pull-request path",
      "caveat": "does no work: it reports ready and names pull request 7"
    }
  }
}
JSON
cat >"$floor/work/profiles/floor/cordis.patch.yml" <<YAML
# The proof's layer over bundle-base and bundle-web: the intent Source reads every agency the core finds under the test's own
# home (one, `agency`), polling fast. The orchestrator row is the default: rules admit every request, and the proof names
# nothing that would put an agent or a person in front of one.
- id: source-intent
  disabled: false
  config:
    pollSeconds: 2
# The GitHub Source, for the pull-request path (step 6c): the repository is made up, and \`gh\` is tests/e2e/gh-stub.sh, so
# nothing reaches the network.
- id: source-github
  disabled: false
  config:
    repository: proof/repo
    cli: $floor/gh/gh
YAML
cat >"$floor/home/agency/.agency/intent/hello.md" <<'MD'
# Say hello

Write one hello line, and nothing else.
FAKE:hold until the proof has seen this worker working

## Done means

One hello line is written.
MD
# The floor runs the stub where it would run gh; the proof says what GitHub holds with `$gh/gh stub-pull`.
gh=$floor/gh
install -m 0755 "$repo/tests/e2e/gh-stub.sh" "$gh/gh"
note "gh stub: $gh/gh, a copy of tests/e2e/gh-stub.sh (no network; every call is logged to $gh/calls.log)"
note "host: $floor/config/floor.jsonc (recipe fake = node $fake_worker {brief}; AGENCY_BIN=$repo/bin/agency)"
note "profile patch: $floor/work/profiles/floor/cordis.patch.yml (source-intent on, reads the agencies the core finds under $floor/home, every 2 s; the orchestrator row is the default)"
note "intent: $floor/home/agency/.agency/intent/hello.md"
env -i PATH="$PATH" HOME="$floor/home" LANG=C.UTF-8 XDG_RUNTIME_DIR="$XDG_RUNTIME_DIR" "$MARK=$root" \
  FACTORY_FLOOR_STATE_DIR="$floor/state" FACTORY_FLOOR_CONFIG_DIR="$floor/config" FACTORY_FLOOR_WORK_DIR="$floor/work" \
  FACTORY_FLOOR_HOST=127.0.0.1 FACTORY_FLOOR_PORT=0 HC_SOCKET="$hcdir/run/hc.sock" \
  "$repo/bin/agency-service" >"$floor_log" 2>&1 &
floor_pid=$!
note "\$ bin/agency-service &   (FACTORY_FLOOR_{STATE,CONFIG,WORK}_DIR under $floor, FACTORY_FLOOR_PORT=0, HC_SOCKET of the private core): pid $floor_pid"
status_ready() { agq status --json >"$root/status.json" && jq -e '.hc.connected == true' "$root/status.json" >/dev/null; }
until_true "agency status with hc connected" 60 status_ready
ready=$(grep -m1 -o 'agency: serving profile floor ([0-9]* rows* active[^)]*)' "$floor_log" || true)
note "floor: ${ready:-no ready line}"
if grep -q 'start_failed' "$floor_log"; then fail "a row failed to start: $(grep -m1 start_failed "$floor_log")"; fi
status=$(ag status --json)
[ "$(jq -r .hc.version <<<"$status")" = 0.1.22 ] || fail "status.hc.version is not 0.1.22"
[ "$(jq -r .hc.core <<<"$status")" = "$core_id" ] || fail "the floor follows another core than $core_id"
web_port=$(jq -r .web.port <<<"$status")
[[ "$web_port" =~ ^[0-9]+$ ]] && [ "$web_port" != 3082 ] || fail "web.port is '$web_port'"
floor_id=$(ag whoami --json | jq -r .floor.id)
[ -n "$floor_id" ] && [ "$floor_id" != null ] || fail "whoami names no floor id"
[ "$(agq whoami --json | jq -r .role)" = person ] || fail "the CLI is not the floor's person here"
[ -S "$floor_socket" ] || fail "no control socket at $floor_socket"
# R22: the worker-only socket the floor hands its workers listens beside it.
[ -S "${floor_socket%.sock}.worker.sock" ] || fail "no worker-only socket at ${floor_socket%.sock}.worker.sock"
rows_on=$(env -i "${person_env[@]}" AGENCY_FLOOR_HOME="$floor/work" "$repo/bin/agency" --dump-config --profile floor \
  | jq -r '[.[] | select(.disabled != true) | .id] | join(" ")')
note "\$ agency --dump-config --profile floor   -> rows on: $rows_on"
[[ " $rows_on " == *" source-intent "* && " $rows_on " == *" web "* ]] || fail "the served profile does not have source-intent and web on"
note "ok: floor $floor_id follows core $core_id (hc 0.1.22); control socket $floor_socket; web port $web_port; the CLI is the person"
# One program, one socket: the core's commands and the floor's verbs answer from the same process on the same socket.
commands_ls=$(ag commands ls --json)
jq -e '[.rows[][0]] as $names | all(["commands.ls", "agencies.ls", "ticket.ls", "recipe.check", "events.watch", "status"][]; . as $n | $names | index($n) != null)' <<<"$commands_ls" >/dev/null \
  || fail "commands ls does not list both the core's commands and the floor's verbs"
tree_ids=$(ag tree --json | jq -r '[.rows[] | select(.[3] == "active") | .[0]] | join(" ")')
[[ " $tree_ids " == *" commands-socket "* && " $tree_ids " == *" control "* && " $tree_ids " == *" orchestrator "* ]] || fail "tree does not show the core's commands-socket with the floor's control and orchestrator: $tree_ids"
[ "$(jq -r '[.rows[][0]] | map(select(. == "logger" or . == "timer")) | length' < <(ag tree --json))" = 2 ] || fail "logger and timer are not one row each"
ag recipe check --json >/dev/null
ag ticket ls --json >/dev/null
note "ok: agency status, commands ls, tree, recipe check and ticket ls answered by one process on $floor_socket"

# ---------------------------------------------------------------- 3..5. one Ticket's whole life
# A request is admitted by rule: nothing is decided, so the Ticket of a Thread just appears. ticket_on THREAD_REGEX finds the
# Ticket a rule opened on the Thread the jq regex matches, as the event log records it (the accept's thread.subscribed row),
# in one call; sets ticket.
ticket_on() {
  ticket=$(agq view recent --limit 500 --json | jq -r --arg want "$1" 'first(.rows[]
    | if type == "array" then {type: .[2], ticket: .[3], thread: .[4]} else . end
    | select(.type == "thread.subscribed" and ((.thread // "") | test($want))) | .ticket) // empty') && [ -n "$ticket" ]
}
running() { agq ticket show "$ticket" --json >"$root/show.json" && jq -e '.binding.state == "running" or (.ticket.ended != null)' "$root/show.json" >/dev/null; }
working() { agq ps --json >"$root/ps.json" && jq -e --arg w "$worker" 'any(.[]; .worker == $w and .hc.status == "working")' "$root/ps.json" >/dev/null; }
ended() { agq ticket show "$ticket" --json >"$root/show.json" && jq -e '.ticket.ended != null' "$root/show.json" >/dev/null; }
removed() { hc ls --all >"$root/terminals.json" && jq -e --arg a "$address" 'all(.terminals[]; .address != $a)' "$root/terminals.json" >/dev/null; }

# A request that names no agency belongs to the master agency, and its worker starts in an execution directory the floor makes
# under its state directory (state/work/<ticket name>); an Intent's worker starts in its agency's own folder, except the master agency's, whose root is the home folder.
master_cwd="$floor/state/work/*"
# assignment_runs AGENCY CWD_GLOB [RECIPE]: the Ticket's worker runs under RECIPE (default fake) as one hc terminal of the
# agency AGENCY, started in a folder CWD_GLOB matches; then the proof releases it. Sets worker and address.
assignment_runs() {
  local agency=$1 want_cwd=$2 recipe=${3:-fake}
  until_true "a running Assignment of $ticket" 30 running
  jq -e '.ticket.ended == null' "$root/show.json" >/dev/null || fail "Ticket $ticket ended before its worker ran: $(jq -c .ticket.ended "$root/show.json")"
  worker=$(jq -r .binding.name "$root/show.json")
  address=$(jq -r .binding.address "$root/show.json")
  local assignment
  assignment=$(jq -r '.ticket.assignments[-1].id' "$root/show.json")
  note "\$ agency ticket show $ticket --json   -> binding $(jq -c '.binding | {state, name, address, recipe, core}' "$root/show.json")"
  [[ "$worker" =~ ^fl-[a-z0-9-]+-${ticket:0:8}[a-z0-9]*-a1$ ]] && [ "${#worker}" -le 32 ] || fail "worker name '$worker' is not fl-<words>-<the start of ${ticket}>-a1 within 32 characters"
  [ "$(jq -r .binding.core "$root/show.json")" = "$core_id" ] || fail "the binding names another core"
  # The worker holds in its working step (FAKE:hold) until the release below.
  until_true "agency ps showing $worker working" 20 working
  note "\$ agency ps --json   -> $(jq -c --arg w "$worker" '.[] | select(.worker == $w) | {worker, address, recipe, ticket, state, hc}' "$root/ps.json")"
  note "ok: agency ps shows $worker working"
  # hc's own view: exactly one terminal carries this Ticket's label, with the floor's labels and name.
  local listed labels
  listed=$(hc ls --all --label "floor.ticket=$ticket")
  note "\$ hc ls --all --label floor.ticket=$ticket   -> $(jq -c '[.terminals[] | {address, name, state}]' <<<"$listed")"
  [ "$(jq -r '[.terminals[].address] | join(" ")' <<<"$listed")" = "$address" ] \
    || fail "the private core does not list exactly the terminal $address under floor.ticket=$ticket"
  labels=$(hc get "$address" | jq -c '{name, state, labels}')
  note "\$ hc get $address   -> $labels"
  jq -e --arg id "$floor_id" --arg t "$ticket" --arg a "$assignment" --arg w "$worker" --arg r "$recipe" '
    .name == $w and .labels["floor.id"] == $id and .labels["floor.ticket"] == $t and .labels["floor.assignment"] == $a
    and .labels["floor.recipe"] == $r and .labels["floor.worker"] == $w and .labels["floor.role"] == "worker"' <<<"$labels" >/dev/null \
    || fail "the terminal's labels or name are not the floor's"
  note "ok: one terminal $address on core $core_id, named $worker, labelled floor.id floor.ticket floor.assignment floor.recipe floor.worker floor.role"
  # The agency of the Ticket: the worker starts in that agency's folder and carries its id in the floor.agency label.
  jq -e --arg ag "$agency" '.labels["floor.agency"] == $ag' <<<"$labels" >/dev/null \
    || fail "the terminal's floor.agency label is not $agency: $labels"
  [ "$(jq -r .ticket.agency "$root/show.json")" = "$agency" ] || fail "the Ticket's agency is $(jq -r .ticket.agency "$root/show.json"), not $agency"
  local bound started
  bound=$(jq -r .binding.cwd "$root/show.json")
  started=$(hc get "$address" | jq -r .cwd)
  # shellcheck disable=SC2053 # want_cwd is a glob
  [[ "$bound" == $want_cwd ]] || fail "the worker's binding starts in $bound, not $want_cwd"
  [ "$started" = "$bound" ] || fail "the terminal on the core started in $started, not the binding's $bound"
  note "ok: agency $agency: the Ticket records it, the terminal is labelled floor.agency=$agency, and the worker started in $bound (binding and core agree)"
  # The worker holds (FAKE:hold) until it is typed one line, so everything above was seen while it ran; the floor types the
  # release only while hc shows it working. From here the worker reports on its own.
  local sent
  sent=$(ag send "$worker" 'the proof has seen you working: report' --if working --json) || fail "agency send --if working to $worker failed"
  jq -e --arg w "$worker" --arg a "$address" '.worker == $w and .address == $a and .status == "working"' <<<"$sent" >/dev/null \
    || fail "agency send did not type into $worker while it showed working: $sent"
  note "ok: agency send typed the release into $worker while hc showed it working"
}

# ticket_ends OUTCOME [SECONDS]: the Ticket ends with OUTCOME within SECONDS (default 60), and its terminal goes.
ticket_ends() {
  local outcome=$1
  until_true "the end of Ticket $ticket" "${2:-60}" ended
  note "\$ agency ticket show $ticket --json   -> ended $(jq -c .ticket.ended "$root/show.json"), report $(jq -c '.ticket.assignments[-1].report | {state, summary}' "$root/show.json")"
  [ "$(jq -r .ticket.ended.outcome "$root/show.json")" = "$outcome" ] || fail "Ticket $ticket ended $(jq -c .ticket.ended "$root/show.json"), not $outcome"
  until_true "the removal of terminal $address" 30 removed
  note "ok: Ticket $ticket $outcome; terminal $address is gone from the private core"
}

note ""
note "== step 3: the Intent is admitted by rule: no decision, a Ticket on its own"
until_true "the Ticket of the Intent" 40 ticket_on '^intent:.+:hello$'
ag ticket show "$ticket" >/dev/null
agq ticket show "$ticket" --json >"$root/show.json"
jq -e '.ticket.origin.triggerIds[0] | startswith("intent:")' "$root/show.json" >/dev/null || fail "Ticket $ticket is not the Intent's: $(jq -c .ticket.origin "$root/show.json")"
[ "$(jq -r '.ticket.mandate.strength' "$root/show.json")" = explicit ] || fail "the Intent's Ticket is not explicit: $(jq -c '.ticket.mandate' "$root/show.json")"
[ "$(jq -r '.ticket.title' "$root/show.json")" = 'Say hello' ] || fail "the Intent's Ticket is titled '$(jq -r .ticket.title "$root/show.json")', not by the Intent's heading"
agq view recent --limit 200 --json | jq -e '[.rows[] | if type == "array" then {type: .[2], thread: .[4]} else . end]
  | any(.[]; .type == "decision.recorded" and ((.thread // "") | startswith("intent:")))' >/dev/null || fail "view recent has no decision.recorded on the Intent's thread"
note "ok: Ticket $ticket for the Intent, titled by its heading, strength explicit, admitted with no person and no agent deciding it"
# The gate is gone from the table: no eval command, and a person who types one is told there is none.
commands_ls=$(ag commands ls --json)
jq -e '[.rows[][0]] | map(select(startswith("eval"))) | length == 0' <<<"$commands_ls" >/dev/null || fail "commands ls still lists an eval command: $(jq -c '[.rows[][0] | select(startswith("eval"))]' <<<"$commands_ls")"
code=0
agq eval ls >/dev/null 2>&1 || code=$?
[ "$code" != 0 ] || fail "agency eval ls answered: the eval commands are not gone"
note "ok: agency commands ls lists no eval command, and agency eval ls exits $code"

note ""
note "== step 4: the Assignment runs as an hc terminal, in its agency's folder"
assignment_runs agency "$floor/home/agency"
intent_ticket=$ticket intent_worker=$worker

note ""
note "== step 5: the fake worker reports through agency report; the Ticket completes"
ticket_ends completed
summary=$(jq -r '.ticket.assignments[-1].report | select(.state == "ready") | .summary' "$root/show.json")
[ "$summary" = 'fake worker finished' ] || fail "the ready report's summary is '$summary'"
ag view recent --limit 40 >/dev/null
view=$(agq view recent --limit 200 --json)
rows=$(jq -c '[.rows[] | if type == "array" then {seq: .[0], at: .[1], type: .[2], ticket: .[3], thread: .[4]} else . end]' <<<"$view")
jq -e '.[] | select(.type == "trigger.received" and ((.thread // "") | test("^intent:.+:hello$")))' <<<"$rows" >/dev/null || fail "view recent has no trigger.received on intent:hello"
jq -e --arg t "$ticket" '.[] | select(.type == "ticket.ended" and .ticket == $t)' <<<"$rows" >/dev/null || fail "view recent has no ticket.ended for $ticket"
note "ok: view recent, oldest first, for this Ticket's thread: $(jq -r --arg t "$ticket" '[.[] | select(((.thread // "") | test("^intent:.+:hello$")) or .ticket == $t)] | sort_by(.seq) | map(.type) | join(" -> ")' <<<"$rows")"

note ""
note "== step 5b: agency say --recipe fake, admitted by rule; the same life"
said=$(ag say 'write the second hello line. FAKE:hold until the proof has seen it working' --recipe fake --json)
say_trigger=$(jq -r .trigger <<<"$said")
until_true "the Ticket of the say" 40 ticket_on "^$(jq -r .thread <<<"$said")\$"
[ "$(agq ticket show "$ticket" --json | jq -r '.ticket.origin.triggerIds[0]')" = "$say_trigger" ] || fail "Ticket $ticket is not the say's"
note "ok: Ticket $ticket for Trigger $say_trigger, admitted by rule"
assignment_runs master "$master_cwd"
[ "$(jq -r .binding.recipe "$root/show.json")" = fake ] || fail "the say's Ticket does not run under recipe fake: $(jq -c .binding "$root/show.json")"
ticket_ends completed
say_ticket=$ticket

note ""
note "== step 5c: a person's closure of a worker that never reports"
said=$(ag say 'FAKE:silent hold this terminal until a person closes the Ticket' --json)
silent_trigger=$(jq -r .trigger <<<"$said")
until_true "the Ticket of the silent say" 40 ticket_on "^$(jq -r .thread <<<"$said")\$"
[ "$(agq ticket show "$ticket" --json | jq -r '.ticket.origin.triggerIds[0]')" = "$silent_trigger" ] || fail "Ticket $ticket is not the silent say's"
running_silent() { agq ticket show "$ticket" --json >"$root/show.json" && jq -e '.binding.state == "running"' "$root/show.json" >/dev/null; }
until_true "the silent worker running" 30 running_silent
address=$(jq -r .binding.address "$root/show.json")
worker=$(jq -r .binding.name "$root/show.json")
code=0
ag ticket close "$ticket" --json >/dev/null || code=$?
[ "$code" = 6 ] || fail "ticket close with no reason exited $code, not 6"
note "ok: ticket close with no reason is refused before the floor is asked (exit 6)"
ag ticket close "$ticket" --reason canceled --json >/dev/null
until_true "the end of Ticket $ticket" 30 ended
note "\$ agency ticket show $ticket --json   -> ended $(jq -c .ticket.ended "$root/show.json")"
[ "$(jq -r .ticket.ended.reason "$root/show.json")" = canceled ] || fail "the closed Ticket's reason is $(jq -c .ticket.ended "$root/show.json")"
until_true "the removal of terminal $address" 30 removed
note "ok: Ticket $ticket ended by the person ($(jq -c .ticket.ended "$root/show.json")); terminal $address of $worker is gone"
closed_ticket=$ticket

note ""
note "== step 5d: the one honest status screen"
screen=$(ag status)
grep -q '^state  *running$' <<<"$screen" || fail "the status screen does not say running"
grep -q "^hc  *connected, core $core_id" <<<"$screen" || fail "the status screen does not say hc is connected to $core_id"
grep -q 'intent ready' <<<"$screen" || fail "the status screen does not list the intent Source with its health"
grep -q '^tickets  *[0-9]* open$' <<<"$screen" || fail "the status screen has no Ticket count"
grep -q '^workers  *[0-9]* running$' <<<"$screen" || fail "the status screen has no worker count"
grep -q '^needs you' <<<"$screen" || fail "the status screen does not say what needs a person"
if grep -qi 'brain' <<<"$screen"; then fail "the status screen still has a brain line"; fi
agq status --json | jq -e 'has("brain") | not' >/dev/null || fail "status --json still has a brain"
note "ok: agency status is one screen: running, hc, the Sources that are on with their health, Tickets, workers, held launches, what needs a person; no brain"

# ---------------------------------------------------------------- 6. a workflow run
note ""
note "== step 6: a 3-node workflow run, its nodes admitted by their run"
started=$(ag workflow start "$fixture" --recipe fake --cwd "$floor/cwd" --args '{"tag":"e2e"}' --json)
run=$(jq -r .run_id <<<"$started")
[ -n "$run" ] && [ "$run" != null ] || fail "workflow start gave no run id"
run_settled() {
  agq workflow status "$run" --json >"$root/run.json" || return 1
  jq -e '(.runs // .) | (if type == "array" then .[0] else . end) | .state != null and .state != "running"' "$root/run.json" >/dev/null
}
until_true "the end of run $run" 90 run_settled
ag workflow status "$run" >/dev/null
runjson=$(jq -c '(.runs // .) | if type == "array" then .[0] else . end' "$root/run.json")
[ "$(jq -r .state <<<"$runjson")" = completed ] || fail "run $run ended $(jq -c '{state, error}' <<<"$runjson")"
nodes=$(jq -c '[.nodes[] | {label, state, ticket_id}]' <<<"$runjson")
[ "$(jq 'length' <<<"$nodes")" = 3 ] || fail "run $run has $(jq length <<<"$nodes") nodes, not 3"
for node_ticket in $(jq -r '.[].ticket_id' <<<"$nodes"); do
  [ "$(agq ticket show "$node_ticket" --json | jq -r .ticket.ended.outcome)" = completed ] || fail "node Ticket $node_ticket did not complete"
done
note "ok: run $run completed; nodes $nodes, each node Ticket completed, admitted by the run, none by a rule or a person"
# A worker whose report ended its Ticket keeps its terminal until its turn ends, at most the executor's stopGraceSeconds (5 s), then goes.
run_terminals_gone() { hc ls --all --label "floor.run=$run" >"$root/terminals.json" && jq -e '.terminals | length == 0' "$root/terminals.json" >/dev/null; }
until_true "the removal of the node terminals of run $run" 30 run_terminals_gone
note "ok: every node's terminal is gone from the private core"
# The event log: the core still opens an Eval record per node (eval.started), and the run's admission decides it at once
# (the node-admit effect, rule run-node); no candidate waits for anyone. Each node Ticket's Mandate says so.
view=$(agq view recent --limit 500 --json)
rows=$(jq -c '[.rows[] | if type == "array" then {seq: .[0], at: .[1], type: .[2], ticket: .[3], thread: .[4], run: .[5]} else . end]' <<<"$view")
node_evals=$(jq -c '[group_by(.thread)[] | select(.[0].thread // "" | startswith("workflow:")) | sort_by(.seq)
  | {thread: .[0].thread, started: (map(select(.type == "eval.started"))[0].at[11:]), decided: (map(select(.type == "decision.recorded"))[0].at[11:])}]' <<<"$rows")
note "node Evals (eval.started -> decision.recorded): $node_evals"
for node_ticket in $(jq -r '.[].ticket_id' <<<"$nodes"); do
  mandate=$(agq ticket show "$node_ticket" --json | jq -c '.ticket.mandate | {strength, basis: {source: .basis.source, row: .basis.row, via: .basis.via}}')
  jq -e '.basis.source == "workflow" and .basis.row == "run" and .basis.via == "admission"' <<<"$mandate" >/dev/null \
    || fail "node Ticket $node_ticket was not admitted by its run: $mandate"
done
note "ok: each node Ticket's Mandate is the run's admission: $mandate"
asked=$(jq -c '[.[] | select(.type == "eval.started" and ((.thread // "") | startswith("workflow:") | not)) | .thread]' <<<"$rows")
[ "$(jq length <<<"$asked")" = 3 ] || fail "the event log has eval.started on $asked outside the run, not the three requests"
note "ok: outside the run, Evals started only for the three requests: $asked"
trace=$(agq workflow trace "$run" --json)
printf '%s\n' "$trace" >"$root/trace.json"
zero=$(jq '[.. | objects | select(has("tokens") and .tokens == 0)] | length' <<<"$trace")
[ "$zero" = 0 ] || fail "the run's journal has $zero lines with tokens 0"
result=$(jq -c '[.. | objects | select(.type? == "result")] | map({key: (.key // .label), result})' <<<"$trace")
note "\$ agency workflow trace $run --json   -> results $result"
grep -q 'alpha-e2e' <<<"$trace" && grep -q 'beta-e2e' <<<"$trace" || fail "the first wave's replies are not in the journal"
jq -e '[.. | objects | select(.type? == "result") | .result | objects | select(.a1 == "alpha-e2e" and .a2 == "beta-e2e")] | length >= 1' <<<"$trace" >/dev/null \
  || fail "b1's structured reply does not carry the first wave's replies"
note "ok: the journal has no tokens of 0; a1=alpha-e2e and a2=beta-e2e reached b1, whose reply parsed under its schema"

# ---------------------------------------------------------------- 6b. an Intent in a second agency, dropped while the floor runs
note ""
note "== step 6b: a scoped file dropped in a second agency's Intent folder: a Ticket by rule, its worker in that agency's folder"
design=$floor/home/design
mkdir -p "$design/.agency/intent"
# Two files that are no scoped Intent, written first, so the read that finds the Intent has seen them too: one in the Intent
# folder that does not say what Done means, and one that does but lies in the agency's folder, outside its Intent folder.
printf '# A sketch\n\nNot scoped: it says nothing of when it is done.\n' >"$design/.agency/intent/sketch.md"
printf '# A plan\n\nOutside the Intent folder.\n\n## Done means\n\nNothing: this is no Intent.\n' >"$design/plan.md"
cat >"$design/.agency/intent/new-logo.md" <<'MD'
# New logo

Draw the new logo, and nothing else.
FAKE:hold until the proof has seen this worker working

## Done means

The logo is drawn.
MD
note "dropped: $design/.agency/intent/new-logo.md; beside it, the unscoped $design/.agency/intent/sketch.md and, outside the Intent folder, $design/plan.md"
until_true "the Ticket of the design Intent" 40 ticket_on '^intent:design:new-logo$'
agq ticket show "$ticket" --json >"$root/show.json"
jq -e '.ticket.origin.triggerIds[0] | startswith("intent:design:new-logo")' "$root/show.json" >/dev/null || fail "Ticket $ticket is not the design Intent's: $(jq -c .ticket.origin "$root/show.json")"
[ "$(jq -r '.ticket.mandate.strength' "$root/show.json")" = explicit ] || fail "the design Intent's Ticket is not explicit: $(jq -c '.ticket.mandate' "$root/show.json")"
[ "$(jq -r '.ticket.title' "$root/show.json")" = 'New logo' ] || fail "the design Intent's Ticket is titled '$(jq -r .ticket.title "$root/show.json")'"
agq view recent --limit 500 --json | jq -e '[.rows[] | if type == "array" then {type: .[2], thread: .[4]} else . end]
  | any(.[]; .type == "decision.recorded" and ((.thread // "") | startswith("intent:design:new-logo")))' >/dev/null || fail "view recent has no decision.recorded on the design Intent's thread"
note "ok: Ticket $ticket for the design Intent, titled by its heading, admitted with no person and no agent deciding it (no decision command was typed)"
assignment_runs design "$design"
design_ticket=$ticket
ticket_ends completed
# The other two files made nothing: no event is on any other Intent Thread of the agency, the agency has the one Ticket, and the
# intent Source's health names the sketch as not offered.
others=$(agq view recent --limit 500 --json | jq -c '[.rows[] | if type == "array" then {type: .[2], thread: .[4]} else . end
  | select((.thread // "") | startswith("intent:design:") and . != "intent:design:new-logo")]')
[ "$others" = '[]' ] || fail "another file of the agency design reached the floor: $others"
design_tickets=$(agq ticket ls --agency design --json | jq -c '[.[].id]')
[ "$design_tickets" = "[\"$design_ticket\"]" ] || fail "the agency design has the Tickets $design_tickets, not only $design_ticket"
intent_health=$(agq status --json | jq -r '.sources[] | select(.id == "intent") | .detail')
[[ "$intent_health" == *'not offered, no "Done means" section (design/sketch.md)'* ]] \
  || fail "the intent Source's health does not name design/sketch.md as not offered: $intent_health"
note "ok: the sketch without Done means and the plan outside the Intent folder made no Trigger and no Ticket; the intent Source says: $intent_health"

# ---------------------------------------------------------------- 6b2. an Intent in the master agency, whose root is the home folder
note ""
note "== step 6b2: a scoped file in the master agency's Intent folder (the home folder): its worker starts in a folder of its own, not in the home folder"
mkdir -p "$floor/home/.agency/intent"
cat >"$floor/home/.agency/intent/home-note.md" <<'MD'
# Home note

Write one note line, and nothing else.
FAKE:hold until the proof has seen this worker working

## Done means

One note line is written.
MD
note "dropped: $floor/home/.agency/intent/home-note.md (the home folder is the master agency's root)"
until_true "the Ticket of the master Intent" 40 ticket_on '^intent:master:home-note$'
agq ticket show "$ticket" --json >"$root/show.json"
[ "$(jq -r .ticket.agency "$root/show.json")" = master ] || fail "the master Intent's Ticket names the agency $(jq -r .ticket.agency "$root/show.json")"
# The worker is the master agency's, started in the Ticket's own folder under the floor's work root, never in the home folder;
# assignment_runs checks the label, the Ticket's agency and that the binding and hc's terminal agree on the folder.
assignment_runs master "$master_cwd"
[ "$(jq -r .binding.cwd "$root/show.json")" != "$floor/home" ] || fail "the master Intent's worker started in the home folder"
home_ticket=$ticket
ticket_ends completed
note "ok: the master agency's Intent became Ticket $home_ticket, whose worker started in $(jq -r .binding.cwd "$root/show.json"), not in $floor/home"

# ---------------------------------------------------------------- 6c. the pull-request path, with a stub gh
note ""
note "== step 6c: a ready report that names a pull request: the Ticket follows it past its worker's exit, and ends merged"
said=$(ag say 'open the proof pull request. FAKE:hold until the proof has seen it working' --recipe pr --json)
pr_trigger=$(jq -r .trigger <<<"$said")
until_true "the Ticket of the pull-request say" 40 ticket_on "^$(jq -r .thread <<<"$said")\$"
pr_ticket=$ticket
agq ticket show "$pr_ticket" --json >"$root/show.json"
[ "$(jq -r '.ticket.origin.triggerIds[0]' "$root/show.json")" = "$pr_trigger" ] || fail "Ticket $pr_ticket is not the pull-request say's"
# GitHub's side, before the worker runs: the pull request it will name, open, by the floor's account, on a branch whose last path
# segment is the Ticket's execution name (its worker's AGENCY_TICKET_NAME), which the Ticket has from its admission.
name=$(jq -r '.ticket.execution.name // empty' "$root/show.json")
[ -n "$name" ] || fail "Ticket $pr_ticket has no execution name to name its branch: $(jq -c .ticket.execution "$root/show.json")"
"$gh/gh" stub-pull 7 open "agent/$name" proof/repo
note "ok: Ticket $pr_ticket for Trigger $pr_trigger, admitted by rule, recipe pr; gh stub: pull 7 is open, by agent-bot, on agent/$name"
assignment_runs master "$master_cwd" pr
follows_pull() { agq ticket show "$pr_ticket" --json >"$root/show.json" && jq -e '.ticket.ended == null and any(.ticket.follows[]?; .thread == "github:7" and .own == true and .closed == null)' "$root/show.json" >/dev/null; }
until_true "Ticket $pr_ticket following pull request 7" 40 follows_pull
jq -e '.ticket.assignments[-1].report.state == "ready"' "$root/show.json" >/dev/null || fail "the report is not ready: $(jq -c '.ticket.assignments[-1].report' "$root/show.json")"
grep -qx 'api repos/proof/repo/pulls/7' "$gh/calls.log" || fail "the floor never asked the stub gh for pull 7 of proof/repo: $(cat "$gh/calls.log")"
note "ok: the worker reported ready with pull request 7, which the floor read from the stub; Ticket $pr_ticket follows github:7, not ended: $(jq -c '{follows: .ticket.follows, report: (.ticket.assignments[-1].report | {state, summary})}' "$root/show.json")"
# A harness may exit once its turn is done. Its ready report handed the work to the pull request, so the exit is no failure: the
# Ticket stays open on its follow until the pull request ends. The program hc started for the terminal ends with 0 on SIGTERM.
pid=$(hc get "$address" | jq -r '.pid // empty')
[[ "$pid" =~ ^[0-9]+$ ]] && tr '\0' ' ' <"/proc/$pid/cmdline" | grep -qF "$fake_worker" \
  || fail "hc names no fake worker program for $address (pid '$pid')"
kill -TERM "$pid"
note "\$ kill -TERM $pid   (the program of $worker, as hc names it: its harness leaves after its turn)"
exited() { agq ticket show "$pr_ticket" --json >"$root/show.json" && jq -e '.binding.state == "ended"' "$root/show.json" >/dev/null; }
until_true "the exit of $worker" 30 exited
jq -e '.ticket.ended == null and .ticket.assignments[-1].report.state == "ready" and any(.ticket.follows[]?; .thread == "github:7" and .closed == null)' "$root/show.json" >/dev/null \
  || fail "Ticket $pr_ticket did not stay open on pull request 7 once its worker exited: $(jq -c '{ended: .ticket.ended, follows: .ticket.follows, report: .ticket.assignments[-1].report, end: .binding.ended}' "$root/show.json")"
note "ok: $worker exited ($(jq -c '.binding.ended | {verdict, exitCode}' "$root/show.json")); Ticket $pr_ticket is still open, its report ready, following github:7"
# Merging: GitHub's answer for pull 7 changes; the Source's next poll (at least 60 s apart) reads it and the Ticket ends merged.
"$gh/gh" stub-pull 7 merged
note "gh stub: pull 7 is merged; waiting for the GitHub Source's next poll (every 60 s at the least)"
ticket_ends merged 150
jq -e '(.ticket.follows // []) | any(.thread == "github:7" and .closed.outcome == "merged")' "$root/show.json" >/dev/null || fail "the Ticket's follow of pull 7 is not closed as merged: $(jq -c .ticket.follows "$root/show.json")"
note "ok: pull request 7 merged and Ticket $pr_ticket ended merged: $(jq -c '{ended: .ticket.ended, follows: .ticket.follows}' "$root/show.json")"

# ---------------------------------------------------------------- 6d. the plain path: no pull request
note ""
note "== step 6d: the plain path: a ready report with no pull request number ends the Ticket completed"
agq ticket show "$say_ticket" --json >"$root/show.json"
jq -e '.ticket.ended.outcome == "completed" and ((.ticket.follows // []) | length == 0) and (.ticket.assignments[-1].report | .state == "ready")' "$root/show.json" >/dev/null \
  || fail "the say Ticket $say_ticket (step 5b) did not end completed by a ready report with no follow: $(jq -c '{ended: .ticket.ended, follows: .ticket.follows}' "$root/show.json")"
note "ok: Ticket $say_ticket (step 5b), whose worker reported ready with no pull request number, ended completed and follows nothing: $(jq -c '{ended: .ticket.ended, follows: .ticket.follows, report: (.ticket.assignments[-1].report | {state, summary})}' "$root/show.json")"

# ---------------------------------------------------------------- 7. the panel and the API
note ""
note "== step 7: the panel and the JSON API on port $web_port"
http() { curl -sS -o "$root/body" -w '%{http_code} %{content_type}' "http://127.0.0.1:$web_port$1"; }
got=$(http /healthz)
note "\$ curl http://127.0.0.1:$web_port/healthz   -> $got $(jq -c '{status, hc, workers}' "$root/body")"
[[ "$got" == 200\ application/json* ]] && [ "$(jq -r .status "$root/body")" = ok ] || fail "/healthz answered $got $(head -c 300 "$root/body")"
got=$(http /api/floor/overview)
note "\$ curl http://127.0.0.1:$web_port/api/floor/overview   -> $got keys $(jq -c 'keys' "$root/body"), overview keys $(jq -c '.overview | keys' "$root/body")"
[[ "$got" == 200\ application/json* ]] && jq -e '.overview != null' "$root/body" >/dev/null || fail "/api/floor/overview answered $got"
got=$(http /)
note "\$ curl http://127.0.0.1:$web_port/   -> $got, $(wc -c <"$root/body") bytes, title '$(grep -o '<title>[^<]*' "$root/body" | head -1 | sed 's/<title>//')'"
[[ "$got" == 200\ text/html* ]] && grep -q "$intent_ticket\|hello" "$root/body" || fail "the panel answered $got without the floor's Tickets"
note "ok: /healthz ok, /api/floor/overview, and the panel (HTML) answered"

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
[ ! -e "${floor_socket%.sock}.worker.sock" ] || fail "the worker-only socket ${floor_socket%.sock}.worker.sock is still there"
note "ok: the floor (pid $pid) exited 0 on SIGTERM and removed $floor_socket and ${floor_socket%.sock}.worker.sock"
errors=$(grep -c '\[E\]' "$floor_log" || true)
[ "$errors" = 0 ] || fail "the floor logged $errors errors: $(grep -m3 '\[E\]' "$floor_log")"
note "ok: the floor logged no error and $(grep -c '\[W\]' "$floor_log" || true) warning(s): $(grep '\[W\]' "$floor_log" | cut -c1-160 | sed 's/^/  /' | head -5)"
left=$(hc ls --all | jq -c '[.terminals[] | {address, name, state}]')
[ "$left" = '[]' ] || fail "terminals left on the private core: $left"
stopped=$(hc server stop)
note "\$ hc server stop   -> $stopped"
gone() { [ -z "$(marked "$root")" ]; }
until_true "the end of every process of the test tree" 15 gone
note "ok: the private core listed no terminal before it stopped, and no process of the test tree is left in the sandbox"
note ""
note "evidence: floor $floor_id on core $core_id; Intent Ticket $intent_ticket (worker $intent_worker), say Ticket $say_ticket, closed Ticket $closed_ticket, workflow run $run, design Intent Ticket $design_ticket, pull-request Ticket $pr_ticket"
note "STEPS OK"
if [ "$own_root" = 1 ]; then note "PROOF OK (inside runtime-test; the outer host checks ran only for tests/e2e/proof.sh run directly)"; fi
