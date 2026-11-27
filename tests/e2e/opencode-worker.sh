#!/usr/bin/env bash
# tests/e2e/opencode-worker.sh: one real opencode worker through the floor and the chat page, on a private hc core, its
# model served by Gufo (the local inference API, qwen3.8-flash-next on strix-coordinator: no subscription is spent).
#
#   tests/e2e/opencode-worker.sh [--transcript FILE] [--keep] [--seconds N]
#
#   --transcript FILE  also write the transcript (every command, the answers that prove each step) to FILE, and the
#                      floor's own log beside it as <FILE without .txt>-floor.log. E2E_TRANSCRIPT=FILE does the same.
#   --keep             leave the test root (/var/tmp/ff-e2e-opencode-*: the private opencode dirs and its store) in place.
#   --seconds N        how long the worker may take, from its accept to its Ticket's end (default 600).
#
# E2E_OPENCODE_BIN (default: opencode on PATH, the profile link) and E2E_GUFO_URL (default http://strix-coordinator:8731)
# pick the program and the endpoint the gate checks. The worker runs with the shipped
# packages/service/examples/opencode-gufo.json (OPENCODE_CONFIG), as the example recipe does: an OpenAI-compatible
# provider `gufo` at <Gufo>/v1 and its model. Gufo needs no credential: the config names no key at all.
#
# What was measured on opencode 1.19.6 (I3, 26 Nov 2026) and shapes the recipe below:
# - `opencode run <message>` answers one task, then exits; it waits on stdin when stdin is not a terminal (an hc
#   terminal is one); it quotes a message word holding a space, so the brief arrives in quotes;
# - every opencode dir is private: XDG_DATA_HOME (the store, opencode.db), XDG_CONFIG_HOME (opencode installs its
#   provider packages there from npm on a first run), XDG_STATE_HOME and XDG_CACHE_HOME under the test root. Nothing
#   of ~/.local/share/opencode, ~/.config/opencode or a seat (~/.local/state/seats/*) is read;
# - OPENCODE_DISABLE_CLAUDE_CODE and OPENCODE_DISABLE_EXTERNAL_SKILLS keep ~/.claude out of the worker's context,
#   OPENCODE_DISABLE_MODELS_FETCH keeps models.dev out (the provider is declared in the config);
# - the 1.19.6 store is the 1.x one (session, message, part; session_message stays empty): reader-opencode's binding
#   reads it read-only and keeps an NDJSON export of its rows outside the store, which the chat follower tails;
# - opencode prints no OSC 7501: the chat card's status stays unknown; the worker reports with its bash tool,
#   `"$AGENCY_BIN" report ready …`; its token also comes from AGENCY_FLOOR_LAUNCH_FILE (H1's twin);
# - the run's recipe sets "keep": true, so the ended terminal stays and the ended conversation is read from /chat/
#   after the Ticket's end; the script then removes it (hc rm).
#
# Outside ~/.local/bin/runtime-test it records the live user units (hc-*, dshd*, herdr*) and the entries of the real
# /run/user/<uid>/{herdr-core,agency-floor}, runs itself inside the wrapper (through scripts/with-node), and afterwards
# checks that both are unchanged and that no process of the test tree is left on the host (as tests/e2e/proof.sh does).
# Inside the wrapper it runs the steps:
#   1. asserts the private runtime, starts a private herdr-core (the fleet 0.1.22) from a cleared environment, and follows
#      its events (`hc events`) from the start;
#   2. the gates: opencode on PATH and its version, Gufo lists the model, the private opencode dirs under the test root,
#      a fresh /tmp/ff-overnight/e2e/opencode-<ts>;
#   3. writes a host whose recipe opencode-gufo runs `opencode run {brief}` as above, adds bundle-chat to the floor's
#      profile with `agency plugin add`, and starts bin/agency-service as factory-floor.service does;
#   4. `agency say` the task (write hello.txt, then run `"$AGENCY_BIN" report ready …` with its bash tool) and a person's
#      accept with that recipe;
#   5. watches the worker: each second the Ticket, `hc get` (status, floor.* and floor.chat.* labels, the foreground argv)
#      and GET /chat/api/<worker>/snapshot (turns, source, bound); a failed or blocked report ends the attempt;
#   6. the Ticket ends completed by the worker's own ready report, hello.txt holds one line, the terminal is kept ended;
#      the chat plugin bound the worker (floor.chat.harness=opencode, floor.chat.session = the one session in the private
#      store, floor.chat.config = its data dir), a snapshot had turns from opencode-rows (reader-opencode's), and one of
#      them holds the report command; every assistant step in the store names provider gufo and the model; the opencode
#      process carried no provider key name; then the kept terminal is removed;
#   7. SIGTERM ends the floor with 0; the core stops; no process of the test tree is left.
# It exits 0 only when every step held. Each run is one opencode session on Gufo; no spec runs it (./check-runtime never
# needs strix-coordinator).
set -euo pipefail

self=$(readlink -f "$0")
repo=$(cd "$(dirname "$self")/../.." && pwd)
uid=$(id -u)
MARK=FF_E2E_ROOT

transcript=${E2E_TRANSCRIPT:-}
keep=0
inner=0
root=''
attempt_seconds=600
while [ "$#" -gt 0 ]; do
  case "$1" in
    --transcript) transcript="$2"; shift 2 ;;
    --keep) keep=1; shift ;;
    --seconds) attempt_seconds="$2"; shift 2 ;;
    --inner) inner=1; root="$2"; shift 2 ;;
    -h|--help) sed -n '2,52p' "$self"; exit 0 ;;
    *) echo "opencode-worker: unknown argument $1 (try --help)" >&2; exit 2 ;;
  esac
done
[[ "$attempt_seconds" =~ ^[0-9]+$ ]] || { echo "opencode-worker: --seconds takes a number" >&2; exit 2; }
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
  [ -x "$wrapper" ] || { echo "opencode-worker: $wrapper is missing; this never runs against the live runtime" >&2; exit 1; }
  units() { systemctl --user list-units 'hc-*' 'dshd*' 'herdr*' --all --no-legend --plain --no-pager 2>&1 || true; }
  entries() { find "/run/user/$uid/herdr-core" "/run/user/$uid/agency-floor" -maxdepth 1 -printf '%p %y %i %T@\n' 2>/dev/null | sort || true; }
  # The live floor (factory-floor.service) owns the real agency-floor/ entries: its manager may restart it while this
  # runs, which makes a new socket there. Its InvocationID and MainPID say whether that happened (as in proof.sh).
  live_floor() { systemctl --user show factory-floor.service -p InvocationID -p MainPID 2>/dev/null | sort | paste -sd' ' || true; }
  live_listens() { [ "${1:-0}" != 0 ] && ss -xlpn 2>/dev/null | grep -F " /run/user/$uid/agency-floor/floor.sock " | grep -qF "pid=$1,"; }
  root=$(mktemp -d /var/tmp/ff-e2e-opencode-XXXXXX)
  chmod 0700 "$root"
  if [ -n "$transcript" ]; then : >"$transcript"; fi
  note "opencode-worker: $(date -Is) on $(hostname), checkout $repo at $(git -C "$repo" rev-parse --short HEAD 2>/dev/null || echo '?')"
  note "opencode-worker: root $root; the steps run inside $wrapper"
  units_before=$(units)
  entries_before=$(entries)
  live_before=$(live_floor)
  note "opencode-worker: live user units before (hc-*, dshd*, herdr*):"
  note "$(printf '%s\n' "$units_before" | sed 's/^/  /')"
  note "opencode-worker: entries of the real /run/user/$uid/{herdr-core,agency-floor} before:"
  note "$(printf '%s\n' "$entries_before" | sed 's/^/  /')"
  args=(--inner "$root" --seconds "$attempt_seconds")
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
  live_after=$(live_floor)
  live_pid=$(sed -n 's/.*MainPID=\([0-9]*\).*/\1/p' <<<"$live_after")
  bad=0
  if [ -n "$left" ]; then note "LEAK: processes of the test tree still run on the host: $left"; bad=1; else note "ok: no process on the host carries $MARK=$root"; fi
  if [ "$units_after" = "$units_before" ]; then note "ok: the live user units are identical before and after"; else
    note "CHANGED: the live user units differ:"; note "$(diff <(printf '%s\n' "$units_before") <(printf '%s\n' "$units_after") || true)"; bad=1; fi
  if [ "$entries_after" = "$entries_before" ]; then note "ok: the real /run/user/$uid/{herdr-core,agency-floor} entries are identical before and after"
  elif [ "$(grep -v "^/run/user/$uid/agency-floor" <<<"$entries_after")" = "$(grep -v "^/run/user/$uid/agency-floor" <<<"$entries_before")" ] \
    && [ "$live_after" != "$live_before" ] && live_listens "$live_pid"; then
    note "ok: the real /run/user/$uid/herdr-core entries are identical; agency-floor/ changed because its manager restarted the live floor"
    note "  during the run ($live_before -> $live_after), whose MainPID $live_pid listens on the new socket"
  else
    note "CHANGED: the real /run/user/$uid entries differ:"; note "$(diff <(printf '%s\n' "$entries_before") <(printf '%s\n' "$entries_after") || true)"; bad=1; fi
  if [ "$keep" = 0 ]; then rm -rf -- "$root"; else note "opencode-worker: kept $root"; fi
  if [ "$code" = 0 ] && [ "$bad" = 0 ]; then note "OPENCODE WORKER OK"; exit 0; fi
  note "OPENCODE WORKER FAILED (steps $code, outer checks $bad)"
  [ "$code" = 0 ] && exit 1
  exit "$code"
fi

# ---------------------------------------------------------------- inner: the steps, inside runtime-test
inside || fail "not inside ~/.local/bin/runtime-test (pid 1 is $(cat /proc/1/comm 2>/dev/null)); run tests/e2e/opencode-worker.sh"
own_root=0
if [ -z "$root" ]; then
  own_root=1
  root=$(mktemp -d /var/tmp/ff-e2e-opencode-XXXXXX)
  chmod 0700 "$root"
  note "opencode-worker: $(date -Is), root $root (inside runtime-test already: the outer host checks do not run)"
fi
for tool in jq curl node; do command -v "$tool" >/dev/null || fail "$tool is not on PATH"; done
node=$(readlink -f "$(command -v node)")
hcbin=$(readlink -f "${FLOOR_TEST_HC_BIN:-/etc/profiles/per-user/$(id -un)/bin/herdr-core}")
case "$hcbin" in "$HOME"/bin/*|"$HOME"/.local/share/herdr-core/*) fail "refusing the hand-installed hc at $hcbin" ;; esac
# A profile link, not its store path: the floor keeps no /nix/store entry for a worker (executor/brief.ts `inherited`).
opencode=${E2E_OPENCODE_BIN:-$(command -v opencode || true)}
oc_config="$repo/packages/service/examples/opencode-gufo.json"
model=$(jq -r '.model // empty | sub("^gufo/"; "")' "$oc_config" 2>/dev/null || true)
gufo=${E2E_GUFO_URL:-http://strix-coordinator:8731}

hcdir="$root/hc"
floor="$root/floor"
ochome="$root/opencode"
mkdir -p "$hcdir"/{home,state,config/herdr-core,run} "$floor"/{state,config,work/profiles/floor,home}
# The default profile has no web bundle: this run reads the panel, so its profile lists the web bundle itself.
printf '%s\n' '{"private":true,"type":"module","agency":{"profile":{"bundles":["@agency/bundle-core","@factory-floor/bundle-base","@factory-floor/bundle-web"]}}}' >"$floor/work/profiles/floor/package.json"
chmod 0700 "$hcdir/run" "$floor/state" "$floor/home"
floor_log="$root/floor.log"
floor_pid=''
events_pid=''
# The floor's control socket under the test root (as dsh-worker.sh's; opencode has no sandbox that hides /run/user).
floor_socket="$root/floor.sock"
web_port=''

# The core starts from a cleared environment: nothing of this shell (no SSH markers, no CLAUDECODE or CLAUDE_CODE_* of the
# session that runs this script, no HC_* of a live session) reaches it or the terminals it starts.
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
    sleep 0.2
  done
}
# env_names PID: the names (never the values) of a process's environment, one per line.
env_names() { { tr '\0' '\n' <"/proc/$1/environ"; } 2>/dev/null | sed 's/=.*//' | sort -u; }
# http PATH: GET on the floor's web port; the body goes to $root/body, the answer is "<code> <content type>".
http() { curl -sS -m 5 -o "$root/body" -w '%{http_code} %{content_type}' "http://127.0.0.1:$web_port$1" 2>>"$root/curl.err" || echo "000 -"; }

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
note "== step 2: the gates (opencode, Gufo serving the model, private opencode dirs, a fresh directory)"
[ -n "$opencode" ] && [ -x "$opencode" ] || fail "no opencode program (E2E_OPENCODE_BIN or opencode on PATH)"
case "$opencode" in /*) ;; *) fail "the opencode program $opencode is not an absolute path" ;; esac
case "$(readlink -f "$opencode")" in /nix/store/*) ;; *) fail "opencode at $opencode is not a Nix package" ;; esac
oc_version=$("$opencode" --version 2>/dev/null </dev/null | head -1)
note "ok: $opencode is opencode $oc_version"
[ -n "$model" ] || fail "no gufo/<model> in $oc_config"
[ "$(jq -r '.provider.gufo.options.baseURL' "$oc_config")" = "$gufo/v1" ] || fail "$oc_config does not point provider gufo at $gufo/v1"
jq -e '[.. | objects | keys[] | select(test("(?i)apikey|token|secret|password"))] | length == 0' "$oc_config" >/dev/null \
  || fail "$oc_config names a credential-shaped key"
note "the worker's opencode config (shipped, as the example recipe passes it) $oc_config: provider gufo at $gufo/v1, model $model, no key"
models=$(curl -sS -m 15 "$gufo/v1/models" 2>"$root/gufo.err") || fail "Gufo at $gufo does not answer: $(head -c 200 "$root/gufo.err")"
jq -e --arg m "$model" 'any(.data[]; .id == $m)' <<<"$models" >/dev/null || fail "Gufo at $gufo does not list $model"
note "\$ curl -s $gufo/v1/models   -> lists $model (state $(jq -r --arg m "$model" '.data[] | select(.id == $m) | .status.value // "?"' <<<"$models"))"
mkdir -m 0700 "$ochome"
mkdir -p "$ochome"/{data,config,state,cache}
note "ok: opencode's XDG data, config, state and cache dirs are the private $ochome/* (never ~/.local/share/opencode or a seat)"
mkdir -p /tmp/ff-overnight/e2e
cwd=/tmp/ff-overnight/e2e/opencode-$(date +%Y%m%d-%H%M%S)
[ ! -e "$cwd" ] || fail "$cwd exists already"
mkdir "$cwd"
note "ok: the worker's directory is the fresh $cwd"
export AGENCY_CHAT_EXPORT_DIR="$root/chat-exports"

# ---------------------------------------------------------------- 3. host and floor
note ""
note "== step 3: a host with the opencode-gufo recipe, bundle-chat in the profile, and bin/agency-service"
cat >"$floor/config/floor.jsonc" <<JSON
// floor.jsonc of the opencode-on-Gufo e2e run: one recipe, opencode run on Gufo's $model.
{
  "owner": { "id": "tom", "name": "Tom" },
  "defaultRecipe": "opencode-gufo",
  "cwd": "$cwd",
  "passEnv": ["HOME", "PATH"],
  "executor": { "watchSeconds": 2, "resumeDelaySeconds": 0, "infraAttempts": 1 },
  "recipes": {
    "opencode-gufo": {
      "harness": "opencode",
      "model": "$model",
      "cwd": "$cwd",
      "argv": ["$opencode", "run", "{brief}"],
      "env": {
        "OPENCODE_CONFIG": "$oc_config",
        "OPENCODE_DISABLE_AUTOUPDATE": "true", "OPENCODE_DISABLE_MODELS_FETCH": "true", "OPENCODE_DISABLE_LSP_DOWNLOAD": "true",
        "OPENCODE_DISABLE_CLAUDE_CODE": "true", "OPENCODE_DISABLE_EXTERNAL_SKILLS": "true",
        "XDG_DATA_HOME": "$ochome/data", "XDG_CONFIG_HOME": "$ochome/config", "XDG_STATE_HOME": "$ochome/state", "XDG_CACHE_HOME": "$ochome/cache",
        "AGENCY_BIN": "$repo/bin/agency", "AGENCY_NODE": "$node"
      },
      "reportsStatus": false,
      "keep": true,
      "maxWorkers": 1,
      "use_when": "the opencode-on-Gufo end-to-end run",
      "caveat": "one opencode run task on Gufo; it reports by running agency report with its bash tool"
    }
  }
}
JSON
note "host: $floor/config/floor.jsonc"
note "$(sed -n '/"argv"/,/"env"/p' "$floor/config/floor.jsonc" | sed 's/^/  /')"
added=$(env -i "${person_env[@]}" AGENCY_FLOOR_HOME="$floor/work" "$repo/bin/agency" plugin --profile floor add @factory-floor/bundle-chat 2>&1) \
  || fail "agency plugin add @factory-floor/bundle-chat failed: $added"
note "\$ AGENCY_FLOOR_HOME=$floor/work agency plugin --profile floor add @factory-floor/bundle-chat"
note "$(printf '%s\n' "$added" | head -5 | sed 's/^/  /')"
env -i PATH="$PATH" HOME="$floor/home" LANG=C.UTF-8 XDG_RUNTIME_DIR="$XDG_RUNTIME_DIR" "$MARK=$root" \
  FACTORY_FLOOR_STATE_DIR="$floor/state" FACTORY_FLOOR_CONFIG_DIR="$floor/config" FACTORY_FLOOR_WORK_DIR="$floor/work" \
  FACTORY_FLOOR_HOST=127.0.0.1 FACTORY_FLOOR_PORT=0 HC_SOCKET="$hcdir/run/hc.sock" AGENCY_FLOOR_SOCKET="$floor_socket" \
  AGENCY_CHAT_EXPORT_DIR="$AGENCY_CHAT_EXPORT_DIR" \
  "$repo/bin/agency-service" >"$floor_log" 2>&1 &
floor_pid=$!
note "\$ bin/agency-service &   (FACTORY_FLOOR_* under $floor, FACTORY_FLOOR_PORT=0, HC_SOCKET of the private core, AGENCY_FLOOR_SOCKET=$floor_socket, AGENCY_CHAT_EXPORT_DIR=$AGENCY_CHAT_EXPORT_DIR): pid $floor_pid"
status_ready() { agq status --json >"$root/status.json" && jq -e '.hc.connected == true' "$root/status.json" >/dev/null; }
until_true "agency status with hc connected" 60 status_ready
if grep -q 'start_failed' "$floor_log"; then fail "a row failed to start: $(grep -m1 start_failed "$floor_log")"; fi
[ "$(jq -r .hc.core "$root/status.json")" = "$core_id" ] || fail "the floor follows another core than $core_id"
web_port=$(jq -r '.web.port // empty' "$root/status.json")
[ -n "$web_port" ] && [ "$web_port" != 3082 ] || fail "the floor's web port is '${web_port:-none}' (3082 is the live floor's)"
ag recipe check --json >/dev/null || fail "agency recipe check refused opencode-gufo"
floor_id=$(agq whoami --json | jq -r .floor.id)
got=$(http /chat/api/workers)
[[ "$got" == 200\ application/json* ]] || fail "/chat/api/workers answered $got (is bundle-chat in the profile?)"
note "\$ curl -s http://127.0.0.1:$web_port/chat/api/workers   -> $got $(head -c 200 "$root/body")"
note "ok: floor $floor_id follows core $core_id on web port $web_port; recipe opencode-gufo passes agency recipe check; /chat/ is mounted"

# ---------------------------------------------------------------- 4. the task, accepted by a person
note ""
note "== step 4: agency say the task; a person accepts it with --recipe opencode-gufo"
task='Create a file named hello.txt in the current directory whose whole content is the single line: hello from opencode. '
task+='Then run this exact command with your bash tool: "$AGENCY_BIN" report ready "wrote hello.txt" '
task+='(it tells the floor you are done). Do nothing else.'
said=$(ag say "$task" --json)
say_trigger=$(jq -r .trigger <<<"$said")
candidate_for() { agq eval ls --json >"$root/evals.json" && jq -e --arg want "$1" '[.[] | select(any(.triggers[]; .id == $want))] | length == 1' "$root/evals.json" >/dev/null; }
until_true "the say candidate" 30 candidate_for "$say_trigger"
eval_id=$(jq -r --arg want "$say_trigger" '.[] | select(any(.triggers[]; .id == $want)) | .evalId' "$root/evals.json")
decided=$(ag eval decide "$eval_id" --accept --title 'opencode hello' --scope 'write hello.txt with one line, then report ready' \
  --reason 'the I3 opencode-on-Gufo run' --recipe opencode-gufo --json)
ticket=$(jq -r .ticketId <<<"$decided")
[ -n "$ticket" ] && [ "$ticket" != null ] || fail "the accept made no Ticket"
accepted_at=$SECONDS
note "ok: candidate $eval_id accepted as Ticket $ticket at $(date +%T)"

# ---------------------------------------------------------------- 5. watch the worker
note ""
note "== step 5: the worker runs; the script reads its terminal and its chat page, and acts on neither"
bound() { agq ticket show "$ticket" --json >"$root/show.json" && jq -e '.binding.address != null or .ticket.ended != null' "$root/show.json" >/dev/null; }
until_true "a bound worker for $ticket" 60 bound
jq -e '.ticket.ended == null' "$root/show.json" >/dev/null || fail "Ticket $ticket ended before its worker ran: $(jq -c .ticket.ended "$root/show.json")"
worker=$(jq -r .binding.name "$root/show.json")
address=$(jq -r .binding.address "$root/show.json")
note "\$ agency ticket show $ticket --json   -> binding $(jq -c '.binding | {state, name, address, recipe, core}' "$root/show.json")"
note "\$ hc get $address   -> $(hc get "$address" | jq -c '{name, state, identity, labels, argv}')"
frozen_env=$(jq -r '.binding.frozen.env // [] | join(" ")' "$root/show.json")
note "the floor's launch environment (names): ${frozen_env:-?}"
oc_env='' front_argv='' chat_labels='' last_status='' last_snap='' max_turns=0 ended=0
deadline=$((accepted_at + attempt_seconds))
while :; do
  if agq ticket show "$ticket" --json >"$root/show.json" && jq -e '.ticket.ended != null' "$root/show.json" >/dev/null; then ended=1; fi
  got=$(hc get "$address" 2>/dev/null || true)
  if [ -n "$got" ]; then
    status=$(jq -c '.status // null' <<<"$got" 2>/dev/null || echo '?')
    if [ "$status" != "$last_status" ]; then note "+$((SECONDS - accepted_at))s hc status of $address: $status"; last_status=$status; fi
    pid=$(jq -r '.foreground.pid // empty' <<<"$got" 2>/dev/null || true)
    if [ -z "$front_argv" ] && [ -n "$pid" ] && [ -r "/proc/$pid/cmdline" ]; then
      front_argv=$(tr '\0' ' ' <"/proc/$pid/cmdline" | cut -c1-400)
      if [ "$(basename "${front_argv%% *}")" = opencode ]; then
        oc_env=$(env_names "$pid" | tr '\n' ' ')
        note "+$((SECONDS - accepted_at))s hc's foreground process (pid $pid): $front_argv"
        note "+$((SECONDS - accepted_at))s its environment names: $oc_env"
      else front_argv=''; fi
    fi
    labels=$(jq -c '.labels // {} | with_entries(select(.key | startswith("floor.chat.")))' <<<"$got" 2>/dev/null || echo '{}')
    if [ "$labels" != '{}' ] && [ "$labels" != "$chat_labels" ]; then
      note "+$((SECONDS - accepted_at))s floor.chat.* labels on $address: $labels"
      chat_labels=$labels
    fi
  fi
  code=$(curl -sS -m 3 -o "$root/snap.json" -w '%{http_code}' "http://127.0.0.1:$web_port/chat/api/$worker/snapshot" 2>>"$root/curl.err" || echo 000)
  if [ "$code" = 200 ] && turns=$(jq '.conversation.turns | length' "$root/snap.json" 2>/dev/null); then
    snap=$(jq -c --argjson t "$turns" '{turns: $t, source: .conversation.source, bound: .worker.bound, status: .worker.status, rev}' "$root/snap.json")
    if [ "$snap" != "$last_snap" ]; then note "+$((SECONDS - accepted_at))s GET /chat/api/$worker/snapshot: $snap"; last_snap=$snap; fi
    cp "$root/snap.json" "$root/snapshot-latest.json"
    if [ "$turns" -gt "$max_turns" ] || grep -q 'report ready' "$root/snap.json"; then cp "$root/snap.json" "$root/snapshot-max.json"; max_turns=$turns; fi
  elif [ "$code" != 200 ] && [ "$last_snap" != "http $code" ]; then
    note "+$((SECONDS - accepted_at))s GET /chat/api/$worker/snapshot: HTTP $code $(head -c 160 "$root/snap.json" 2>/dev/null)"; last_snap="http $code"
  fi
  [ "$ended" = 1 ] && break
  [ "$SECONDS" -lt "$deadline" ] || break
  kill -0 "$floor_pid" 2>/dev/null || fail "the floor exited while its worker ran"
  # A failed or blocked report leaves the Ticket open for a person (core assignments.ts report): this attempt is over.
  if jq -e '.binding.state == "ended" and (.ticket.assignments[-1].report.state // "" | IN("failed", "blocked"))' "$root/show.json" >/dev/null; then
    note "+$((SECONDS - accepted_at))s the worker ended with report $(jq -c '.ticket.assignments[-1].report' "$root/show.json"); the screen:"
    note "$(agq read "$worker" --lines 40 --json 2>/dev/null | jq -r '.text // empty' | grep -v '^[[:space:]]*$' | tail -20 | cut -c1-160 | sed 's/^/  | /')"
    fail "the worker ended without a ready report"
  fi
  sleep 1
done
if [ "$ended" = 0 ]; then
  note "the screen when the time ran out:"
  note "$(agq read "$worker" --lines 40 --json 2>/dev/null | jq -r '.text // empty' | grep -v '^[[:space:]]*$' | tail -30 | cut -c1-160 | sed 's/^/  | /')"
  fail "Ticket $ticket did not end within ${attempt_seconds}s of its accept"
fi
note "+$((SECONDS - accepted_at))s Ticket $ticket ended: $(jq -c .ticket.ended "$root/show.json")"
# The ended conversation, from the kept terminal: the page reads it from the floor.chat.* labels once opencode has exited.
report_part() { jq -e '[.conversation.turns[].parts[]? | select(.kind == "tool") | (.input // "") | strings | select(test("report ready"))] | length >= 1' "$1" >/dev/null 2>&1; }
ended_read() {
  local code
  code=$(curl -sS -m 3 -o "$root/snap.json" -w '%{http_code}' "http://127.0.0.1:$web_port/chat/api/$worker/snapshot" 2>>"$root/curl.err" || echo 000)
  [ "$code" = 200 ] && report_part "$root/snap.json" && cp "$root/snap.json" "$root/snapshot-ended.json"
}
until_true "a snapshot of the ended $worker holding its report call" 30 ended_read
# The call is on the page; its result may come a look later (the export's last look follows opencode's exit).
answered() { jq -e '[.conversation.turns[].parts[]? | select(.kind == "tool") | select((.input // "") | test("report ready")) | (.output // "") | select(test("reported ready"))] | length >= 1' "$root/snapshot-ended.json" >/dev/null 2>&1; }
for _ in 1 2 3 4 5 6 7 8 9 10; do answered && break; sleep 1; ended_read || true; done
answered && note "ok: the page shows the report call's result (reported ready)" || note "note: the page shows the report call, not yet its result, 10 s after the end"
cp "$root/snapshot-ended.json" "$root/snapshot-max.json"
note "+$((SECONDS - accepted_at))s GET /chat/api/$worker/snapshot after the end: $(jq -c '{turns: (.conversation.turns | length), source: .conversation.source, bound: .worker.bound, status: .worker.status, rev}' "$root/snapshot-ended.json")"

# ---------------------------------------------------------------- 6. the evidence
note ""
note "== step 6: the Ticket, hello.txt, the chat page's binding and turns, the session log"
note "\$ agency ticket show $ticket --json   -> ended $(jq -c .ticket.ended "$root/show.json"), report $(jq -c '.ticket.assignments[-1].report' "$root/show.json")"
[ "$(jq -r .ticket.ended.outcome "$root/show.json")" = completed ] || fail "Ticket $ticket ended $(jq -c .ticket.ended "$root/show.json"), not completed"
[ "$(jq -r '.ticket.assignments[-1].report.state' "$root/show.json")" = ready ] || fail "the last Assignment has no ready report"
kept=$(hc get "$address" 2>/dev/null | jq -c '{state, finished: (.finished // null), labels: (.labels // {} | with_entries(select(.key | startswith("floor.chat."))))}' 2>/dev/null || true)
[ -n "$kept" ] && [ "$(jq -r .state <<<"$kept")" != live ] || fail "terminal $address is not kept ended (keep: true): ${kept:-gone}"
note "ok: Ticket $ticket completed on a ready report; terminal $address is kept ended: $kept"
[ -f "$cwd/hello.txt" ] || fail "$cwd/hello.txt does not exist"
note "\$ cat $cwd/hello.txt   -> $(head -c 200 "$cwd/hello.txt" | jq -Rsc .) ($(wc -l <"$cwd/hello.txt") newline(s), $(wc -c <"$cwd/hello.txt") bytes)"
[ "$(grep -c . "$cwd/hello.txt")" = 1 ] || fail "hello.txt does not hold exactly one line"
note "ok: hello.txt holds one line; the folder holds: $(ls -A "$cwd" | tr '\n' ' ')"

# The chat plugin's binding: the labels it wrote, against the one session the worker's opencode wrote in its private store.
store="$ochome/data/opencode/opencode.db"
[ -f "$store" ] || fail "opencode wrote no store at $store"
[ -n "$front_argv" ] || fail "hc never showed an opencode process in front of $address"
[ -n "$chat_labels" ] || fail "the chat plugin never wrote floor.chat.* labels on $address"
label_session=$(jq -r '."floor.chat.session" // empty' <<<"$chat_labels")
[ "$(jq -r '."floor.chat.harness" // empty' <<<"$chat_labels")" = opencode ] || fail "floor.chat.harness is not opencode: $chat_labels"
[ "$(jq -r '."floor.chat.config" // empty' <<<"$chat_labels")" = "$ochome/data/opencode" ] || fail "floor.chat.config is not the private store's dir: $chat_labels"
sql() { node --no-warnings -e 'const { DatabaseSync } = require("node:sqlite"); const db = new DatabaseSync(process.argv[1], { readOnly: true }); console.log(JSON.stringify(db.prepare(process.argv[2]).all()))' "$store" "$1"; }
sessions=$(sql "SELECT id, directory FROM session WHERE parent_id IS NULL")
note "top-level sessions in the private store: $sessions"
[ "$(jq length <<<"$sessions")" = 1 ] || fail "the private store holds $(jq length <<<"$sessions") top-level sessions, not one"
store_session=$(jq -r '.[0].id' <<<"$sessions")
[ "$label_session" = "$store_session" ] || fail "floor.chat.session $label_session is not the session opencode wrote ($store_session)"
note "ok: the chat plugin bound $worker to opencode session $store_session (floor.chat.harness=opencode, floor.chat.config=$ochome/data/opencode)"
exports=$(find "$AGENCY_CHAT_EXPORT_DIR" -name "*-$store_session.ndjson" 2>/dev/null)
[ "$(grep -c . <<<"$exports")" = 1 ] || fail "no single export of $store_session under $AGENCY_CHAT_EXPORT_DIR: $exports"
note "ok: reader-opencode's export (outside the store) $exports: $(grep -c . "$exports") row snapshots, ids $(jq -r .id "$exports" | uniq | tr '\n' ' ')"
[ -f "$root/snapshot-max.json" ] || fail "no snapshot of /chat/api/$worker answered 200"
turns=$(jq '.conversation.turns | length' "$root/snapshot-max.json")
source=$(jq -r '.conversation.source' "$root/snapshot-max.json")
[ "$turns" -ge 1 ] || fail "the fullest snapshot of $worker has no turns"
[ "$source" = opencode-rows ] || fail "the snapshot's source is $source, not opencode-rows (reader-opencode's)"
note "the fullest snapshot ($root/snapshot-max.json): $turns turn(s), source $source; its parts by kind: $(jq -r '[.conversation.turns[] | .. | objects | select(has("kind")) | .kind] | group_by(.) | map("\(.[0])×\(length)") | join(" ")' "$root/snapshot-max.json" 2>/dev/null)"
reported=$(jq -r '[.conversation.turns[].parts[]? | select(.kind == "tool") | (.input // "") | strings | select(test("report ready"))] | length' "$root/snapshot-max.json")
[ "${reported:-0}" -ge 1 ] || fail "no tool part on the chat page holds the worker's report command (the page read $turns turn(s))"
note "ok: a tool part on the chat page holds the worker's own report command: $(jq -c '[.conversation.turns[].parts[]? | select(.kind == "tool") | select((.input // "") | test("report ready")) | {name, summary, output: ((.output // "") | .[0:120])}] | .[0]' "$root/snapshot-max.json")"
note "the worker's tool calls on the chat page, in order: $(jq -r '[.conversation.turns[].parts[]? | select(.kind == "tool") | "\(.name): \(.summary // "" | .[0:60])"] | join(" | ")' "$root/snapshot-max.json")"
if [ -n "$transcript" ]; then cp "$root/snapshot-max.json" "${transcript%.txt}-snapshot.json"; fi
steps=$(sql "SELECT json_extract(data, '\$.providerID') AS provider, json_extract(data, '\$.modelID') AS model, count(*) AS n FROM message WHERE session_id = '$store_session' AND json_extract(data, '\$.role') = 'assistant' GROUP BY 1, 2")
note "assistant steps in the store by provider and model: $steps"
jq -e --arg m "$model" 'length == 1 and .[0].provider == "gufo" and .[0].model == $m' <<<"$steps" >/dev/null || fail "not every assistant step names provider gufo and model $model: $steps"
note "ok: every assistant step in the store names provider gufo and model $model"
keys=$(tr ' ' '\n' <<<"$oc_env" | grep -iE '(API_?KEY|SECRET|PASSWORD|_TOKEN)$' | tr '\n' ' ' || true)
[ -z "$(tr -d ' ' <<<"$keys")" ] || fail "the opencode process carried provider key names: $keys"
note "ok: the opencode process carried no provider key name (its environment names: $(tr ' ' '\n' <<<"$oc_env" | grep -E '^(OPENCODE_|XDG_|AGENCY_)' | tr '\n' ' '))"

note "\$ hc rm $address   -> $(hc rm "$address" | jq -c . 2>/dev/null)"
removed() { hc ls --all >"$root/terminals.json" && jq -e --arg a "$address" 'all(.terminals[]; .address != $a)' "$root/terminals.json" >/dev/null; }
until_true "the removal of terminal $address" 15 removed
note "ok: the kept terminal $address is removed from the private core"

kill "$events_pid" 2>/dev/null || true
wait "$events_pid" 2>/dev/null || true
events_pid=''
events() { jq -c --arg a "$address" 'select(.method == "event") | .params | select(.terminal == $a)' "$root/hc-events.jsonl" 2>/dev/null || true; }
words=$(events | jq -c 'select(.type == "status") | {reported: .data.reported, status: .data.status}' 2>/dev/null | head -40 || true)
note "hc events for $address: $(events | jq -r .type | uniq -c | awk '{printf "%s×%s ", $2, $1}')"
note "status events hc recorded for $address (reported = from the program's own OSC 7501):"
note "$(printf '%s\n' "${words:-none}" | cut -c1-200 | sed 's/^/  /')"
note "finished event for $address: $(events | jq -c 'select(.type == "finished") | .data' | head -1)"
note ""
note "measured: opencode $oc_version, model $model on $gufo; the foreground process: ${front_argv:0:160}…"
note "measured: floor.chat.* labels $chat_labels; snapshot turns $turns ($source)"

# ---------------------------------------------------------------- 7. stop
note ""
note "== step 7: SIGTERM ends the floor; the core stops; nothing of the test tree is left"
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
gone() { [ -z "$(marked "$root")" ]; }
until_true "the end of every process of the test tree" 15 gone
note "ok: the private core listed no terminal before it stopped, and no process of the test tree is left in the sandbox"
note ""
note "evidence: floor $floor_id on core $core_id; Ticket $ticket, worker $worker ($address), opencode session $store_session, cwd $cwd"
note "STEPS OK"
if [ "$own_root" = 1 ]; then note "OPENCODE WORKER OK (inside runtime-test; the outer host checks ran only for a direct run)"; fi
