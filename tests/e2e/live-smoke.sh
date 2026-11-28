#!/usr/bin/env bash
# tests/e2e/live-smoke.sh: one fake worker through a running floor and its hc core, seen on the core itself:
# say --recipe fake -> admitted by rule -> Ticket -> the worker's terminal, found by its floor.ticket label -> the
# worker reports -> Ticket completed -> its terminal goes. It replaces tools/floor-live-smoke.sh (D22), whose watcher
# filtered `herdr-core ls --json` by label: hc's ls rows carry no labels (cli/output.rs `short()`), so it never saw the
# terminal. This one asks the core with `ls --label floor.ticket=<id>` and reads each terminal with `get`.
#
#   tests/e2e/live-smoke.sh --socket PATH [--hc-socket PATH] [--recipe NAME] [--transcript FILE]
#       Drives the floor at PATH as its person (the live floor: /run/user/<uid>/agency-floor/floor.sock). herdr-core
#       reads the core the floor follows: HC_SOCKET from --hc-socket, else the caller's HC_SOCKET, else hc's default
#       ($XDG_RUNTIME_DIR/herdr-core). The floor needs the recipe (default `fake`, the testkit fake worker) and must not be
#       paused: a rule admits the smoke's request, and nobody decides it. It leaves one completed Ticket and no
#       terminal of its own; it never edits a config, pauses, restarts or stops the floor.
#   tests/e2e/live-smoke.sh --private [--transcript FILE] [--keep]
#       The same steps on a private core and floor of its own, inside ~/.local/bin/runtime-test, on the drills' harness
#       (tests/e2e/drills/lib.sh, sourced as a whole file), with the host checks around it. This is how it is tested.
#
#       It starts the floor's core and floor there, then runs this script by --socket against them: the live path.
#   --transcript FILE  every command with its answer is also appended to FILE (with --private, the floor's log beside it).
# It prints LIVE SMOKE OK and exits 0 when the Ticket completed, its terminal was seen on the core with the floor's labels
# and is gone; else LIVE SMOKE NOT OK and exit 1. Usage errors exit 2.
set -euo pipefail
self=$(readlink -f "$0")
here=$(dirname "$self")

private=0
args=()
for arg in "$@"; do
  case "$arg" in
    --private) private=1 ;;
    --inner) private=1; args+=("$arg") ;;
    *) args+=("$arg") ;;
  esac
done

if [ "$private" = 1 ]; then
  # shellcheck source=drills/lib.sh
  . "$here/drills/lib.sh"
  drill_init live-smoke "${args[@]}"
  start_core
  write_host
  # The default profile (bundle-core, bundle-base, bundle-chat) has no web bundle; the live floor serves its panel and step 1 reads /healthz, so this one is the default's with the web bundle added.
  mkdir -p "$floor/work/profiles/floor"
  printf '%s\n' '{"private":true,"type":"module","agency":{"profile":{"bundles":["@agency/bundle-core","@factory-floor/bundle-base","@factory-floor/bundle-chat","@factory-floor/bundle-web"]}}}' >"$floor/work/profiles/floor/package.json"
  start_floor
  # The smoke itself runs as it does on the live floor: this script, by --socket, against the private floor and core.
  step "the smoke, as on a live floor: live-smoke.sh --socket $floor_socket --hc-socket $hcdir/run/hc.sock"
  smoke=(--socket "$floor_socket" --hc-socket "$hcdir/run/hc.sock")
  if [ -n "${transcript:-}" ]; then smoke+=(--transcript "$transcript"); fi
  code=0
  env "$MARK=$root" "$self" "${smoke[@]}" || code=$?
  [ "$code" = 0 ] || fail "live-smoke.sh --socket exited $code"
  drill_done
  exit 0
else
  repo=$(cd "$here/../.." && pwd)
  socket=''
  hc_socket=${HC_SOCKET:-}
  recipe=fake
  transcript=''
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --socket) socket="$2"; shift 2 ;;
      --hc-socket) hc_socket="$2"; shift 2 ;;
      --recipe) recipe="$2"; shift 2 ;;
      --transcript) transcript="$2"; shift 2 ;;
      -h|--help) sed -n '2,/^set -euo/p' "$self" | sed '$d'; exit 0 ;;
      *) echo "live-smoke: unknown argument $1 (try --help)" >&2; exit 2 ;;
    esac
  done
  [ -n "$socket" ] || { echo 'live-smoke: name the floor: --socket PATH (or --private)' >&2; exit 2; }
  [ -S "$socket" ] || { echo "live-smoke: no socket at $socket" >&2; exit 2; }
  if [ -n "$transcript" ]; then mkdir -p "$(dirname "$transcript")"; transcript=$(readlink -f "$transcript"); fi
  for tool in jq curl; do command -v "$tool" >/dev/null || { echo "live-smoke: $tool is not on PATH" >&2; exit 1; }; done
  hcbin=$(readlink -f "${FLOOR_TEST_HC_BIN:-/etc/profiles/per-user/$(id -un)/bin/herdr-core}")
  root=$(mktemp -d "${TMPDIR:-/tmp}/ff-live-smoke-XXXXXX")
  trap 'rm -rf -- "$root"' EXIT
  floor_pid=''
  # Copied from tests/e2e/drills/lib.sh (never sourced in this mode): the log, the person, the poll, the Ticket of a Thread.
  note() {
    printf '%s\n' "$*" >&2
    if [ -n "$transcript" ]; then printf '%s\n' "$*" >>"$transcript"; fi
  }
  fail() { note "FAIL: $*"; note "LIVE SMOKE NOT OK"; exit 1; }
  step() { note ""; note "== live-smoke: $*"; }
  person_env=(PATH="$PATH" HOME="$HOME" LANG=C.UTF-8 XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}")
  hc_env=("${person_env[@]}")
  if [ -n "$hc_socket" ]; then hc_env+=(HC_SOCKET="$hc_socket"); fi
  if [ -n "${HC_SESSION:-}" ]; then hc_env+=(HC_SESSION="$HC_SESSION"); fi
  hc() { env -i "${hc_env[@]}" "$hcbin" --json "$@"; }
  agq() { env -i "${person_env[@]}" "$repo/bin/agency" --socket "$socket" "$@" 2>>"$root/agency.err"; }
  ag() {
    local out code=0 compact
    out=$(env -i "${person_env[@]}" "$repo/bin/agency" --socket "$socket" "$@" 2>"$root/ag.err") || code=$?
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
      sleep 0.2
    done
  }
  # The Ticket a rule opened on a Thread, from the event log in one call (a live floor holds many Tickets). Sets ticket.
  ticket_on() {
    ticket=$(agq view recent --limit 500 --json | jq -r --arg thread "$1" 'first(.rows[]
      | if type == "array" then {type: .[2], ticket: .[3], thread: .[4]} else . end
      | select(.type == "thread.subscribed" and .thread == $thread) | .ticket) // empty') && [ -n "$ticket" ]
  }
  hc_line="the core at ${hc_socket:-the hc default under XDG_RUNTIME_DIR=${XDG_RUNTIME_DIR:-}}"
  note "live-smoke: $(date -Is) on $(hostname), checkout $repo at $(git -C "$repo" rev-parse --short HEAD 2>/dev/null || echo '?'), floor at $socket"
fi

# ---------------------------------------------------------------- 1. the floor, its core and its panel
step "1. the floor answers, follows its core and serves its panel"
status=$(ag status --json) || fail "agency status failed"
[ "$(jq -r .hc.connected <<<"$status")" = true ] || fail "the floor is not connected to hc"
[ "$(jq -r .paused <<<"$status")" = false ] || fail "the floor is paused; the smoke does not resume a floor it did not pause"
core=$(jq -r .hc.core <<<"$status")
port=$(jq -r .web.port <<<"$status")
hc_core=$(hc ls | jq -r '.core.id // .core // empty' 2>/dev/null || true)
note "floor follows core $core; $hc_line answers ls${hc_core:+ as core $hc_core}"
health=$(curl -fsS -m 5 "http://127.0.0.1:$port/healthz") || fail "GET /healthz on port $port failed"
note "\$ curl http://127.0.0.1:$port/healthz"
note "  $(jq -c . <<<"$health" 2>/dev/null || printf '%s' "$health")"
agq recipe ls --json >"$root/recipes.json" || fail "agency recipe ls failed"
jq -e --arg r "$recipe" 'any(.[]; .name == $r)' "$root/recipes.json" >/dev/null || fail "the floor has no recipe $recipe"
note "ok: hc connected, not paused; panel up on port $port; recipe $recipe present"

# ---------------------------------------------------------------- 2. say -> admitted by rule
step "2. a person's say is admitted by rule as a Ticket under $recipe"
tag="live-smoke-$(date +%H%M%S)"
said=$(ag say "$tag: one fake worker writes one line and reports. FAKE:hold until the smoke has seen this worker on the core" --recipe "$recipe" --json) || fail "agency say failed"
trigger=$(jq -r .trigger <<<"$said")
until_true "the Ticket of $trigger" 40 ticket_on "$(jq -r .thread <<<"$said")"
[ "$(agq ticket show "$ticket" --json | jq -r '.ticket.origin.triggerIds[0]')" = "$trigger" ] || fail "Ticket $ticket is not the one $trigger asked for"
note "ok: Trigger $trigger -> Ticket $ticket (admitted by rule; no person and no agent decided it)"

# ---------------------------------------------------------------- 3. the worker on the core, by its labels
step "3. the worker's terminal on the core: ls --label floor.ticket=$ticket, then get"
seen=''
words=''
last_word=''
released=0
watch() {
  local found address got word name
  found=$(hc ls --all --label "floor.ticket=$ticket" 2>/dev/null) || found='{"terminals":[]}'
  address=$(jq -r 'first(.terminals[] | .address // .id // .name) // empty' <<<"$found")
  if [ -n "$address" ] && got=$(hc get "$address" 2>/dev/null); then
    if [ -z "$seen" ]; then
      seen=$(jq -c '(.terminal // .) | {address, name, state, labels}' <<<"$got")
      note "\$ herdr-core ls --all --label floor.ticket=$ticket   -> $(jq -c '[.terminals[] | {address, name, state}]' <<<"$found")"
      note "\$ herdr-core get $address   -> $seen"
    fi
    word=$(jq -r '(.terminal // .) | .status // .agent_status // empty | if type == "object" then (.word // .state // tostring) else tostring end' <<<"$got")
    if [ -n "$word" ] && [ "$word" != "$last_word" ]; then words="$words${words:+ -> }$word"; last_word=$word; fi
    # The worker holds (FAKE:hold) until it is typed one line, so the core showed it while it ran; the floor types the release
    # only while hc shows it working. From here the worker reports on its own.
    if [ "$released" = 0 ]; then
      name=$(jq -r '(.terminal // .) | .name // empty' <<<"$got")
      if [ -n "$name" ] && agq send "$name" 'the smoke has seen you on the core: report' --if working --json >/dev/null 2>&1; then
        released=1
        note "\$ agency send $name 'the smoke has seen you on the core: report' --if working   -> typed while hc showed it working"
      fi
    fi
  fi
  agq ticket show "$ticket" --json >"$root/show.json" && jq -e '.ticket.ended != null' "$root/show.json" >/dev/null
}
until_true "end of Ticket $ticket" 120 watch
note "status words seen through get: ${words:-none}"
[ -n "$seen" ] || fail "no terminal with floor.ticket=$ticket was seen on the core"
for key in floor.id floor.ticket floor.assignment floor.recipe floor.worker floor.role; do
  jq -e --arg k "$key" '.labels[$k] != null' <<<"$seen" >/dev/null || fail "the worker's terminal has no $key label: $seen"
done
[ "$(jq -r '.labels["floor.recipe"]' <<<"$seen")" = "$recipe" ] || fail "the worker's floor.recipe label is not $recipe"
note "ok: the worker's terminal carried floor.id, floor.ticket, floor.assignment, floor.recipe=$recipe, floor.worker, floor.role"

# ---------------------------------------------------------------- 4. the Ticket completed, the terminal went
step "4. the Ticket completed and its terminal is gone"
ag ticket show "$ticket" --json >/dev/null || fail "agency ticket show $ticket failed"
outcome=$(jq -r '.ticket.ended.outcome // empty' "$root/show.json")
[ "$outcome" = completed ] || fail "Ticket $ticket ended $outcome, not completed"
gone() { hc ls --label "floor.ticket=$ticket" >"$root/left.json" 2>/dev/null && jq -e '.terminals | length == 0' "$root/left.json" >/dev/null; }
# A worker whose own report ended its Ticket keeps its terminal until its turn ends (executor.stopGraceSeconds).
until_true "the end of Ticket $ticket's terminal" 45 gone
note "\$ herdr-core ls --label floor.ticket=$ticket   -> $(jq -c '.terminals' "$root/left.json")"
ag view recent --limit 10 >/dev/null || true
note "ok: Ticket $ticket completed; no live terminal carries its label"

note "LIVE SMOKE OK"
