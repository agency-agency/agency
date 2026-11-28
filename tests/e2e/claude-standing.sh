#!/usr/bin/env bash
# tests/e2e/claude-standing.sh: ONE real Claude Code standing worker, brought up by name, takes two Tickets in a row in the same
# terminal, and each Ticket ends on its own report, on a private hc core. The recipe is the shipped `claude` one (every permission
# open), on haiku; the host's `standing` block names one worker of it that takes Tickets.
#
#   tests/e2e/claude-standing.sh [--transcript FILE] [--keep] [--seconds N]
#
#   1. `agency up --fresh` starts the standing worker `helper`; the folder-trust dialog of its fresh directory is answered as the
#      person; it settles at its prompt. The core holds one terminal.
#   2. `agency say` a first task; the floor admits it by rule and hands it to `helper` (the same terminal, its name, no launch);
#      the worker writes a file and ends the Ticket with its own report; the Ticket ends completed and the terminal is given back
#      (live, `helper`'s own labels, the same program).
#   3. the same for a second task. The core held one terminal throughout and the program's pid never changed.
#   4. Claude's own transcript holds both tasks (one session) and both reports; `agency down` stops what the floor started.
#
#   --transcript FILE  also write the transcript to FILE, and the floor's own log beside it as <FILE without .txt>-floor.log.
#   --keep             leave the test root (/var/tmp/ff-e2e-claude-*) in place.
#   --seconds N        how long each Ticket may take, from its accept to its end (default 600).
#
# E2E_CLAUDE_BIN, E2E_CLAUDE_CONFIG_DIR (default ~/.claude-work) and E2E_CLAUDE_MODEL (default haiku) are as for claude-worker.sh.
# One short session of that account is spent (it serves both Tickets); Claude writes the session and the trust entry of the
# temporary folder there. Run at most twice. It runs itself inside ~/.local/bin/runtime-test and checks from outside that the live
# units and the real /run/user entries are unchanged; it exits 0 only when every step held, ending with `CLAUDE STANDING OK`.
set -euo pipefail

self=$(readlink -f "$0")
repo=$(cd "$(dirname "$self")/../.." && pwd)
E2E_NAME=claude-standing
E2E_OK='CLAUDE STANDING OK'
E2E_DEFAULT_MODEL=haiku
E2E_RECIPE_JQ='.'
E2E_HOST_JQ='.standing = [{name: "helper", recipe: "claude", takesTickets: true}]'
# shellcheck source=tests/e2e/claude-lib.sh
. "$(dirname "$self")/claude-lib.sh"

stamp=$(date +%Y%m%d-%H%M%S)
touch "$root/claude-start"
screen_text() { claude_screen | grep -v '^[[:space:]]*$' | cut -c1-160; }
count() { hc ls --all | jq '.terminals | length'; }

# ---------------------------------------------------------------- 4. the standing worker
note ""
note "== step 4: agency up --fresh brings the standing worker up by name"
accepted=$SECONDS
up=$(ag up --fresh --json)
[ "$(jq -r '.[0].worker + " " + .[0].action' <<<"$up")" = "helper launched" ] || fail "up did not launch helper: $(jq -c . <<<"$up")"
worker=helper
address=$(jq -r '.[0].address' <<<"$up")
helper_pid=$(hc get "$address" | jq -r .pid)
[ "$(count)" = 1 ] || fail "the core holds $(count) terminals, not 1"
note "ok: helper runs at $address (pid $helper_pid); the core holds 1 terminal"
helper_ready() {
  local screen
  screen=$(claude_screen)
  trust_if_shown "$screen"
  # Past the folder-trust dialog and its first reading of the brief: Claude's prompt, at rest.
  [ "$trust_pressed" = 1 ] || ! grep -qiE 'yes, i trust this folder' <<<"$screen" || return 1
  local now
  now=$(hc get "$address" | jq -c '.status // null')
  if [ "$now" != "${seen_status:-}" ]; then
    seen_status=$now; note "+$((SECONDS - accepted))s hc status of $address: $now"
    note "$(screen_text | tail -12 | sed 's/^/  | /')"
  fi
  # Measured: Claude shows idle before it takes its first prompt (the brief it was started with), and `done` once that turn ended:
  # only then is it at rest; a Ticket that came earlier would find it at work and get a terminal of its own.
  [ "$(jq -r '.state // "none"' <<<"$now")" = done ]
}
until_true "the standing worker idle at its prompt" 180 helper_ready
note "ok: helper is idle at its prompt; its screen:"
note "$(screen_text | tail -8 | sed 's/^/  | /')"

given_back() { # live, with its own labels again: the Assignment's are gone
  hc get "$address" >"$root/helper.json" && jq -e '.state == "live" and (.labels["floor.assignment"] == null) and (.labels["floor.ticket"] == null)
    and .labels["floor.worker"] == "helper"' "$root/helper.json" >/dev/null
}
ended() { agq ticket show "$ticket" --json >"$root/show.json" && jq -e '.ticket.ended != null' "$root/show.json" >/dev/null; }

# run_one N FILE WORD: one Ticket under the shipped recipe, handed to the standing worker.
run_one() {
  local n=$1 file=$2 word=$3 deadline
  note ""
  note "== step $((4 + n)): Ticket $n is handed to the standing worker and ends on its report"
  say_task "Create a file named $file in the current directory whose whole content is the single word: $word . Then end this Ticket with your report: state ready and summary: wrote $file . Do nothing else."
  if ! { [ "$worker" = helper ] && [ "$address" = "$HELPER" ]; }; then
    note "diagnosis: hc get $HELPER -> $(hc get "$HELPER" | jq -c '{state, pid, cwd, labels, foreground, status}')"
    note "diagnosis: agency ps -> $(agq ps --all --json | jq -c . | cut -c1-900)"
    note "diagnosis: the Ticket's binding frozen: $(jq -c '.binding | {cwd, state, name, address}' "$root/show.json")"
  fi
  [ "$worker" = helper ] && [ "$address" = "$HELPER" ] || fail "Ticket $ticket is bound to $worker at $address, not helper at $HELPER: a new terminal was launched"
  [ "$(count)" = 1 ] || fail "the core holds $(count) terminals, not 1"
  note "ok: Assignment of Ticket $ticket runs in helper's terminal $address (no launch)"
  deadline=$((accepted + attempt_seconds))
  until ended; do
    [ "$SECONDS" -lt "$deadline" ] || { note "$(screen_text | tail -25 | sed 's/^/  | /')"; fail "Ticket $ticket did not end within ${attempt_seconds}s"; }
    if jq -e '(.ticket.assignments[-1].report.state // "") | IN("failed", "blocked")' "$root/show.json" >/dev/null; then
      note "$(jq -c '.ticket.assignments[-1].report' "$root/show.json")"; note "$(screen_text | tail -25 | sed 's/^/  | /')"
      fail "the standing worker ended Ticket $ticket without a ready report"
    fi
    sleep 1
  done
  note "+$((SECONDS - accepted))s Ticket $ticket ended: $(jq -c .ticket.ended "$root/show.json"); report $(jq -c '.ticket.assignments[-1].report | {state, summary}' "$root/show.json")"
  [ "$(jq -r .ticket.ended.outcome "$root/show.json")" = completed ] || fail "Ticket $ticket ended $(jq -c .ticket.ended "$root/show.json"), not completed"
  [ "$(jq -r '.ticket.assignments[-1].report.state' "$root/show.json")" = ready ] || fail "Ticket $ticket has no ready report"
  [ "$(jq -r '.ticket.assignments | length' "$root/show.json")" = 1 ] || fail "Ticket $ticket has more than one Assignment"
  until_true "$address given back to helper" 60 given_back
  [ "$(jq -r .pid "$root/helper.json")" = "$helper_pid" ] || fail "helper's program changed: pid $(jq -r .pid "$root/helper.json"), not $helper_pid"
  [ "$(tr -d '[:space:]' <"$cwd/$file")" = "$word" ] || fail "$file holds '$(head -c 80 "$cwd/$file" 2>/dev/null)', not '$word'"
  note "ok: Ticket $ticket completed on its own report; $file holds '$word'; $address is live again as helper (pid $helper_pid)"
}
HELPER=$address
run_one 1 "one-$stamp.txt" first
t1=$ticket; r1=$(jq -r '.ticket.assignments[-1].report.summary' "$root/show.json")
# The second Ticket is a task the first one did not name: it must be the worker, not a leftover, that does it. It waits for rest.
helper_rest() { case "$(hc get "$address" | jq -r '.status.state // "none"')" in idle|done) ;; *) return 1 ;; esac; }
until_true "the standing worker idle again" 60 helper_rest
run_one 2 "two-$stamp.txt" second
t2=$ticket; r2=$(jq -r '.ticket.assignments[-1].report.summary' "$root/show.json")
[ "$t1" != "$t2" ] || fail "no second Ticket"
[ "$r1" != "$r2" ] || fail "both Tickets ended on the same summary '$r1'"
[ "$(count)" = 1 ] || fail "the core holds $(count) terminals after two Tickets"
note "ok: Tickets $t1 and $t2 ran in $address; the core held 1 terminal throughout, pid $helper_pid; reports '$r1' and '$r2'"

# ---------------------------------------------------------------- Claude's own record
note ""
note "== the transcript: one session served both Tickets"
sess=$(ls -t "$account/projects/$project"/*.jsonl 2>/dev/null | head -1)
[ -f "$sess" ] || fail "no transcript under $account/projects/$project"
[ "$(ls "$account/projects/$project"/*.jsonl | wc -l)" = 1 ] || fail "more than one Claude session in $project: $(ls "$account/projects/$project")"
calls=$(jq -r 'select(.type == "assistant") | .message.content[]? | select(.type == "tool_use") | if .name == "Bash" then "Bash(" + (.input.command | .[0:60]) + ")" else .name end' "$sess")
note "session $(basename "$sess" .jsonl): $(wc -l <"$sess") lines; tool calls in order:"
note "$(printf '%s\n' "$calls" | sed 's/^/  /')"
reports=$(grep -cE 'orchestrator_report|agency report' <<<"$calls" || true)
note "ok: reports in that one session: $reports ($(grep -cE 'orchestrator_report' <<<"$calls" || true) through the MCP tool, $(grep -cE 'agency report' <<<"$calls" || true) through the CLI)"
tasks=$(jq -r 'select(.type == "user") | .message.content | if type == "string" then . else (map(select(.type == "text") | .text) | join(" ")) end' "$sess" | grep -cE "one-$stamp.txt|two-$stamp.txt" || true)
note "user turns that name the two files: $tasks"
trust_entry=$(jq -c --arg c "$cwd" '.projects[$c] // null | if . == null then null else {hasTrustDialogAccepted} end' "$account/.claude.json" 2>/dev/null || echo '?')
note "written under $account by the real launch: one session in projects/$project, .claude.json projects[\"$cwd\"] = $trust_entry, history.jsonl lines naming $cwd: $({ grep -cF "\"$cwd\"" "$account/history.jsonl" 2>/dev/null || true; })"

note ""
note "== step 7: agency down stops the standing worker"
down=$(ag down --reason "the proof is over" --json)
[ "$(jq -r '.[0].action' <<<"$down")" = stopped ] || fail "down: $(jq -c . <<<"$down")"
gone() { hc ls --all >"$root/terminals.json" && jq -e --arg a "$address" 'all(.terminals[]; .address != $a)' "$root/terminals.json" >/dev/null; }
until_true "the end of the standing terminal $address" 30 gone
note "ok: $(jq -c '.[0] | {worker, action}' <<<"$down"); terminal $address is gone"

E2E_EVIDENCE="helper at $address (pid $helper_pid); Tickets $t1 and $t2"
e2e_stop
