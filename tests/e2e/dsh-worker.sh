#!/usr/bin/env bash
# tests/e2e/dsh-worker.sh: one real dsh worker through the floor and the chat page, on a private hc core, its model served
# by Gufo (the local inference API, qwen3.8-flash-next on strix-coordinator: no subscription is spent).
#
#   tests/e2e/dsh-worker.sh [--transcript FILE] [--keep] [--seconds N]
#
#   --transcript FILE  also write the transcript (every command, the answers that prove each step) to FILE, and the
#                      floor's own log beside it as <FILE without .txt>-floor.log. E2E_TRANSCRIPT=FILE does the same.
#   --keep             leave the test root (/var/tmp/ff-e2e-dsh-*: the private DSH_HOME and its session log) in place.
#   --seconds N        how long the worker may take, from its accept to its Ticket's end (default 600).
#
# E2E_DSH_BIN (default: dsh on PATH, the fleet wrapper) and E2E_GUFO_URL (default http://strix-coordinator:8731, where
# the fleet's dsh policy points its `gufo` provider) pick the program and the endpoint the gate checks. The model is the one
# packages/service/examples/dsh-gufo.patch.yml names: the worker runs with that shipped patch, as the example recipe does. Gufo needs no credential: the fleet wrapper exports its public dummy bearer.
#
# What was measured on dsh 0.2.2-rc.5 (H1, 26 Nov 2026) and shapes the recipe below:
# - the fleet wrapper boots only the profiles headless, sdk, acp, herdr, mnemon, native and zen: `dsh tui` is refused, so
#   the worker runs `dsh headless <brief>` (one task, then exit) in its hc terminal;
# - DSH_ROUTE=gufo fails (UNSUPPORTED_REASONING_EFFORT: its route sets reasoningEffort high on a model the policy declares
#   without efforts), so the recipe passes examples/dsh-gufo.patch.yml: provider gufo, the model, no reasoning effort;
# - the approval policy `ask` has nobody to ask in headless: the recipe passes --approval-policy never (the sandbox stays
#   workspace-write; DSH_PERMISSION_MODE=danger-full-access is what the wrapper refuses);
# - dsh's bash runs under dsh-bwrap, which masks /run/user/<uid>: a worker cannot reach a control socket there. This floor
#   listens at $AGENCY_FLOOR_SOCKET under the test root instead, and every worker gets the worker-only socket beside it
#   (`floor.worker.sock`, R22): the run asserts that the dsh process's AGENCY_FLOOR_SOCKET is that one, that a tokenless
#   hello there is refused, and that SIGTERM removes it;
# - DSH_KEY_SLOT past the last key slot: the wrapper then exports no provider key at all (it says so on stderr, names only);
#   the floor refuses credential-shaped names in a recipe's env, so the slot goes in argv through env(1);
# - dsh's tools never pass on a name like /KEY|PASSWORD|SECRET|TOKEN/i (dsh-subprocess's scrub), so its bash has no
#   AGENCY_FLOOR_TOKEN_FILE: `agency report` reads the same path from AGENCY_FLOOR_LAUNCH_FILE since this WP;
# - dsh-bwrap mounts a tmpfs over /tmp: a checkout under /tmp (a worktree) is hidden from the worker's bash, so the recipe
#   then lists it in sandbox-policy's additionalWritableRoots (headless --add-dir is refused: the fleet policy's
#   sandbox-policy row drops headlessStartup), which makes it writable to the worker: the run fails if its git status moved;
# - dsh headless exits as soon as it has answered, right after its report: its terminal was gone within 2 s, before the
#   next look at the page (run at 03:50). The run's recipe sets "keep": true, so the ended terminal stays in the core and
#   the ended conversation is read from /chat/ after the Ticket's end; the script then removes it (hc rm);
# - the process hc sees in front is node renamed `dsh` (`dsh --expose-internals …/@deepseek-ai/dsh/lib/bin.js --profile
#   headless …`), which reader-dsh's isDshProcess takes since this WP.
#
# Outside ~/.local/bin/runtime-test it records the live user units (hc-*, dshd*, herdr*) and the entries of the real
# /run/user/<uid>/{herdr-core,agency-floor}, runs itself inside the wrapper (through scripts/with-node), and afterwards
# checks that both are unchanged and that no process of the test tree is left on the host (as tests/e2e/proof.sh does).
# Inside the wrapper it runs the steps:
#   1. asserts the private runtime, starts a private herdr-core (the fleet 0.1.22) from a cleared environment, and follows
#      its events (`hc events`) from the start;
#   2. the gates: dsh on PATH and its version, Gufo lists the model, a private DSH_HOME under the test root (never under
#      /tmp, which the wrapper refuses), a fresh /tmp/ff-overnight/e2e/dsh-<ts>; and the wrapper refuses `tui`;
#   3. writes a host whose recipe dsh-gufo runs the worker as above, adds bundle-chat to the floor's profile with
#      `agency plugin add`, and starts bin/agency-service as factory-floor.service does (plus AGENCY_FLOOR_SOCKET);
#   4. `agency say` the task (write hello.txt, then run `"$AGENCY_BIN" report ready …` with its bash tool) and a person's
#      accept with that recipe;
#   5. watches the worker: each second the Ticket, `hc get` (status, floor.* and floor.chat.* labels, the foreground argv)
#      and GET /chat/api/<worker>/snapshot (turns, source, bound); a failed or blocked report ends the attempt;
#   6. the Ticket ends completed by the worker's own ready report, hello.txt holds one line, the terminal is kept ended; the
#      chat plugin bound the worker (floor.chat.harness=dsh, floor.chat.session = the session in the private DSH_HOME,
#      floor.chat.config = that DSH_HOME), a snapshot had turns from dsh-v4 (reader-dsh), and one of them holds the report
#      command and, after dsh's exit, its result; reader-dsh's corpus check reads the session log with no malformed, unknown
#      or refused record, and the log holds the report call's tool/result and then turn/end (I1: the floor waits for a
#      program with no OSC 7501 to exit, at most stopGraceSeconds, before it kills it); the dsh process carried no provider
#      key name but the public GUFO_API_KEY; hc's finished event is dsh's own exit, not a kill; the kept terminal is removed;
#   7. SIGTERM ends the floor with 0; the core stops; no process of the test tree is left.
# It exits 0 only when every step held. Each run is one dsh session on Gufo; no spec runs it (./check-runtime never needs
# strix-coordinator).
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
    -h|--help) sed -n '2,61p' "$self"; exit 0 ;;
    *) echo "dsh-worker: unknown argument $1 (try --help)" >&2; exit 2 ;;
  esac
done
[[ "$attempt_seconds" =~ ^[0-9]+$ ]] || { echo "dsh-worker: --seconds takes a number" >&2; exit 2; }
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
  [ -x "$wrapper" ] || { echo "dsh-worker: $wrapper is missing; this never runs against the live runtime" >&2; exit 1; }
  units() { systemctl --user list-units 'hc-*' 'dshd*' 'herdr*' --all --no-legend --plain --no-pager 2>&1 || true; }
  entries() { find "/run/user/$uid/herdr-core" "/run/user/$uid/agency-floor" -maxdepth 1 -printf '%p %y %i %T@\n' 2>/dev/null | sort || true; }
  # The live floor (factory-floor.service) owns the real agency-floor/ entries: its manager may restart it while this
  # runs, which makes a new socket there. Its InvocationID and MainPID say whether that happened (as in proof.sh).
  live_floor() { systemctl --user show factory-floor.service -p InvocationID -p MainPID 2>/dev/null | sort | paste -sd' ' || true; }
  live_listens() { [ "${1:-0}" != 0 ] && ss -xlpn 2>/dev/null | grep -F " /run/user/$uid/agency-floor/floor.sock " | grep -qF "pid=$1,"; }
  root=$(mktemp -d /var/tmp/ff-e2e-dsh-XXXXXX)
  chmod 0700 "$root"
  if [ -n "$transcript" ]; then : >"$transcript"; fi
  note "dsh-worker: $(date -Is) on $(hostname), checkout $repo at $(git -C "$repo" rev-parse --short HEAD 2>/dev/null || echo '?')"
  note "dsh-worker: root $root; the steps run inside $wrapper"
  units_before=$(units)
  entries_before=$(entries)
  live_before=$(live_floor)
  note "dsh-worker: live user units before (hc-*, dshd*, herdr*):"
  note "$(printf '%s\n' "$units_before" | sed 's/^/  /')"
  note "dsh-worker: entries of the real /run/user/$uid/{herdr-core,agency-floor} before:"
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
  if [ "$keep" = 0 ]; then rm -rf -- "$root"; else note "dsh-worker: kept $root"; fi
  if [ "$code" = 0 ] && [ "$bad" = 0 ]; then note "DSH WORKER OK"; exit 0; fi
  note "DSH WORKER FAILED (steps $code, outer checks $bad)"
  [ "$code" = 0 ] && exit 1
  exit "$code"
fi

# ---------------------------------------------------------------- inner: the steps, inside runtime-test
inside || fail "not inside ~/.local/bin/runtime-test (pid 1 is $(cat /proc/1/comm 2>/dev/null)); run tests/e2e/dsh-worker.sh"
own_root=0
if [ -z "$root" ]; then
  own_root=1
  root=$(mktemp -d /var/tmp/ff-e2e-dsh-XXXXXX)
  chmod 0700 "$root"
  note "dsh-worker: $(date -Is), root $root (inside runtime-test already: the outer host checks do not run)"
fi
for tool in jq curl node; do command -v "$tool" >/dev/null || fail "$tool is not on PATH"; done
node=$(readlink -f "$(command -v node)")
hcbin=$(readlink -f "${FLOOR_TEST_HC_BIN:-/etc/profiles/per-user/$(id -un)/bin/herdr-core}")
case "$hcbin" in "$HOME"/bin/*|"$HOME"/.local/share/herdr-core/*) fail "refusing the hand-installed hc at $hcbin" ;; esac
# A profile link, not its store path: the floor keeps no /nix/store entry for a worker (executor/brief.ts `inherited`).
dsh=${E2E_DSH_BIN:-$(command -v dsh || true)}
model_patch="$repo/packages/service/examples/dsh-gufo.patch.yml"
model=$(sed -n 's/^ *model: *//p' "$model_patch" 2>/dev/null | head -1)
gufo=${E2E_GUFO_URL:-http://strix-coordinator:8731}

hcdir="$root/hc"
floor="$root/floor"
dshhome="$root/dsh-home"
root_patch="$root/sandbox.patch.yml"
mkdir -p "$hcdir"/{home,state,config/herdr-core,run} "$floor"/{state,config,work/profiles/floor,home}
# The default profile has no web bundle: this run reads the panel, so its profile lists the web bundle itself.
printf '%s\n' '{"private":true,"type":"module","agency":{"profile":{"bundles":["@agency/bundle-core","@factory-floor/bundle-base","@factory-floor/bundle-web"]}}}' >"$floor/work/profiles/floor/package.json"
chmod 0700 "$hcdir/run" "$floor/state" "$floor/home"
floor_log="$root/floor.log"
floor_pid=''
events_pid=''
# The floor's control socket, outside /run/user/<uid>: dsh-bwrap masks that directory from the worker's bash.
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
note "== step 2: the gates (dsh, Gufo serving the model, a private DSH_HOME, a fresh directory)"
[ -n "$dsh" ] && [ -x "$dsh" ] || fail "no dsh program (E2E_DSH_BIN or dsh on PATH)"
case "$dsh" in /*) ;; *) fail "the dsh program $dsh is not an absolute path" ;; esac
dsh_version=$("$dsh" --version 2>/dev/null | head -1)
note "ok: $dsh is dsh $dsh_version"
models=$(curl -sS -m 15 "$gufo/v1/models" 2>"$root/gufo.err") || fail "Gufo at $gufo does not answer: $(head -c 200 "$root/gufo.err")"
jq -e --arg m "$model" 'any(.data[]; .id == $m)' <<<"$models" >/dev/null || fail "Gufo at $gufo does not list $model"
note "\$ curl -s $gufo/v1/models   -> lists $model (state $(jq -r --arg m "$model" '.data[] | select(.id == $m) | .status.value // "?"' <<<"$models"))"
case "$dshhome/" in /tmp/*|"${TMPDIR:-/tmp}"/*) fail "DSH_HOME $dshhome is under /tmp or TMPDIR, which the fleet wrapper refuses" ;; esac
mkdir -m 0700 "$dshhome"
note "ok: DSH_HOME is the private $dshhome (never ~/.dsh; under /var/tmp, not /tmp)"
mkdir -p /tmp/ff-overnight/e2e
cwd=/tmp/ff-overnight/e2e/dsh-$(date +%Y%m%d-%H%M%S)
[ ! -e "$cwd" ] || fail "$cwd exists already"
mkdir "$cwd"
note "ok: the worker's directory is the fresh $cwd"
set +e
refused=$(cd "$cwd" && env DSH_HOME="$dshhome" "$dsh" tui --dump-config 2>&1 >/dev/null)
refused_code=$?
set -e
note "\$ dsh tui --dump-config   -> exit $refused_code: $(head -1 <<<"$refused")"
[ "$refused_code" = 2 ] || fail "the fleet wrapper did not refuse the tui profile (exit $refused_code); the recipe's reason is gone"
# dsh-bwrap's --tmpfs /tmp hides a checkout under /tmp from the worker's bash, and with it $AGENCY_BIN.
extra_root=''
case "$repo/" in
  /tmp/*|"${TMPDIR:-/tmp}"/*)
    extra_root=$repo
    command -v git >/dev/null || fail "git is not on PATH (needed to watch the checkout the worker can write)"
    git -C "$repo" status --porcelain >"$root/repo-status-before" || fail "git status of $repo failed"
    note "note: the checkout $repo is under /tmp, hidden from dsh's bash: the worker's patch adds it as a writable root; its git status is recorded ($(grep -c . "$root/repo-status-before" || true) entries)" ;;
esac
[ -n "$model" ] || fail "no model in $model_patch"
note "the worker's model patch (shipped, as the example recipe passes it) $model_patch: model $model, provider $(sed -n 's/^ *provider: *//p' "$model_patch")"
patches=("--patch" "$model_patch")
if [ -n "$extra_root" ]; then
  cat >"$root_patch" <<YAML
# This checkout is under /tmp, which dsh-bwrap hides from the worker's bash; \$AGENCY_BIN lives in it.
- id: sandbox-policy
  config:
    mode: workspace-write
    additionalWritableRoots: ["$extra_root"]
YAML
  patches+=("--patch" "$root_patch")
  note "the run's own sandbox patch $root_patch:"
  note "$(sed 's/^/  /' "$root_patch")"
fi
patches_json=$(printf '"%s", ' "${patches[@]}")

# ---------------------------------------------------------------- 3. host and floor
note ""
note "== step 3: a host with the dsh-gufo recipe, bundle-chat in the profile, and bin/agency-service"
cat >"$floor/config/floor.jsonc" <<JSON
// floor.jsonc of the dsh-on-Gufo e2e run: one recipe, dsh headless on Gufo's $model.
{
  "owner": { "id": "tom", "name": "Tom" },
  "defaultRecipe": "dsh-gufo",
  "cwd": "$cwd",
  "passEnv": ["HOME", "PATH"],
  "executor": { "watchSeconds": 2, "resumeDelaySeconds": 0, "infraAttempts": 1 },
  "recipes": {
    "dsh-gufo": {
      "harness": "dsh",
      "model": "$model",
      "cwd": "$cwd",
      "argv": ["/run/current-system/sw/bin/env", "DSH_KEY_SLOT=99", "$dsh", "headless",
               $patches_json"--approval-policy", "never", "{brief}"],
      "env": { "DSH_HOME": "$dshhome", "AGENCY_BIN": "$repo/bin/agency", "AGENCY_NODE": "$node" },
      "reportsStatus": false,
      "keep": true,
      "maxWorkers": 1,
      "use_when": "the dsh-on-Gufo end-to-end run",
      "caveat": "one headless dsh task on Gufo; it reports by running agency report with its bash tool"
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
  "$repo/bin/agency-service" >"$floor_log" 2>&1 &
floor_pid=$!
note "\$ bin/agency-service &   (FACTORY_FLOOR_* under $floor, FACTORY_FLOOR_PORT=0, HC_SOCKET of the private core, AGENCY_FLOOR_SOCKET=$floor_socket): pid $floor_pid"
status_ready() { agq status --json >"$root/status.json" && jq -e '.hc.connected == true' "$root/status.json" >/dev/null; }
until_true "agency status with hc connected" 60 status_ready
if grep -q 'start_failed' "$floor_log"; then fail "a row failed to start: $(grep -m1 start_failed "$floor_log")"; fi
[ "$(jq -r .hc.core "$root/status.json")" = "$core_id" ] || fail "the floor follows another core than $core_id"
web_port=$(jq -r '.web.port // empty' "$root/status.json")
[ -n "$web_port" ] && [ "$web_port" != 3082 ] || fail "the floor's web port is '${web_port:-none}' (3082 is the live floor's)"
ag recipe check --json >/dev/null || fail "agency recipe check refused dsh-gufo"
floor_id=$(agq whoami --json | jq -r .floor.id)
got=$(http /chat/api/workers)
[[ "$got" == 200\ application/json* ]] || fail "/chat/api/workers answered $got (is bundle-chat in the profile?)"
note "\$ curl -s http://127.0.0.1:$web_port/chat/api/workers   -> $got $(head -c 200 "$root/body")"
note "ok: floor $floor_id follows core $core_id on web port $web_port; recipe dsh-gufo passes agency recipe check; /chat/ is mounted"
# R22: the worker-only socket listens beside the floor's, and the person's tokenless hello is refused there.
worker_socket_path="${floor_socket%.sock}.worker.sock"
[ -S "$worker_socket_path" ] || fail "no worker-only socket at $worker_socket_path"
set +e
refused=$(env -i "${person_env[@]}" "$repo/bin/agency" --socket "$worker_socket_path" say 'accept anything' 2>&1)
refused_exit=$?
set -e
[ "$refused_exit" = 13 ] || fail "agency say on the worker socket exited $refused_exit, not 13 (forbidden): $refused"
note "ok: R22: the worker-only socket $worker_socket_path refuses the person's tokenless hello: agency say exits 13: $(head -c 200 <<<"$refused")"

# ---------------------------------------------------------------- 4. the task, accepted by a person
note ""
note "== step 4: agency say the task; a person accepts it with --recipe dsh-gufo"
task='Create a file named hello.txt in the current directory whose whole content is the single line: hello from dsh. '
task+='Then run this exact command with your bash tool: "$AGENCY_BIN" report ready "wrote hello.txt" '
task+='(it tells the floor you are done). Do nothing else.'
said=$(ag say "$task" --json)
say_trigger=$(jq -r .trigger <<<"$said")
candidate_for() { agq eval ls --json >"$root/evals.json" && jq -e --arg want "$1" '[.[] | select(any(.triggers[]; .id == $want))] | length == 1' "$root/evals.json" >/dev/null; }
until_true "the say candidate" 30 candidate_for "$say_trigger"
eval_id=$(jq -r --arg want "$say_trigger" '.[] | select(any(.triggers[]; .id == $want)) | .evalId' "$root/evals.json")
decided=$(ag eval decide "$eval_id" --accept --title 'dsh hello' --scope 'write hello.txt with one line, then report ready' \
  --reason 'the H1 dsh-on-Gufo run' --recipe dsh-gufo --json)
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
dsh_env='' worker_socket='' front_argv='' chat_labels='' last_status='' last_snap='' max_turns=0 ended=0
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
      if [ "${front_argv%% *}" = dsh ]; then
        dsh_env=$(env_names "$pid" | tr '\n' ' ')
        # R22: the one value read from the worker's environment; it is a path.
        worker_socket=$({ tr '\0' '\n' <"/proc/$pid/environ"; } 2>/dev/null | sed -n 's/^AGENCY_FLOOR_SOCKET=//p' | head -1)
        note "+$((SECONDS - accepted_at))s R22: the worker's AGENCY_FLOOR_SOCKET is $worker_socket"
        note "+$((SECONDS - accepted_at))s hc's foreground process (pid $pid): $front_argv"
        note "+$((SECONDS - accepted_at))s its environment names: $dsh_env"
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
# The ended conversation, from the kept terminal: the page reads it from the floor.chat.* labels once dsh has exited.
report_part() { jq -e '[.conversation.turns[].parts[]? | select(.kind == "tool") | (.input // "") | strings | select(test("report ready"))] | length >= 1' "$1" >/dev/null 2>&1; }
ended_read() {
  local code
  code=$(curl -sS -m 3 -o "$root/snap.json" -w '%{http_code}' "http://127.0.0.1:$web_port/chat/api/$worker/snapshot" 2>>"$root/curl.err" || echo 000)
  [ "$code" = 200 ] && report_part "$root/snap.json" && cp "$root/snap.json" "$root/snapshot-ended.json"
}
until_true "a snapshot of the ended $worker holding its report call" 30 ended_read
# The call is on the page; its result may come a look later (the follower reads the log's last records after dsh exits).
answered() { jq -e '[.conversation.turns[].parts[]? | select(.kind == "tool") | select((.input // "") | test("report ready")) | (.output // "") | select(test("reported ready"))] | length >= 1' "$root/snapshot-ended.json" >/dev/null 2>&1; }
for _ in 1 2 3 4 5 6 7 8 9 10; do answered && break; sleep 1; ended_read || true; done
# I1: dsh writes the report call's result before it exits, and the floor no longer kills it first (no OSC 7501: the stop
# waits for hc's finished, at most stopGraceSeconds), so the page must show the result.
answered || fail "the page shows the report call without its result (reported ready), 10 s after the end: $(jq -c '[.conversation.turns[].parts[]? | select(.kind == "tool") | {name, output: ((.output // "") | .[0:80])}]' "$root/snapshot-ended.json")"
note "ok: the page shows the report call with its result: $(jq -c '[.conversation.turns[].parts[]? | select(.kind == "tool") | select((.input // "") | test("report ready")) | {name, output: ((.output // "") | .[0:120])}] | .[0]' "$root/snapshot-ended.json")"
cp "$root/snapshot-ended.json" "$root/snapshot-max.json"
note "+$((SECONDS - accepted_at))s GET /chat/api/$worker/snapshot after the end: $(jq -c '{turns: (.conversation.turns | length), source: .conversation.source, bound: .worker.bound, status: .worker.status, rev}' "$root/snapshot-ended.json")"

# ---------------------------------------------------------------- 6. the evidence
note ""
note "== step 6: the Ticket, hello.txt, the chat page's binding and turns, the session log"
note "\$ agency ticket show $ticket --json   -> ended $(jq -c .ticket.ended "$root/show.json"), report $(jq -c '.ticket.assignments[-1].report' "$root/show.json")"
[ "$(jq -r .ticket.ended.outcome "$root/show.json")" = completed ] || fail "Ticket $ticket ended $(jq -c .ticket.ended "$root/show.json"), not completed"
[ "$(jq -r '.ticket.assignments[-1].report.state' "$root/show.json")" = ready ] || fail "the last Assignment has no ready report"
# I1: the floor no longer kills dsh right after its report; it waits for dsh's own exit, at most stopGraceSeconds (5).
ended_at=$SECONDS
term_ended() { local state; state=$(hc get "$address" 2>/dev/null | jq -r '.state // empty' 2>/dev/null) && [ -n "$state" ] && [ "$state" != live ]; }
until_true "end of terminal $address after the Ticket's end" 30 term_ended
note "+$((SECONDS - accepted_at))s terminal $address ended, $((SECONDS - ended_at))s after the page showed the report's result"
kept=$(hc get "$address" 2>/dev/null | jq -c '{state, finished: (.finished // null), labels: (.labels // {} | with_entries(select(.key | startswith("floor.chat."))))}' 2>/dev/null || true)
[ -n "$kept" ] && [ "$(jq -r .state <<<"$kept")" != live ] || fail "terminal $address is not kept ended (keep: true): ${kept:-gone}"
note "ok: Ticket $ticket completed on a ready report; terminal $address is kept ended: $kept"
[ "$worker_socket" = "$worker_socket_path" ] || fail "the worker's AGENCY_FLOOR_SOCKET is '${worker_socket:-unset}', not the worker-only $worker_socket_path"
note "ok: R22: the worker's AGENCY_FLOOR_SOCKET is the worker-only $worker_socket_path, and its report went through it"
[ -f "$cwd/hello.txt" ] || fail "$cwd/hello.txt does not exist"
note "\$ cat $cwd/hello.txt   -> $(head -c 200 "$cwd/hello.txt" | jq -Rsc .) ($(wc -l <"$cwd/hello.txt") newline(s), $(wc -c <"$cwd/hello.txt") bytes)"
[ "$(grep -c . "$cwd/hello.txt")" = 1 ] || fail "hello.txt does not hold exactly one line"
note "ok: hello.txt holds one line; the folder holds: $(ls -A "$cwd" | tr '\n' ' ')"

# The chat plugin's binding: the labels it wrote, against the session the worker's dsh wrote in the private DSH_HOME.
[ -n "$front_argv" ] || fail "hc never showed a dsh process in front of $address"
[ -n "$chat_labels" ] || fail "the chat plugin never wrote floor.chat.* labels on $address"
label_session=$(jq -r '."floor.chat.session" // empty' <<<"$chat_labels")
[ "$(jq -r '."floor.chat.harness" // empty' <<<"$chat_labels")" = dsh ] || fail "floor.chat.harness is not dsh: $chat_labels"
[ "$(jq -r '."floor.chat.config" // empty' <<<"$chat_labels")" = "$dshhome" ] || fail "floor.chat.config is not the private DSH_HOME: $chat_labels"
logs=$(find "$dshhome/sessions" -mindepth 3 -maxdepth 3 -name 'session.v4.jsonl*' 2>/dev/null | sort)
note "session logs in the private DSH_HOME: $(printf '%s\n' "$logs" | sed "s|^$dshhome/||" | tr '\n' ' ')"
[ "$(grep -c . <<<"$logs")" = 1 ] || fail "the private DSH_HOME holds $(grep -c . <<<"$logs") session logs, not one"
log_session=$(basename "$(dirname "$logs")")
[ "$label_session" = "$log_session" ] || fail "floor.chat.session $label_session is not the session dsh wrote ($log_session)"
note "ok: the chat plugin bound $worker to dsh session $log_session (floor.chat.harness=dsh, floor.chat.config=$dshhome)"
[ -f "$root/snapshot-max.json" ] || fail "no snapshot of /chat/api/$worker answered 200"
turns=$(jq '.conversation.turns | length' "$root/snapshot-max.json")
source=$(jq -r '.conversation.source' "$root/snapshot-max.json")
[ "$turns" -ge 1 ] || fail "the fullest snapshot of $worker has no turns"
[ "$source" = dsh-v4 ] || fail "the snapshot's source is $source, not dsh-v4 (reader-dsh's)"
note "the fullest snapshot ($root/snapshot-max.json): $turns turn(s), source $source; its parts by kind: $(jq -r '[.conversation.turns[] | .. | objects | select(has("kind")) | .kind] | group_by(.) | map("\(.[0])×\(length)") | join(" ")' "$root/snapshot-max.json" 2>/dev/null)"
reported=$(jq -r '[.conversation.turns[].parts[]? | select(.kind == "tool") | (.input // "") | strings | select(test("report ready"))] | length' "$root/snapshot-max.json")
[ "${reported:-0}" -ge 1 ] || fail "no tool part on the chat page holds the worker's report command (the page read $turns turn(s))"
note "ok: a tool part on the chat page holds the worker's own report command: $(jq -c '[.conversation.turns[].parts[]? | select(.kind == "tool") | select((.input // "") | test("report ready")) | {name, summary, output: ((.output // "") | .[0:120])}] | .[0]' "$root/snapshot-max.json")"
note "the worker's tool calls on the chat page, in order: $(jq -r '[.conversation.turns[].parts[]? | select(.kind == "tool") | "\(.name): \(.summary // "" | .[0:60])"] | join(" | ")' "$root/snapshot-max.json")"
if [ -n "$transcript" ]; then cp "$root/snapshot-max.json" "${transcript%.txt}-snapshot.json"; fi
corpus=$(node "$repo/packages/chat/reader-dsh/bin/corpus-check.mjs" --root "$dshhome/sessions" --limit 5 2>&1) || fail "reader-dsh's corpus check failed: $corpus"
note "\$ node packages/chat/reader-dsh/bin/corpus-check.mjs --root $dshhome/sessions"
note "$(sed 's/^/  /' <<<"$corpus")"
grep -q 'malformed=0 unknown=0 refused=0' <<<"$corpus" || fail "reader-dsh did not read the session log cleanly"
log_models=$(grep -o '"model":"[^"]*"' "$logs" | sort -u | tr '\n' ' ' || true)
note "models named in the session log: ${log_models:-none}"
grep -qF "\"model\":\"$model\"" "$logs" || fail "the session log does not name $model"
grep -qF '"provider":"gufo"' "$logs" || fail "the session log does not name the provider gufo"
note "ok: the session log names provider gufo and model $model on every request it records"
# I1 (H1 defect A): after the report call the log holds its tool/result and then a turn/end; a kill right after the
# report left it ending at job/registered.
after=$(jq -sc '
  to_entries as $all
  | ([$all[] | select(.value.type == "tool/call" and ((.value.data.arguments // "") | test("report ready"))) | {i: .key, id: .value.data.callId}] | last) as $call
  | if $call == null then {call: null, last: ($all[-1].value.type)} else
      ([$all[] | select(.key > $call.i and .value.type == "tool/result"
          and ((.value.data.message.toolCallId // .value.data.message.source.callId) == $call.id))] | first | .key // null) as $result
      | {call: $call.id, call_line: ($call.i + 1), result_line: (if $result == null then null else $result + 1 end),
         turn_end_line: ([$all[] | select(.key > ($result // $call.i) and .value.type == "turn/end")] | first | if . == null then null else .key + 1 end),
         after: [$all[] | select(.key > $call.i) | .value.type], last: ($all[-1].value.type)}
    end' "$logs" 2>&1) || fail "the session log could not be read as JSON lines: $after"
note "the session log after the report call: $after"
[ "$(jq -r .call <<<"$after")" != null ] || fail "the session log holds no tool/call with the report command"
[ "$(jq -r .result_line <<<"$after")" != null ] || fail "the session log holds no tool/result for the report call (it ends at $(jq -r .last <<<"$after"))"
[ "$(jq -r .turn_end_line <<<"$after")" != null ] || fail "the session log holds no turn/end after the report's result (it ends at $(jq -r .last <<<"$after"))"
note "ok: the session log holds the report call's tool/result (line $(jq -r .result_line <<<"$after")) and then turn/end (line $(jq -r .turn_end_line <<<"$after")); its last record is $(jq -r .last <<<"$after")"
# The provider names the fleet wrapper exports from its key slots end so (…_API_KEY, HF_TOKEN, …_AI_TOKEN, the account id).
keys=$(tr ' ' '\n' <<<"$dsh_env" | grep -E '(API_KEY|_TOKEN|ACCOUNT_ID)$' | tr '\n' ' ' || true)
[ "$(tr -d ' ' <<<"$keys")" = GUFO_API_KEY ] || fail "the dsh process carried provider key names beyond GUFO_API_KEY: $keys"
note "ok: the dsh process carried no provider key name but GUFO_API_KEY (the wrapper's public dummy bearer for keyless Gufo)"

if [ -f "$root/repo-status-before" ]; then
  git -C "$repo" status --porcelain >"$root/repo-status-after"
  cmp -s "$root/repo-status-before" "$root/repo-status-after" || fail "the checkout $repo changed while the worker could write it: $(diff "$root/repo-status-before" "$root/repo-status-after" | head -5)"
  note "ok: the checkout's git status is unchanged after the run"
fi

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
finished=$(events | jq -c 'select(.type == "finished") | .data' | head -1)
note "finished event for $address: ${finished:-none}"
# I1: a worker with no OSC 7501 ends by its own exit inside the grace; a kill here means the stop did not wait for it.
[ "$(jq -r '.reason // empty' <<<"${finished:-null}")" != killed ] || fail "the floor killed $address after its report ($finished): dsh did not exit within the executor's stopGraceSeconds"
note ""
note "measured: dsh $dsh_version, model $model on $gufo; the foreground process: ${front_argv:0:160}…"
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
[ ! -e "$worker_socket_path" ] || fail "the worker-only socket $worker_socket_path is still there"
note "ok: the floor (pid $pid) exited 0 on SIGTERM and removed $floor_socket and $worker_socket_path"
errors=$(grep -c '\[E\]' "$floor_log" || true)
[ "$errors" = 0 ] || fail "the floor logged $errors errors: $(grep -m3 '\[E\]' "$floor_log")"
left=$(hc ls --all | jq -c '[.terminals[] | {address, name, state}]')
[ "$left" = '[]' ] || fail "terminals left on the private core: $left"
note "\$ hc server stop   -> $(hc server stop)"
gone() { [ -z "$(marked "$root")" ]; }
until_true "the end of every process of the test tree" 15 gone
note "ok: the private core listed no terminal before it stopped, and no process of the test tree is left in the sandbox"
note ""
note "evidence: floor $floor_id on core $core_id; Ticket $ticket, worker $worker ($address), dsh session $log_session, cwd $cwd"
note "STEPS OK"
if [ "$own_root" = 1 ]; then note "DSH WORKER OK (inside runtime-test; the outer host checks ran only for a direct run)"; fi
