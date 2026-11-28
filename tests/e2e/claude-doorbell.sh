#!/usr/bin/env bash
# tests/e2e/claude-doorbell.sh: a person leaves a message for a REAL Claude Code worker in the middle of its task, on a private hc
# core, and the worker takes it through the floor's inbox: one doorbell line typed, the message read through its tool, acknowledged,
# acted on; `agency inbox ls` shows it delivered. The recipe is the shipped `claude` one (every permission open), on haiku.
#
#   tests/e2e/claude-doorbell.sh [--transcript FILE] [--keep] [--seconds N]
#
#   1. `agency say` a task that keeps the worker busy (a shell loop that waits about 50 seconds; Claude refuses a bare `sleep 50`), admitted by rule under the shipped recipe;
#   2. while the worker is in that command (hc: working, the command on its screen) `agency inbox leave <ticket> <text>` leaves a
#      message that asks for one more file; the script follows the message through queued, rung, read and delivered;
#   3. the doorbell line appears once: in the terminal and as one user message in Claude's own transcript;
#   4. the transcript holds the worker's orchestrator_inbox_read and orchestrator_inbox_ack calls before its report; the
#      requested file exists with the requested content; the Ticket ends completed on the worker's own report.
#
#   --transcript FILE  also write the transcript to FILE, and the floor's own log beside it as <FILE without .txt>-floor.log.
#   --keep             leave the test root (/var/tmp/ff-e2e-claude-*) in place.
#   --seconds N        how long the worker may take, from its accept to its Ticket's end (default 600).
#
# E2E_CLAUDE_BIN, E2E_CLAUDE_CONFIG_DIR (default ~/.claude-work) and E2E_CLAUDE_MODEL (default haiku) are as for claude-worker.sh.
# One short session of that account is spent; Claude writes the session and the trust entry of the temporary folder there. Run at
# most twice. It runs itself inside ~/.local/bin/runtime-test and checks from outside that the live units and the real /run/user
# entries are unchanged; it exits 0 only when every step held, ending with one `CLAUDE DOORBELL OK` line.
set -euo pipefail

self=$(readlink -f "$0")
repo=$(cd "$(dirname "$self")/../.." && pwd)
E2E_NAME=claude-doorbell
E2E_OK='CLAUDE DOORBELL OK'
E2E_DEFAULT_MODEL=haiku
E2E_RECIPE_JQ='.'
E2E_HOST_JQ='.'
# shellcheck source=tests/e2e/claude-lib.sh
. "$(dirname "$self")/claude-lib.sh"

base=base.txt
extra=extra.txt
word=bell-$RANDOM$RANDOM
touch "$root/claude-start"

note ""
note "== step 4: agency say a task that keeps the worker busy"
say_task "Use the Bash tool to run exactly this one shell command: for i in \$(seq 1 50); do sleep 1; done; echo first > $base . When it has finished, and after you have done anything a message from the agency floor asked of you, call the orchestrator_report tool with state ready and summary: done. Do nothing else."

note ""
note "== step 5: the worker is in its command; a person leaves a message"
screen_text() { claude_screen | grep -v '^[[:space:]]*$' | cut -c1-160; }
status_word() { hc get "$address" | jq -r '.status.state // "none"'; }
in_command() {
  local screen
  screen=$(claude_screen)
  trust_if_shown "$screen"
  [ "$(status_word)" = working ] && grep -q 'seq 1 50' <<<"$screen" && [ ! -e "$cwd/$base" ]
}
until_true "the worker working in its sleep command" 180 in_command
note "+$((SECONDS - accepted))s the worker is working, its command on the screen:"
note "$(screen_text | tail -8 | sed 's/^/  | /')"
message="Also create a file named $extra in the current directory whose whole content is the single word: $word . Do that before you report."
left=$(ag inbox leave "$ticket" "$message" --json)
msg_id=$(jq -r .message <<<"$left")
[ -n "$msg_id" ] && [ "$msg_id" != null ] || fail "inbox leave named no message: $left"
left_at=$((SECONDS - accepted))
note "ok: message $msg_id left at +${left_at}s, state $(jq -r .state <<<"$left")"
# ring_effect: the waiting hc-ring row of the floor's store (attempts, the last error, when it is due), read-only.
ring_effect() {
  "$node" --no-warnings -e '
    const { DatabaseSync } = require("node:sqlite")
    const db = new DatabaseSync(process.argv[1], { readOnly: true })
    const row = db.prepare("SELECT attempts, error, due FROM effect WHERE kind = ?").get("hc-ring")
    process.stdout.write(row ? JSON.stringify({ attempts: row.attempts, error: String(row.error).slice(0, 160), dueInMs: row.due - Date.now() }) : "no row (done)")
  ' "$floor/state/orchestrator.sqlite" 2>&1 | head -3
}
ls_state() { agq inbox ls "$ticket" --json | jq -r --arg id "$msg_id" '[.[] | select(.id == $id)][0].state // "none"'; }
[ ! -e "$cwd/$base" ] || fail "the worker had finished its command before the message was left"

# Follow the message and the worker until the Ticket ends: every state the record passes through, and the doorbell on screen.
states='' last='' line_seen='' deadline=$((accepted + attempt_seconds))
while :; do
  if agq ticket show "$ticket" --json >"$root/show.json" && jq -e '.ticket.ended != null' "$root/show.json" >/dev/null; then break; fi
  [ "$SECONDS" -lt "$deadline" ] || { note "$(screen_text | tail -25 | sed 's/^/  | /')"; fail "Ticket $ticket did not end within ${attempt_seconds}s"; }
  kill -0 "$floor_pid" 2>/dev/null || fail "the floor exited while its worker ran"
  if [ -z "$line_seen" ] && claude_screen | grep -q 'A message from the agency floor waits for you'; then
    line_seen=$((SECONDS - accepted)); note "+${line_seen}s the doorbell line is on the worker's screen (record then: $(ls_state))"
  fi
  st=$(ls_state)
  if [ "$st" = queued ] && [ $((SECONDS - accepted)) -ge $((left_at + 3)) ] && [ "$((SECONDS % 5))" = 0 ]; then
    # Still queued some seconds after the leave: what the ring effect says (the floor retries a refused ring, 2 s then doubling).
    note "+$((SECONDS - accepted))s still queued; the ring effect: $(ring_effect)"
  fi
  if [ "$st" != "$last" ]; then
    note "+$((SECONDS - accepted))s agency inbox ls: message $msg_id is $st"
    states+="$st "; last=$st
    if [ "$st" = rung ]; then
      note "$(screen_text | tail -14 | sed 's/^/  | /')"
    fi
  fi
  if jq -e '.binding.state == "ended" and (.ticket.assignments[-1].report.state // "" | IN("failed", "blocked"))' "$root/show.json" >/dev/null; then
    note "$(jq -c '.ticket.assignments[-1].report' "$root/show.json")"
    fail "the worker ended without a ready report"
  fi
  sleep 0.5
done
note "+$((SECONDS - accepted))s Ticket $ticket ended: $(jq -c .ticket.ended "$root/show.json"); report $(jq -c '.ticket.assignments[-1].report | {state, summary}' "$root/show.json")"
# The Ticket's end is the worker's own report; the message must have been delivered before it.
final=$(ls_state)
note "\$ agency inbox ls $ticket   -> $(agq inbox ls "$ticket" --json | jq -c '[.[] | {id, state, from, text: (.text | .[0:50])}]')"
[ "$final" = delivered ] || fail "the message is $final after the Ticket ended, not delivered (states seen: $states)"
note "ok: the message went through: ${states}"
case " $states" in *" rung "*) ;; *) fail "the record never showed the doorbell as rung (states seen: $states)" ;; esac
[ "$(jq -r .ticket.ended.outcome "$root/show.json")" = completed ] || fail "Ticket $ticket ended $(jq -c .ticket.ended "$root/show.json"), not completed"
[ "$(jq -r '.ticket.assignments[-1].report.state' "$root/show.json")" = ready ] || fail "the last Assignment has no ready report"

# The work: the message was acted on.
[ -f "$cwd/$base" ] || fail "$base does not exist: the worker's own task was not done"
[ -f "$cwd/$extra" ] || fail "$extra does not exist: the worker did not act on the message"
[ "$(tr -d '[:space:]' <"$cwd/$extra")" = "$word" ] || fail "$extra holds '$(head -c 80 "$cwd/$extra")', not '$word'"
note "ok: the message was acted on: $extra holds '$word'; $base holds $(head -c 30 "$cwd/$base")"

# Claude's own record: one doorbell, the two inbox tools, in order, before the report.
removed() { hc ls --all >"$root/terminals.json" && jq -e --arg a "$address" 'all(.terminals[]; .address != $a)' "$root/terminals.json" >/dev/null; }
until_true "the removal of terminal $address" 30 removed
tfile=$(transcript_of "$session_id")
[ -f "$tfile" ] || fail "no transcript $tfile"
# Claude records a line typed while it works as a queue operation, then as a queued_command attachment: each exactly once.
bell='A message from the agency floor waits for you.'
rings=$(jq -r --arg b "$bell" 'select(.type == "attachment" and .attachment.type == "queued_command") | .attachment.prompt | select(startswith($b))' "$tfile" | wc -l)
queued=$(jq -r --arg b "$bell" 'select(.type == "queue-operation" and .operation == "enqueue") | .content | select(startswith($b))' "$tfile" | wc -l)
how=$(jq -r --arg b "$bell" 'select(.type == "queue-operation" and .operation == "remove" and (.content | startswith($b))) | .reason' "$tfile" | tr '\n' ' ')
calls=$(jq -r 'select(.type == "assistant") | .message.content[]? | select(.type == "tool_use") | .name' "$tfile" | tr '\n' ' ')
note "transcript $tfile: $(wc -l <"$tfile") lines; the doorbell line: queued $queued time(s), delivered to the model $rings time(s) (${how:-no remove record}); tool calls in order: $calls"
[ "$queued" = 1 ] && [ "$rings" = 1 ] || fail "the doorbell was queued $queued times and reached the model $rings times, not once"
order=$(printf '%s' "$calls" | tr ' ' '\n' | grep -E 'inbox_read|inbox_ack|orchestrator_report' | sed 's/mcp__orchestrator__orchestrator_//' | tr '\n' ' ')
case "$order" in "inbox_read inbox_ack report "*|"inbox_read inbox_read inbox_ack report "*) ;; *) fail "the worker's calls are '$order', not the inbox read, the inbox ack, then the report" ;; esac
note "ok: the doorbell reached the worker once; its calls were: $order"
note "hc words for $address: $(jq -c --arg a "$address" 'select(.method == "event") | .params | select(.terminal == $a and .type == "status") | .data.status | [.state, .kind]' "$root/hc-events.jsonl" 2>/dev/null | uniq | tr '\n' ' ')"
trust_entry=$(jq -c --arg c "$cwd" '.projects[$c] // null | if . == null then null else {hasTrustDialogAccepted} end' "$account/.claude.json" 2>/dev/null || echo '?')
note "written under $account by the real launch: session $session_id in projects/$project, .claude.json projects[\"$cwd\"] = $trust_entry, history.jsonl lines naming $cwd: $({ grep -cF "\"$cwd\"" "$account/history.jsonl" 2>/dev/null || true; })"

E2E_EVIDENCE="Ticket $ticket, worker $worker ($address), message $msg_id"
e2e_stop
