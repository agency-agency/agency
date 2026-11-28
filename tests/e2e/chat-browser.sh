#!/usr/bin/env bash
# tests/e2e/chat-browser.sh: the chat page's own buttons, clicked in a real (headless) browser, on a private floor whose
# one worker is a real Claude (haiku), on a private hc core.
#
#   tests/e2e/chat-browser.sh [--out DIR] [--transcript FILE] [--keep] [--cwd DIR] [--sleep N] [--only interrupt] [--fake]
#
#   --out DIR          where the screenshots (NN-<step>.png) and the browser's report.json go (default: the test root's
#                      shots/, removed at the end unless --keep).
#   --transcript FILE  also write the transcript (every command, the answers that prove each step) to FILE, and the
#                      floor's own log beside it as <FILE without .txt>-floor.log. E2E_TRANSCRIPT=FILE does the same.
#   --keep             leave the test root (/var/tmp/ff-e2e-chat-browser-*) in place.
#   --cwd DIR          the worker's directory, one the account already trusts (default /tmp/ff-overnight/real-claude-cwd-2,
#                      trusted by C12): Claude starts with no folder-trust dialog and writes no trust entry. It writes
#                      i2-<time>.txt there.
#   --sleep N          how long the first prompt's long command runs (default 25): the window in which Steer and
#                      Queue+Cancel are pressed.
#   --only interrupt   one haiku turn: the brief itself is the long answer (a numbered list written with no tool), and the
#                      page presses only Interrupt, Stop it and reads Stopped (a retry of that step alone, inside the
#                      run's turn budget); no Ticket end.
#   --only live        (N3 spike) one haiku turn: the brief is a long text answer (a numbered list of 120 lines ending in
#                      LIVEEND, no tool); the page is only watched: its live preview shows the answer from the terminal's
#                      screen while the transcript holds none of it, grows, and goes once the turn lands; no Ticket end.
#   --fake             no subscription: the worker is packages/chat/e2e/fake-claude.mjs (one 20 s turn per prompt, Esc
#                      stops it with Claude's stop mark) with a private CLAUDE_CONFIG_DIR; implies --only interrupt unless
#                      --only live is given (then the fake draws `stream 30 LIVEEND`, a line every 400 ms, and writes the
#                      (E2E_FAKE_STREAM_LINES sets the 30; 60 is taller than hc's 40-row screen)
#                      N3b: the preview is opt-in per worker (the floor.chat.live label). --only live labels the bound
#                      worker floor.chat.live=1 with hc label; E2E_LIVE=off leaves it unlabelled, and the page must then
#                      show no preview while the answer streams and the floor log must hold no screen read. With --fake,
#                      E2E_PLANT=1 has the fake draw a fake Anthropic-shaped token on line 3 (built here, at run time);
#                      the preview must show [redacted] there and never the token.
#                      block to its transcript only at the end), and the page types the first prompt itself (the fake
#                      takes no brief).
#
# The program is E2E_CLAUDE_BIN (default: claude on PATH), the account E2E_CLAUDE_CONFIG_DIR (default ~/.claude-work),
# used in place: never read beyond the trust entry of --cwd, never copied. A full run spends five haiku turns: the floor's
# brief, then four prompts typed into the page (the steer joins the first one's running turn; the cancelled send is
# never typed); --only interrupt spends one. No spec runs it: ./check-runtime spends no subscription.
#
# Measured on Claude Code 2.1.33x with haiku (I2 run 1, 26 Nov 04:05), and why the prompts read as they do:
# - Claude Code blocks a standalone `sleep N` ("Blocked: standalone sleep 25. To wait for a condition, use Monitor ...");
#   haiku then ran it with run_in_background, which ends the turn at once while OSC 7501 keeps saying working ("1 shell
#   still running"). An Interrupt then has no running turn to stop and the page waits for a stop mark that never comes.
#   So the long command of message 1 (Steer, Queue+Cancel) is `timeout N tail -f /dev/null`, asked for in the
#   foreground, pre-allowed with Bash(timeout:*) and Bash(tail:*). The interrupted turn uses no tool at all (L1): its
#   answer is a numbered list of 400 lines ending in LATE, one foreground turn that streams for well over 10 s.
# - A steer typed into the running turn is queued by Claude (queue-operation enqueue: agent-queued) and taken in after
#   the tool's result (delivered); haiku followed it (ONE, then STEERED).
# - The page shows each turn's timestamp glued to its text ("…03:05:30.391ZONE"): read a reply from .prose, not the
#   turn's textContent.
# - Each claude process in the sandbox (the version gate's and the worker's) starts a `dbus-daemon --session` of its own
#   (no session bus there) that outlives it: step 7 names and ends what is left 20 s after the core stopped.
#
# Status (I2, 26 Nov): run 1 (the full run, with sleep) was green on Send, Steer, Queue+Cancel and the approval card
# (the Ticket completed, the file was written); its reply check missed "ONE" (the textContent bug above, since fixed)
# and its Interrupt met a backgrounded command. The one-turn retry (--only interrupt) never clicked: a syntax error in
# the driver's page expression (fixed), and the run's six haiku turns were then spent. --fake proved the same clicks
# through the floor, hc's interrupt and the stop mark (Stopped). L1 (26 Nov 04:27) made the interrupted turn a text-only
# list and ran --only interrupt on haiku (Claude Code 2.1.331), green: Stop it 5 s into the turn, the line read
# sending -> sent -> stopped 0.2 s later from the reader's stop mark, 9 list lines and no LATE, hc's status working then
# idle. The full run with the list prompt has not run on Claude. Receipts: the overnight journal's waves/I2.md,
# waves/L1.md, receipts/I2/, receipts/L1/.
#
# Outside ~/.local/bin/runtime-test it records the live user units (hc-*, dshd*, herdr*) and the entries of the real
# /run/user/<uid>/{herdr-core,agency-floor}, runs itself inside the wrapper (through scripts/with-node), and afterwards
# checks that both are unchanged and that no process of the test tree is left on the host (as tests/e2e/proof.sh does).
# Inside the wrapper it runs the steps:
#   1. asserts the private runtime, starts a private herdr-core (the fleet 0.1.22) from a cleared environment, and follows
#      its events (`hc events`) from the start;
#   2. the gates: claude on PATH, the account dir, the trusted cwd, a Chromium in /nix/store;
#   3. writes a host whose recipe claude-i2 runs Claude as the live claude-haiku recipe does (--permission-mode default,
#      the floor's {mcpConfig}, bundle-chat's {sessionId}) with Bash(timeout:*) and Bash(tail:*) pre-allowed besides the
#      report tool, adds
#      bundle-chat to the floor's profile with `agency plugin add`, and starts bin/agency-service as factory-floor.service
#      does, on web port 0;
#   4. `agency say` the brief (answer READY, then follow the page's messages; never report before the last one asks) and
#      admission by rule under that recipe; waits for the bound worker;
#   5. runs packages/chat/web/test/browser/chat-buttons.mjs: headless Chromium over the DevTools protocol on a pipe opens
#      http://127.0.0.1:<port>/chat/<worker> and, by real clicks: Send (the reply appears), Steer while the turn runs
#      (agent-queued, then delivered), Queue then Cancel before it is typed (the text comes back into the box), Interrupt
#      (the confirm, Stop it, Stopped), and an approval card for a Bash command (Allow); a screenshot at each step;
#   6. the Ticket ended completed on the worker's ready report, the approved command's file holds `i2`, the snapshot over
#      HTTP agrees with the page (the cancelled text is in no turn); then the kept terminal is removed;
#   7. SIGTERM ends the floor with 0; the core stops; no process of the test tree is left.
# It exits 0 only when every step held; a red page step is named in the browser's report.json and in the transcript.
set -euo pipefail

self=$(readlink -f "$0")
repo=$(cd "$(dirname "$self")/../.." && pwd)
uid=$(id -u)
MARK=FF_E2E_ROOT

transcript=${E2E_TRANSCRIPT:-}
keep=0
inner=0
root=''
out=''
given_cwd=${E2E_CLAUDE_CWD:-/tmp/ff-overnight/real-claude-cwd-2}
sleep_seconds=25
only=''
fake=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --out) out="$2"; shift 2 ;;
    --transcript) transcript="$2"; shift 2 ;;
    --keep) keep=1; shift ;;
    --cwd) given_cwd="$2"; shift 2 ;;
    --sleep) sleep_seconds="$2"; shift 2 ;;
    --only) only="$2"; shift 2 ;;
    --fake) fake=1; shift ;;
    --inner) inner=1; root="$2"; shift 2 ;;
    -h|--help) sed -n '2,74p' "$self"; exit 0 ;;
    *) echo "chat-browser: unknown argument $1 (try --help)" >&2; exit 2 ;;
  esac
done
[[ "$sleep_seconds" =~ ^[0-9]+$ ]] && [ "$sleep_seconds" -ge 10 ] || { echo "chat-browser: --sleep takes a number of seconds, at least 10" >&2; exit 2; }
if [ "$fake" = 1 ] && [ -z "$only" ]; then only=interrupt; fi
case "$only" in ''|interrupt|live) ;; *) echo "chat-browser: --only takes interrupt or live" >&2; exit 2 ;; esac
if [ -n "$transcript" ]; then
  mkdir -p "$(dirname "$transcript")"
  transcript=$(readlink -f "$transcript")
fi
if [ -n "$out" ]; then
  mkdir -p "$out"
  out=$(readlink -f "$out")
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
  [ -x "$wrapper" ] || { echo "chat-browser: $wrapper is missing; this never runs against the live runtime" >&2; exit 1; }
  units() { systemctl --user list-units 'hc-*' 'dshd*' 'herdr*' --all --no-legend --plain --no-pager 2>&1; }  # a failure is the caller's: an unreadable list is not an empty one
  entries() { find "/run/user/$uid/herdr-core" "/run/user/$uid/agency-floor" -maxdepth 1 -printf '%p %y %i %T@\n' 2>/dev/null | sort || true; }
  # The live floor (factory-floor.service) owns the real agency-floor/ entries: its manager may restart it while this
  # runs, which makes a new socket there. Its InvocationID and MainPID say whether that happened (as in proof.sh).
  live_floor() { systemctl --user show factory-floor.service -p InvocationID -p MainPID 2>/dev/null | sort | paste -sd' ' || true; }
  live_listens() { [ "${1:-0}" != 0 ] && ss -xlpn 2>/dev/null | grep -F " /run/user/$uid/agency-floor/floor.sock " | grep -qF "pid=$1,"; }
  root=$(mktemp -d /var/tmp/ff-e2e-chat-browser-XXXXXX)
  chmod 0700 "$root"
  if [ -n "$transcript" ]; then : >"$transcript"; fi
  note "chat-browser: $(date -Is) on $(hostname), checkout $repo at $(git -C "$repo" rev-parse --short HEAD 2>/dev/null || echo '?')"
  note "chat-browser: root $root; the steps run inside $wrapper"
  units_before=$(units) || { rmdir -- "$root"; fail "cannot read the live user units, so 'unchanged' cannot be checked: $(oneline "$units_before")"; }
  entries_before=$(entries)
  live_before=$(live_floor)
  note "chat-browser: live user units before (hc-*, dshd*, herdr*):"
  note "$(printf '%s\n' "$units_before" | sed 's/^/  /')"
  note "chat-browser: entries of the real /run/user/$uid/{herdr-core,agency-floor} before:"
  note "$(printf '%s\n' "$entries_before" | sed 's/^/  /')"
  args=(--inner "$root" --cwd "$given_cwd" --sleep "$sleep_seconds")
  if [ -n "$only" ]; then args+=(--only "$only"); fi
  if [ "$fake" = 1 ]; then args+=(--fake); fi
  if [ -n "$transcript" ]; then args+=(--transcript "$transcript"); fi
  if [ -n "$out" ]; then args+=(--out "$out"); fi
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
  if [ "$keep" = 0 ]; then rm -rf -- "$root"; else note "chat-browser: kept $root"; fi
  if [ "$code" = 0 ] && [ "$bad" = 0 ]; then note "CHAT BROWSER OK"; exit 0; fi
  note "CHAT BROWSER FAILED (steps $code, outer checks $bad)"
  [ "$code" = 0 ] && exit 1
  exit "$code"
fi

# ---------------------------------------------------------------- inner: the steps, inside runtime-test
inside || fail "not inside ~/.local/bin/runtime-test (pid 1 is $(cat /proc/1/comm 2>/dev/null)); run tests/e2e/chat-browser.sh"
own_root=0
if [ -z "$root" ]; then
  own_root=1
  root=$(mktemp -d /var/tmp/ff-e2e-chat-browser-XXXXXX)
  chmod 0700 "$root"
  note "chat-browser: $(date -Is), root $root (inside runtime-test already: the outer host checks do not run)"
fi
for tool in jq curl node; do command -v "$tool" >/dev/null || fail "$tool is not on PATH"; done
hcbin=$(readlink -f "${FLOOR_TEST_HC_BIN:-/etc/profiles/per-user/$(id -un)/bin/herdr-core}")
case "$hcbin" in "$HOME"/bin/*|"$HOME"/.local/share/herdr-core/*) fail "refusing the hand-installed hc at $hcbin" ;; esac
# A profile link, not its store path: the floor keeps no /nix/store entry for a worker (executor/brief.ts `inherited`).
claude=${E2E_CLAUDE_BIN:-$(command -v claude || true)}
account=${E2E_CLAUDE_CONFIG_DIR:-$HOME/.claude-work}
driver="$repo/packages/chat/web/test/browser/chat-buttons.mjs"
[ -n "$out" ] || out="$root/shots"
mkdir -p "$out"

hcdir="$root/hc"
floor="$root/floor"
mkdir -p "$hcdir"/{home,state,config/herdr-core,run} "$floor"/{state,config,work/profiles/floor,home}
# The default profile has no web bundle: this run reads the panel, so its profile lists the web bundle itself.
printf '%s\n' '{"private":true,"type":"module","agency":{"profile":{"bundles":["@agency/bundle-core","@factory-floor/bundle-base","@factory-floor/bundle-web"]}}}' >"$floor/work/profiles/floor/package.json"
chmod 0700 "$hcdir/run" "$floor/state" "$floor/home"
floor_log="$root/floor.log"
floor_pid=''
events_pid=''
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
note "== step 2: the gates (claude, the account, a trusted cwd, Chromium)"
if [ "$fake" = 1 ]; then
  account="$root/fake-claude-config"
  cwd="$root/fake-cwd"
  mkdir -p "$account" "$cwd"
  file=i2-fake.txt
  note "ok: --fake: the worker is $repo/packages/chat/e2e/fake-claude.mjs with CLAUDE_CONFIG_DIR=$account and cwd $cwd (no subscription)"
else
  [ -n "$claude" ] && [ -x "$claude" ] || fail "no claude program (E2E_CLAUDE_BIN or claude on PATH)"
  case "$claude" in /*) ;; *) fail "the claude program $claude is not an absolute path" ;; esac
  claude_version=$(env -i PATH="$PATH" HOME="$floor/home" CLAUDE_CONFIG_DIR="$account" "$claude" --version 2>/dev/null | head -1)
  note "ok: $claude is $claude_version; the model is haiku"
  [ -d "$account" ] || fail "the account dir $account does not exist"
  [ -f "$account/.credentials.json" ] || fail "the account dir $account holds no .credentials.json (checked by name only)"
  note "ok: CLAUDE_CONFIG_DIR=$account holds .credentials.json (not read, not copied)"
  cwd=$(readlink -f "$given_cwd")
  [ -d "$cwd" ] || fail "--cwd $given_cwd is not a directory"
  trusted=$(jq -r --arg c "$cwd" '.projects[$c].hasTrustDialogAccepted // false' "$account/.claude.json" 2>/dev/null || echo '?')
  [ "$trusted" = true ] || fail "--cwd $cwd is not trusted in $account/.claude.json (hasTrustDialogAccepted: $trusted)"
  file=i2-$(date +%Y%m%d-%H%M%S).txt
  [ ! -e "$cwd/$file" ] || fail "$cwd/$file exists already"
  note "ok: the worker's directory is $cwd, trusted in the account; the approved command writes $file there"
fi
chromium=$(node --experimental-transform-types --no-warnings -e "import('$repo/packages/chat/e2e/page/cdp.ts').then((m) => console.log(m.findChromium() ?? ''))")
[ -n "$chromium" ] || fail "no Chromium in /nix/store (and FF_E2E_CHROMIUM unset)"
note "ok: the browser is $chromium"

# ---------------------------------------------------------------- 3. host and floor
note ""
note "== step 3: a host with the claude-i2 recipe, bundle-chat in the profile, and bin/agency-service"
# claude-i2 is the live claude-haiku recipe (C16) with Bash(timeout:*) and Bash(tail:*) pre-allowed, so the first and the
# interrupted prompt run a long command with no card, while `echo i2 > <file>` still asks (C17: a redirect asks here). "keep": true
# leaves the ended conversation readable at /chat/<worker> (G1 (d)); idleNudgeMax 0: no nudge types into the worker
# between the page's prompts. {sessionId} is set by bundle-chat's floor/worker-launch listener (C9).
if [ "$fake" = 1 ]; then
  argv_json="[\"$(readlink -f "$(command -v node)")\", \"$repo/packages/chat/e2e/fake-claude.mjs\", \"--session-id\", \"{sessionId}\"]"
  fake_step=20000
  if [ "$only" = live ]; then fake_step=1000; fi
  plant_json=''
  if [ "${E2E_PLANT:-0}" = 1 ]; then
    # N3b: a fake token of the Anthropic shape, put together here so no such literal sits in the repository
    # (short enough that line 3 fits the 120-column screen unwrapped: the fake draws raw text, not Claude's wrap)
    plant_token="sk-""ant-api03-N3bFakeNotRealN3bFakeNotReal$(date +%s)XyZ"
    export E2E_PLANT_TAIL=${plant_token: -20}
    plant_json=", \"FAKE_CLAUDE_STREAM_PLANT\": \"ANTHROPIC_API_KEY=$plant_token\""
  fi
  env_json="{ \"CLAUDE_CONFIG_DIR\": \"$account\", \"FAKE_CLAUDE_STEP_MS\": \"$fake_step\", \"FAKE_CLAUDE_STREAM_MS\": \"400\"$plant_json }"
else
  argv_json="[\"$claude\", \"{brief}\", \"--model\", \"haiku\", \"--permission-mode\", \"default\",
               \"--mcp-config\", \"{mcpConfig}\", \"--strict-mcp-config\",
               \"--allowedTools\", \"mcp__orchestrator__orchestrator_report,Bash(timeout:*),Bash(tail:*)\",
               \"--session-id\", \"{sessionId}\"]"
  env_json="{ \"CLAUDE_CONFIG_DIR\": \"$account\" }"
fi
cat >"$floor/config/floor.jsonc" <<JSON
// floor.jsonc of the chat-browser e2e run: one recipe, a real Claude (haiku) the /chat page follows and drives.
{
  "owner": { "id": "tom", "name": "Tom" },
  "defaultRecipe": "claude-i2",
  "cwd": "$cwd",
  "passEnv": ["HOME", "PATH"],
  "executor": { "watchSeconds": 2, "resumeDelaySeconds": 0, "infraAttempts": 1, "stopGraceSeconds": 8, "idleNudgeMax": 0 },
  "recipes": {
    "claude-i2": {
      "harness": "claude",
      "model": "haiku",
      "cwd": "$cwd",
      "argv": $argv_json,
      "env": $env_json,
      "reportsStatus": true,
      "keep": true,
      "use_when": "the chat-browser end-to-end run",
      "caveat": "one short haiku session of the account CLAUDE_CONFIG_DIR names, driven from the /chat page"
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
# The page is bundle-chat's `chat-web` row, off by default, and the headless chat row has no approval hook: this run
# serves the page, so its profile turns the row on and the hook back on.
printf '%s\n' '- id: chat-web' '  disabled: false' '- id: chat' '  config: { approvals: true }' >"$floor/work/profiles/floor/cordis.patch.yml"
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
ag recipe check --json >/dev/null || fail "agency recipe check refused claude-i2"
floor_id=$(agq whoami --json | jq -r .floor.id)
got=$(http /chat/api/workers)
[[ "$got" == 200\ application/json* ]] || fail "/chat/api/workers answered $got (is bundle-chat in the profile?)"
note "\$ curl -s http://127.0.0.1:$web_port/chat/api/workers   -> $got $(head -c 200 "$root/body")"
note "ok: floor $floor_id follows core $core_id on web port $web_port; recipe claude-i2 passes agency recipe check; /chat/ is mounted"

# ---------------------------------------------------------------- 4. the brief, admitted by rule
note ""
note "== step 4: agency say --recipe claude-i2 the brief; a rule admits it"
if [ "$only" = live ]; then
  # N3: a long text answer and no tool, so the turn streams for a while in the foreground; LIVEEND says it landed.
  task='N3 live preview proof. Use no tool at all in this session. Reply directly in the chat with a numbered list '
  task+='of 120 lines, numbered 1 to 120, one per line: the number, then a different short sentence of about ten words about a '
  task+='city. Write every line in full, never shorten or skip. After line 120, write the word LIVEEND on a line of its own. '
  task+='Never call orchestrator_report in this session.'
elif [ "$only" = interrupt ]; then
  # No tool (L1): the turn is the answer itself, so nothing can be put in the background (chat-buttons.mjs PROMPT_INTERRUPT).
  task='I2 browser proof, the interrupt step. Use no tool at all in this session. Reply directly in the chat with a numbered list '
  task+='of 400 lines, numbered 1 to 400, one per line: the number, then a different short sentence of about ten words about an '
  task+='animal. Write every line in full, never shorten or skip. After line 400, write the word LATE on a line of its own. '
  task+='Never call orchestrator_report in this session.'
else
  task='I2 browser proof. This is a session of several messages, which will be typed to you one at a time from a chat page. '
  task+='For now, reply with exactly the word READY and nothing else, and use no tools. Then follow each later message exactly. '
  task+='The work is done only when a later message asks you to call orchestrator_report: never report before that.'
fi
said=$(ag say "$task" --recipe claude-i2 --json)
say_trigger=$(jq -r .trigger <<<"$said")
thread=$(jq -r .thread <<<"$said")
ticket=''
# The Ticket a rule opened on the say's Thread, from the event log in one call (a live floor holds many Tickets).
admitted() {
  ticket=$(agq view recent --limit 500 --json | jq -r --arg thread "$thread" 'first(.rows[]
    | if type == "array" then {type: .[2], ticket: .[3], thread: .[4]} else . end
    | select(.type == "thread.subscribed" and .thread == $thread) | .ticket) // empty') && [ -n "$ticket" ]
}
until_true "the Ticket of the say" 60 admitted
accepted_at=$SECONDS
note "ok: Trigger $say_trigger admitted by rule as Ticket $ticket at $(date +%T)"
bound() { agq ticket show "$ticket" --json >"$root/show.json" && jq -e '.binding.address != null or .ticket.ended != null' "$root/show.json" >/dev/null; }
until_true "a bound worker for $ticket" 60 bound
jq -e --arg t "$say_trigger" '.ticket.origin.triggerIds[0] == $t' "$root/show.json" >/dev/null || fail "Ticket $ticket is not the one $say_trigger asked for"
jq -e '.ticket.ended == null' "$root/show.json" >/dev/null || fail "Ticket $ticket ended before its worker ran: $(jq -c .ticket.ended "$root/show.json")"
worker=$(jq -r .binding.name "$root/show.json")
address=$(jq -r .binding.address "$root/show.json")
note "\$ agency ticket show $ticket --json   -> binding $(jq -c '.binding | {state, name, address, recipe, core}' "$root/show.json")"
note "\$ hc get $address   -> $(hc get "$address" | jq -c '{name, state, identity, labels}')"
live_optin=${E2E_LIVE:-on}
if [ "$only" = live ] && [ "$live_optin" = on ]; then
  # N3b: the per-worker opt-in to the live preview
  hc label "$address" floor.chat.live=1 >/dev/null || fail "hc label $address floor.chat.live=1 failed"
  note "\$ hc label $address floor.chat.live=1   -> labels $(hc get "$address" | jq -c '.labels | with_entries(select(.key | startswith("floor.chat.live")))')"
elif [ "$only" = live ]; then
  note "(E2E_LIVE=off: $address has no floor.chat.live label; the page must show no preview)"
fi
listed() { [ "$(http "/chat/api/workers")" != "000 -" ] && jq -e --arg w "$worker" 'any(.[]; .worker == $w)' "$root/body" >/dev/null; }
until_true "$worker on /chat/api/workers" 30 listed
note "ok: $worker is on /chat/api/workers: $(jq -c --arg w "$worker" '.[] | select(.worker == $w) | {status, harness, bound, source}' "$root/body")"

# ---------------------------------------------------------------- 5. the page, driven in the browser
note ""
note "== step 5: headless Chromium clicks the page's own buttons at http://127.0.0.1:$web_port/chat/$worker"
note "\$ node --experimental-transform-types $driver --base http://127.0.0.1:$web_port --worker $worker --out $out --file $file --sleep $sleep_seconds"
set +e
only_args=()
if [ -n "$only" ]; then only_args=(--only "$only"); fi
if [ "$only" = live ] && [ "${E2E_LIVE:-on}" = off ]; then only_args+=(--live-expect off); fi
if [ "$fake" = 1 ] && [ "$only" = live ]; then only_args+=(--first "stream ${E2E_FAKE_STREAM_LINES:-30} LIVEEND")
elif [ "$fake" = 1 ]; then only_args+=(--first "say I2 fake interrupt"); fi
node --experimental-transform-types --no-warnings "$driver" --base "http://127.0.0.1:$web_port" --worker "$worker" --out "$out" \
  --file "$file" --sleep "$sleep_seconds" "${only_args[@]}" >"$root/driver.log" 2>&1
driver_code=$?
set -e
note "$(sed 's/^/  /' "$root/driver.log")"
note "the browser run exited $driver_code; report $out/report.json"

# ---------------------------------------------------------------- 6. the Ticket, the file, the snapshot
note ""
note "== step 6: the Ticket, the approved command's file, the snapshot over HTTP"
ticket_ok=0
file_ok=0
if [ -n "$only" ]; then
  ticket_ok=1 file_ok=1
  note "(--only $only: the worker never reports and runs no approved command; its Ticket stays open, the floor stops first)"
else
  ended() { agq ticket show "$ticket" --json >"$root/show.json" && jq -e '.ticket.ended != null' "$root/show.json" >/dev/null; }
  ended_soon() { local d=$((SECONDS + 60)); until ended; do [ "$SECONDS" -ge "$d" ] && return 1; sleep 0.5; done; }
  if ended_soon; then
    note "\$ agency ticket show $ticket --json   -> ended $(jq -c .ticket.ended "$root/show.json"), report $(jq -c '.ticket.assignments[-1].report' "$root/show.json")"
    if [ "$(jq -r .ticket.ended.outcome "$root/show.json")" = completed ]; then ticket_ok=1; note "ok: Ticket $ticket completed on the worker's ready report"
    else note "FAIL: Ticket $ticket ended $(jq -c .ticket.ended "$root/show.json"), not completed"; fi
  else
    note "FAIL: Ticket $ticket has not ended 60 s after the browser run: $(jq -c '{ended: .ticket.ended, binding: .binding.state}' "$root/show.json")"
  fi
  if [ "$(cat "$cwd/$file" 2>/dev/null)" = i2 ]; then file_ok=1; note "ok: $cwd/$file holds i2 (the allowed Bash command ran)"
  else note "FAIL: $cwd/$file is $( [ -e "$cwd/$file" ] && echo "'$(head -c 80 "$cwd/$file")'" || echo missing)"; fi
fi
snap=$(http "/chat/api/$worker/snapshot")
cp "$root/body" "$out/snapshot-final.json" 2>/dev/null || true
note "\$ curl -s http://127.0.0.1:$web_port/chat/api/$worker/snapshot   -> $snap $(jq -c '{turns: (.conversation.turns | length), status: .worker.status, bound: .worker.bound, source: .conversation.source, pending: [.pending[]? | {state, mode}]}' "$root/body" 2>/dev/null)"
snap_ok=1
if grep -qF 'queued send that the person cancels' "$root/body"; then
  jq -e '[.conversation.turns[].parts[]? | select(.kind == "text") | .text | select(test("queued send that the person cancels"))] | length == 0' "$root/body" >/dev/null \
    || { snap_ok=0; note "FAIL: the cancelled text is in a turn of the snapshot"; }
fi
[ "$snap_ok" = 1 ] && note "ok: no turn of the snapshot holds the cancelled text"
if [ "$only" = live ]; then
  # N3: the snapshot holds the whole answer (the turn landed) and no live preview any more.
  if jq -e '[.conversation.turns[]? | select(.role == "assistant") | .parts[]? | select(.kind == "text") | .text | select(test("LIVEEND"))] | length >= 1' "$root/body" >/dev/null 2>&1; then
    note "ok: the snapshot's assistant turn holds LIVEEND (the transcript has the whole answer)"
  else snap_ok=0; note "FAIL: no assistant turn of the snapshot holds LIVEEND"; fi
  if jq -e '(.live // null) == null' "$root/body" >/dev/null 2>&1; then note "ok: the snapshot carries no live preview (live: $(jq -c '.live // null' "$root/body"))"
  else snap_ok=0; note "FAIL: the snapshot still carries a live preview: $(jq -c .live "$root/body" | cut -c1-200)"; fi
  note "the chat service's screen-read counts (floor log, 'live:' lines):"
  note "$(grep -F 'live:' "$floor_log" | sed 's/^/  /' | tail -20)"
  if [ "${E2E_LIVE:-on}" = off ]; then
    # N3b: no opt-in, no LiveTail: the service never read the screen, so it never logged a 'live:' count
    if grep -qF 'live:' "$floor_log"; then snap_ok=0; note "FAIL: the floor log holds 'live:' lines without the opt-in"
    else note "ok: the floor log holds no 'live:' line: no screen read without the opt-in"; fi
  else
    grep -qF 'live:' "$floor_log" && note "ok: the floor log holds the 'live:' read counts" || { snap_ok=0; note "FAIL: no 'live:' line in the floor log with the opt-in"; }
  fi
  if [ -n "${E2E_PLANT_TAIL:-}" ]; then
    # the preview's events never reach the floor log; the snapshot's live is null (above); the landed turn holds the
    # token verbatim (the transcript is not redacted), so the receipt scrubs it after the run
    if grep -qF "$E2E_PLANT_TAIL" "$floor_log"; then snap_ok=0; note "FAIL: the floor log holds the planted token"
    else note "ok: the floor log does not hold the planted token"; fi
  fi
fi
# The page's Stopped comes from the reader's stop mark: the projection holds a lone user-role notice from it (L1).
if [ "$only" != live ]; then
stop_turns=$(jq '[.conversation.turns[]? | select(.role == "user" and (.parts | length) == 1 and .parts[0].kind == "notice" and .parts[0].source == "stopped")] | length' "$root/body" 2>/dev/null || echo 0)
if [ "${stop_turns:-0}" -ge 1 ]; then note "ok: the snapshot holds $stop_turns stop notice(s) (the reader's stop mark: a lone user-role notice, source stopped)"
else snap_ok=0; note "FAIL: the snapshot holds no stop notice from the reader (the interrupt left no stop mark in the transcript)"; fi
fi
kept=$(hc get "$address" 2>/dev/null | jq -c '{state, exit_code, reason}' 2>/dev/null || true)
note "\$ hc get $address   -> ${kept:-gone}"

kill "$events_pid" 2>/dev/null || true
wait "$events_pid" 2>/dev/null || true
events_pid=''
words=$(jq -c --arg a "$address" 'select(.method == "event") | .params | select(.terminal == $a) | select(.type == "status") | .data.status' "$root/hc-events.jsonl" 2>/dev/null | uniq | tr '\n' ' ' | cut -c1-900 || true)
note "status words hc recorded for $address, in order (repeats folded): ${words:-none}"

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
note "ok: the floor (pid $pid) exited 0 on SIGTERM"
errors=$(grep -c '\[E\]' "$floor_log" || true)
[ "$errors" = 0 ] || note "note: the floor logged $errors error lines: $(grep -m3 '\[E\]' "$floor_log")"
# The terminals go after the floor: a worker killed under a running floor ends with no report, and the executor could
# relaunch it (one more haiku turn). The kept terminal of a reported worker is removed here too.
for a in $(hc ls --all | jq -r '.terminals[].address'); do
  if [ "$(hc get "$a" | jq -r .state)" = live ]; then note "\$ hc kill $a   -> $(hc kill "$a" | jq -c '{state}' 2>/dev/null)"; fi
  note "\$ hc rm $a   -> $(hc rm "$a" | jq -c . 2>/dev/null)"
done
left=$(hc ls --all | jq -c '[.terminals[] | {address, name, state}]')
[ "$left" = '[]' ] || fail "terminals left on the private core: $left"
note "\$ hc server stop   -> $(hc server stop)"
gone() { [ -z "$(marked "$root")" ]; }
deadline=$((SECONDS + 20))
until gone || [ "$SECONDS" -ge "$deadline" ]; do sleep 0.5; done
if ! gone; then
  # Run 1 left one: the processes are named in the transcript, then ended (the sandbox's pid namespace holds them).
  for p in $(marked "$root"); do note "left after 20 s: pid $p $(tr '\0' ' ' <"/proc/$p/cmdline" 2>/dev/null | cut -c1-160)"; kill -KILL "$p" 2>/dev/null || true; done
  note "note: the processes above outlived the core by 20 s and were killed; they are not the page's"
fi
note "ok: the private core listed no terminal before it stopped, and no process of the test tree is left in the sandbox"
note ""
note "evidence: floor $floor_id on core $core_id; Ticket $ticket, worker $worker ($address), cwd $cwd, file $file; screenshots in $out"
if [ "$driver_code" = 0 ] && [ "$ticket_ok" = 1 ] && [ "$file_ok" = 1 ] && [ "$snap_ok" = 1 ]; then
  note "STEPS OK"
  exit 0
fi
note "STEPS FAILED: browser $driver_code, ticket_ok $ticket_ok, file_ok $file_ok, snapshot_ok $snap_ok (the failed page steps are in $out/report.json)"
exit 1
