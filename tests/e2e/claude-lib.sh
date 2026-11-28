# tests/e2e/claude-lib.sh: what claude-approval.sh, claude-doorbell.sh and claude-standing.sh share. They are run by hand and by
# the integrator, never by ./check or ./check-runtime (they spend a real Claude session of the account E2E_CLAUDE_CONFIG_DIR names).
# It is sourced, not run. The caller sets E2E_NAME (its file name), E2E_OK (its closing line), E2E_RECIPE_JQ (a jq filter over the
# shipped `claude` recipe, after this lib set argv[0], model, cwd, CLAUDE_CONFIG_DIR and the session id) and E2E_HOST_JQ (a filter
# over the host config), then sources this file with the caller's own arguments still in place: from here on it has parsed them,
# run the outer host checks (and exited) or, inside runtime-test, started a private herdr-core, checked the gates and started
# bin/agency-service with the host config. Like claude-worker.sh, from which it is lifted, it exits 0 only when every step held.
# The caller then runs its own steps and ends with `e2e_stop`, which is step 7 of claude-worker.sh.
: "${E2E_NAME:?}" "${E2E_OK:?}" "${self:?}" "${repo:?}"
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
    -h|--help) sed -n '2,/^set -euo/p' "$self" | sed '$d'; exit 0 ;;
    *) echo "$E2E_NAME: unknown argument $1 (try --help)" >&2; exit 2 ;;
  esac
done
[[ "$attempt_seconds" =~ ^[0-9]+$ ]] || { echo "$E2E_NAME: --seconds takes a number" >&2; exit 2; }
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
  [ -x "$wrapper" ] || { echo "$E2E_NAME: $wrapper is missing; this never runs against the live runtime" >&2; exit 1; }
  units() { systemctl --user list-units 'hc-*' 'dshd*' 'herdr*' --all --no-legend --plain --no-pager 2>&1; }  # a failure is the caller's: an unreadable list is not an empty one
  entries() { find "/run/user/$uid/herdr-core" "/run/user/$uid/agency-floor" -maxdepth 1 -printf '%p %y %i %T@\n' 2>/dev/null | sort || true; }
  root=$(mktemp -d /var/tmp/ff-e2e-claude-XXXXXX)
  chmod 0700 "$root"
  if [ -n "$transcript" ]; then : >"$transcript"; fi
  note "$E2E_NAME: $(date -Is) on $(hostname), checkout $repo at $(git -C "$repo" rev-parse --short HEAD 2>/dev/null || echo '?')"
  note "$E2E_NAME: root $root; the steps run inside $wrapper"
  units_before=$(units) || { rmdir -- "$root"; fail "cannot read the live user units, so 'unchanged' cannot be checked: $(oneline "$units_before")"; }
  entries_before=$(entries)
  note "$E2E_NAME: live user units before (hc-*, dshd*, herdr*):"
  note "$(printf '%s\n' "$units_before" | sed 's/^/  /')"
  note "$E2E_NAME: entries of the real /run/user/$uid/{herdr-core,agency-floor} before:"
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
  units_read=1; units_after=$(units) || units_read=0
  entries_after=$(entries)
  bad=0
  if [ -n "$left" ]; then note "LEAK: processes of the test tree still run on the host: $left"; bad=1; else note "ok: no process on the host carries $MARK=$root"; fi
  if [ "$units_read" = 0 ]; then note "FAIL: cannot read the live user units, so 'unchanged' cannot be checked after the run: $(oneline "$units_after")"; bad=1
  elif [ "$units_after" = "$units_before" ]; then note "ok: the live user units are identical before and after"; else
    note "CHANGED: the live user units differ:"; note "$(diff <(printf '%s\n' "$units_before") <(printf '%s\n' "$units_after") || true)"; bad=1; fi
  if [ "$entries_after" = "$entries_before" ]; then note "ok: the real /run/user/$uid/{herdr-core,agency-floor} entries are identical before and after"; else
    note "CHANGED: the real /run/user/$uid entries differ:"; note "$(diff <(printf '%s\n' "$entries_before") <(printf '%s\n' "$entries_after") || true)"; bad=1; fi
  if [ "$keep" = 0 ]; then rm -rf -- "$root"; else note "$E2E_NAME: kept $root"; fi
  if [ "$code" = 0 ] && [ "$bad" = 0 ]; then note "$E2E_OK"; exit 0; fi
  note "${E2E_OK% OK} FAILED (steps $code, outer checks $bad)"
  [ "$code" = 0 ] && exit 1
  exit "$code"
fi

# ---------------------------------------------------------------- inner: the steps, inside runtime-test
inside || fail "not inside ~/.local/bin/runtime-test (pid 1 is $(cat /proc/1/comm 2>/dev/null)); run tests/e2e/$E2E_NAME.sh"
own_root=0
if [ -z "$root" ]; then
  own_root=1
  root=$(mktemp -d /var/tmp/ff-e2e-claude-XXXXXX)
  chmod 0700 "$root"
  note "$E2E_NAME: $(date -Is), root $root (inside runtime-test already: the outer host checks do not run)"
fi
for tool in jq curl node; do command -v "$tool" >/dev/null || fail "$tool is not on PATH"; done
node=$(readlink -f "$(command -v node)")
hcbin=$(readlink -f "${FLOOR_TEST_HC_BIN:-/etc/profiles/per-user/$(id -un)/bin/herdr-core}")
case "$hcbin" in "$HOME"/bin/*|"$HOME"/.local/share/herdr-core/*) fail "refusing the hand-installed hc at $hcbin" ;; esac
# A profile link, not its store path: the floor keeps no /nix/store entry for a worker (executor/brief.ts `inherited`).
claude=${E2E_CLAUDE_BIN:-$(command -v claude || true)}
# The shipped default recipe, read from the example itself (jsonc-parser, as floor-config.ts reads it), so this run follows it.
shipped=$(cd "$repo/packages/floor" && "$node" -e '
  const { parse } = require("jsonc-parser")
  const config = parse(require("node:fs").readFileSync(process.argv[1], "utf8"), [], { allowTrailingComma: true })
  process.stdout.write(JSON.stringify({ defaultRecipe: config.defaultRecipe, recipe: config.recipes?.[config.defaultRecipe] ?? null }))
' "$repo/packages/service/examples/floor.jsonc") || fail "could not read packages/service/examples/floor.jsonc"
[ "$(jq -r '.defaultRecipe + " " + (.recipe.harness // "none")' <<<"$shipped")" = "claude claude" ] \
  || fail "the shipped default recipe is not the claude recipe: $(jq -c '{defaultRecipe, harness: .recipe.harness}' <<<"$shipped")"
model=${E2E_CLAUDE_MODEL:-${E2E_DEFAULT_MODEL:-$(jq -r '.recipe.model // empty' <<<"$shipped")}}
[ -n "$model" ] || fail "the shipped claude recipe names no model and E2E_CLAUDE_MODEL is unset"
account=${E2E_CLAUDE_CONFIG_DIR:-$HOME/.claude-work}
grace=${E2E_STOP_GRACE:-5}
[[ "$grace" =~ ^[0-9]+$ ]] || fail "E2E_STOP_GRACE is '$grace', not a number of seconds"
# The session id the recipe passes, so the transcript is found by name, never by time among the account's other sessions.
session_id=$(cat /proc/sys/kernel/random/uuid)

hcdir="$root/hc"
floor="$root/floor"
mkdir -p "$hcdir"/{home,state,config/herdr-core,run} "$floor"/{state,config,work/profiles/floor,home}
# The default profile (bundle-core, bundle-base, bundle-chat) has no web bundle: this run reads the panel, so its profile
# is the default's with the web bundle added. bundle-chat's chat row binds the worker's transcript; its page row stays off.
printf '%s\n' '{"private":true,"type":"module","agency":{"profile":{"bundles":["@agency/bundle-core","@factory-floor/bundle-base","@factory-floor/bundle-chat","@factory-floor/bundle-web"]}}}' >"$floor/work/profiles/floor/package.json"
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
    sleep 0.2
  done
}
# env_names PID: the names (never the values) of a process's environment, one per line.
env_names() { { tr '\0' '\n' <"/proc/$1/environ"; } 2>/dev/null | sed 's/=.*//' | sort -u; }
# claude_screen: what the worker's screen shows now, through the floor's own worker.read.
claude_screen() { agq read "$worker" --lines 60 --json 2>/dev/null | jq -r '.text // empty' 2>/dev/null || true; }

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
note "== step 2: the gates (Claude version, the account's credentials by name, a fresh directory)"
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
mkdir -p /tmp/ff-overnight/e2e
cwd=/tmp/ff-overnight/e2e/claude-$(date +%Y%m%d-%H%M%S)-$RANDOM
[ ! -e "$cwd" ] || fail "$cwd exists already"
mkdir "$cwd"
hello=hello.txt
project=$(sed 's/[^A-Za-z0-9]/-/g' <<<"$cwd")
[ ! -e "$account/projects/$project" ] || fail "the account already has a project dir for $cwd"
note "ok: the worker's directory is the fresh $cwd (its Claude project dir will be projects/$project)"
[ ! -e "$account/projects/$project/$session_id.jsonl" ] || fail "the account already has a session $session_id"

# ---------------------------------------------------------------- 3. host and floor
note ""
note "== step 3: a host whose default recipe is the shipped claude recipe (changed as this script says), and bin/agency-service"
# The recipe is the shipped one, as read above, with these changes, each needed for the record:
# - argv[0] is this run's claude, CLAUDE_CONFIG_DIR this run's account, model E2E_CLAUDE_MODEL (default: the shipped one),
#   and cwd this run's directory;
# - AGENCY_MCP_LOG: Claude keeps the bridge's stderr to itself, so the bridge also writes its link lines to this file
#   (Claude passes its own environment, the recipe's env included, to the stdio server);
# - --session-id: a uuid this script made, so the transcript is the account's projects/<cwd>/<uuid>.jsonl, found by name
#   (the shipped recipe has no {sessionId}, and bundle-chat's reader leaves an argv that already names a session alone).
# HOME is the floor's own (passEnv), under the test root: Claude writes its MCP logs (~/.cache/claude-cli-nodejs), browser
# native-messaging manifests and a URL handler there, none of which belong in a real home.
recipe=$(jq -c --arg claude "$claude" --arg model "$model" --arg cwd "$cwd" --arg account "$account" --arg log "$mcp_log" \
  --arg session "$session_id" '.recipe | .argv[0] = $claude | .argv += ["--session-id", $session] | .model = $model | .cwd = $cwd
  | .env.CLAUDE_CONFIG_DIR = $account | .env.AGENCY_MCP_LOG = $log' <<<"$shipped" | jq -c --arg cwd "$cwd" --arg session "$session_id" "${E2E_RECIPE_JQ:-.}")
jq -n --arg cwd "$cwd" --argjson grace "$grace" --argjson recipe "$recipe" '{
  owner: { id: "tom", name: "Tom" }, defaultRecipe: "claude", cwd: $cwd, passEnv: ["HOME", "PATH"],
  executor: { watchSeconds: 2, resumeDelaySeconds: 0, infraAttempts: 1, stopGraceSeconds: $grace },
  recipes: { claude: $recipe } }' | jq --arg cwd "$cwd" "${E2E_HOST_JQ:-.}" >"$floor/config/floor.jsonc"
note "host: $floor/config/floor.jsonc, recipe claude (the shipped one with this run's paths):"
note "  argv $(jq -c .recipes.claude.argv "$floor/config/floor.jsonc")"
note "  model $(jq -c .recipes.claude.model "$floor/config/floor.jsonc"), env names $(jq -c '.recipes.claude.env | keys' "$floor/config/floor.jsonc")"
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
ag recipe check --json >/dev/null || fail "agency recipe check refused the claude recipe"
floor_id=$(agq whoami --json | jq -r .floor.id)
note "ok: floor $floor_id follows core $core_id; recipe claude passes agency recipe check"

# ---------------------------------------------------------------- shared steps of the scenarios
say_seen=''
# say_task TASK: `agency say`, then the one Ticket the floor admits by rule and its bound worker: sets ticket, worker, address, accepted.
say_task() {
  local said
  said=$(ag say "$1" --json)
  admitted() {
    agq ticket ls --json >"$root/tickets.json" || return 1
    ticket=$(jq -r --arg seen "$say_seen" '[.[] | select(.id as $i | ($seen | split(" ") | index($i)) == null)] | .[0].id // empty' "$root/tickets.json")
    [ -n "$ticket" ]
  }
  until_true "the Ticket the floor admits for trigger $(jq -r .trigger <<<"$said")" 60 admitted
  [ "$(jq -r --arg seen "$say_seen" '[.[] | select(.id as $i | ($seen | split(" ") | index($i)) == null)] | length' "$root/tickets.json")" = 1 ] \
    || fail "more than one new Ticket after one say: $(jq -c '[.[] | {id, title}]' "$root/tickets.json")"
  say_seen+="$ticket "
  accepted=$SECONDS
  note "ok: admitted by rule as Ticket $ticket at $(date +%T)"
  bound() { agq ticket show "$ticket" --json >"$root/show.json" && jq -e '.binding.address != null or .ticket.ended != null' "$root/show.json" >/dev/null; }
  until_true "a bound worker for $ticket" 60 bound
  jq -e '.ticket.ended == null' "$root/show.json" >/dev/null || fail "Ticket $ticket ended before its worker ran: $(jq -c .ticket.ended "$root/show.json")"
  worker=$(jq -r .binding.name "$root/show.json")
  address=$(jq -r .binding.address "$root/show.json")
  note "\$ agency ticket show $ticket --json   -> binding $(jq -c '.binding | {state, name, address, recipe}' "$root/show.json")"
}
# trust_if_shown SCREEN: the person's answer to Claude's folder-trust dialog, once (as claude-worker.sh does: its cursor starts on
# "No, exit", so move to Yes, and press Enter only when the screen shows the cursor there).
trust_pressed=0
trust_if_shown() {
  [ "$trust_pressed" = 0 ] || return 0
  grep -qiE 'yes, i trust this folder' <<<"$1" || return 0
  note "+$((SECONDS - accepted))s the folder-trust dialog is on the screen of $worker"
  # The cursor starts on "No, exit". A key typed while Claude still starts up can be lost, so each look that still shows the
  # cursor on No presses Down once more; Enter goes only when the screen shows the cursor on Yes ("never guess").
  local looks screen=$1
  for looks in 1 2 3 4 5 6; do
    if grep -qE '❯ *Yes, I trust this folder' <<<"$screen"; then break; fi
    grep -qE '❯ *No, exit' <<<"$screen" || { sleep 1; screen=$(claude_screen); continue; }
    hc keys "$address" down >/dev/null || fail "hc keys $address down failed"
    sleep 2
    screen=$(claude_screen)
  done
  grep -qE '❯ *Yes, I trust this folder' <<<"$screen" || fail "the trust dialog's cursor never reached Yes: $(grep -E '❯' <<<"$screen" | head -2)"
  hc keys "$address" enter >/dev/null || fail "hc keys $address enter failed"
  trust_pressed=1
  note "+$((SECONDS - accepted))s the person moved the cursor to Yes and pressed Enter once"
}
# transcript_of SESSION: the path of the account's transcript of this run's session.
transcript_of() { printf '%s/projects/%s/%s.jsonl' "$account" "$project" "$1"; }

# e2e_stop: step 7, the end of every claude-*.sh run (the same as claude-worker.sh): SIGTERM ends the floor, the core stops, nothing is left.
e2e_stop() {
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
  # A process Claude started that outlived it carries the test tree's marker, since hc gives its terminals the core's
  # environment. One kind is the sandbox's own (measured, G1 runs 03:15 and 03:17): the private /run/user has no session
  # bus, so a D-Bus client in Claude autolaunches `dbus-daemon --session --fork`, which outlives it. On the live runtime the
  # bus exists and none starts. Those are named and stopped here; anything else left fails the run.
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
  note "evidence: floor $floor_id on core $core_id; ${E2E_EVIDENCE:-}; cwd $cwd"
  note "STEPS OK"
  if [ "$own_root" = 1 ]; then note "$E2E_OK (inside runtime-test; the outer host checks ran only for a direct run)"; fi
  return 0
}
