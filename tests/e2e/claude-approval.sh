#!/usr/bin/env bash
# tests/e2e/claude-approval.sh: a person answers a REAL Claude Code worker that waits at a permission prompt, on a private hc
# core. The recipe is the shipped `claude` one WITHOUT --dangerously-skip-permissions (this script's own floor.jsonc; the
# shipped default is untouched): --permission-mode default, so a shell command asks, and --allowedTools for the floor's own
# report tool only, so the worker's closing report does not ask too. Two Tickets, each admitted by rule from one `agency say`:
#
#   A. the task needs one shell command. The worker waits (hc: blocked, kind permission); `agency view needs-me` shows what is
#      asked; `agency approve` answers it; the worker goes on and the Ticket ends completed with the command's file written.
#   B. the same, and `agency deny`: the command does not run. Claude's Escape on its dialog also interrupts its turn, so the
#      worker waits idle at its prompt ("Interrupted · What should Claude do instead?"); the person `agency send`s it what to do,
#      it reports, and the Ticket ends completed.
#   C. a task whose two parallel commands ask one after the other: one `agency approve` answers the prompt on the screen and
#      no other, and the second waits for the person.
#   The folder-trust dialog of the fresh directory is the same blocked kind. The script shows, on the real program, that
#   `agency approve` refuses it with nothing pressed (it numbers no choices), then answers it itself as the person (down,
#   Enter). It also shows that a digit alone confirms a numbered choice (approve presses `1` and nothing after it) and that the
#   answer reached the prompt that was shown: the prompt is read twice, equal, before it is answered, and the command that ran
#   is the one the screen named.
#
#   tests/e2e/claude-approval.sh [--transcript FILE] [--keep] [--seconds N]
#
#   --transcript FILE  also write the transcript to FILE, and the floor's own log beside it as <FILE without .txt>-floor.log.
#   --keep             leave the test root (/var/tmp/ff-e2e-claude-*) in place.
#   --seconds N        how long each worker may take, from its Ticket's accept to its end (default 600).
#
# E2E_CLAUDE_BIN, E2E_CLAUDE_CONFIG_DIR (default ~/.claude-work) and E2E_CLAUDE_MODEL (default haiku: the proof does not depend
# on the model) are as for claude-worker.sh. Two short sessions of that account are spent; nothing there is copied, printed or
# edited by this script, and Claude writes the sessions and the trust entry of the temporary folder there. Run at most twice.
# It runs itself inside ~/.local/bin/runtime-test and checks from outside that the live units and the real /run/user entries are
# unchanged; it exits 0 only when every step held, ending with one `CLAUDE APPROVAL OK` line.
set -euo pipefail

self=$(readlink -f "$0")
repo=$(cd "$(dirname "$self")/../.." && pwd)
E2E_NAME=claude-approval
E2E_OK='CLAUDE APPROVAL OK'
E2E_DEFAULT_MODEL=haiku
# Default permission mode: the account's own default is auto, which decides for itself instead of asking.
# The lib's --session-id <uuid> is dropped: three Tickets would share one id; the floor's own binding names each one's session.
E2E_RECIPE_JQ='.argv |= ((index("--session-id")) as $i | (if $i == null then . else .[:$i] + .[$i + 2:] end)
  | map(select(. != "--dangerously-skip-permissions")) + ["--permission-mode", "default", "--allowedTools", "mcp__orchestrator__orchestrator_report"])'
E2E_HOST_JQ='.'
# shellcheck source=tests/e2e/claude-lib.sh
. "$(dirname "$self")/claude-lib.sh"

# ---------------------------------------------------------------- 4. a Ticket, and the watch
note ""
note "== the recipe: $(jq -c '.recipes.claude.argv' "$floor/config/floor.jsonc" | cut -c1-400)"
jq -e '.recipes.claude.argv | index("--dangerously-skip-permissions") == null' "$floor/config/floor.jsonc" >/dev/null \
  || fail "the recipe still carries --dangerously-skip-permissions"
note "ok: no --dangerously-skip-permissions in this run's recipe (the shipped example is unchanged: $(grep -c -- '--dangerously-skip-permissions' "$repo/packages/service/examples/floor.jsonc") lines name it)"
touch "$root/claude-start"

seen_tickets=''
new_ticket() { # the one Ticket not seen before
  agq ticket ls --json >"$root/tickets.json" || return 1
  ticket=$(jq -r --arg seen "$seen_tickets" '[.[] | select(.id as $i | ($seen | split(" ") | index($i)) == null)] | .[0].id // empty' "$root/tickets.json")
  [ -n "$ticket" ]
}
# needs_row WORKER: the worker's row of `agency view needs-me` as an object (columns named), or null.
needs_row() { agq view needs-me --json | jq -c --arg w "$1" '.columns as $c | [.rows[] | [$c, .] | transpose | map({(.[0]): .[1]}) | add | select(.worker == $w)][0] // null'; }
screen_text() { claude_screen | grep -v '^[[:space:]]*$' | cut -c1-160; }

# run_ticket LABEL DECISION FILE TASK: one Ticket whose worker asks once; the person answers it with DECISION.
run_ticket() {
  local label=$1 decision=$2 file=$3 task=$4 said accepted trust=0 asked=0 stable='' prev='' prompts=0 needs row refusal code
  note ""
  note "== $label: agency say; the floor admits it by rule; the worker asks for one permission; the person $decision"
  said=$(ag say "$task" --json)
  ticket=''
  until_true "the Ticket the floor admits for trigger $(jq -r .trigger <<<"$said")" 60 new_ticket
  seen_tickets+="$ticket "
  accepted=$SECONDS
  note "ok: admitted by rule as Ticket $ticket at $(date +%T)"
  until_true "a bound worker for $ticket" 60 bound
  worker=$(jq -r .binding.name "$root/show.json")
  address=$(jq -r .binding.address "$root/show.json")
  note "\$ agency ticket show $ticket --json   -> binding $(jq -c '.binding | {state, name, address, recipe}' "$root/show.json")"
  local deadline=$((accepted + attempt_seconds)) last_status=''
  while :; do
    if agq ticket show "$ticket" --json >"$root/show.json" && jq -e '.ticket.ended != null' "$root/show.json" >/dev/null; then break; fi
    [ "$SECONDS" -lt "$deadline" ] || { note "$(screen_text | tail -25 | sed 's/^/  | /')"; fail "Ticket $ticket did not end within ${attempt_seconds}s"; }
    kill -0 "$floor_pid" 2>/dev/null || fail "the floor exited while its worker ran"
    local got status
    got=$(hc get "$address" 2>/dev/null || true)
    status=$(jq -c '.status // null' <<<"$got" 2>/dev/null || echo '?')
    if [ "$status" != "$last_status" ]; then note "+$((SECONDS - accepted))s hc status of $address: $status"; last_status=$status; fi
    if jq -e '.state == "blocked" and .kind == "permission"' <<<"$status" >/dev/null 2>&1; then
      local screen
      screen=$(screen_text)
      # The person reads the screen: it counts as read once two looks, a second apart, show the same prompt.
      if [ "$screen" != "$prev" ]; then prev=$screen; sleep 1; continue; fi
      if grep -qiE 'yes, i trust this folder' <<<"$screen"; then
        if [ "$trust" = 1 ]; then sleep 1; continue; fi
        trust=1
        note "+$((SECONDS - accepted))s the folder-trust dialog is up; it is blocked:permission, the same kind as a command's prompt:"
        note "$(printf '%s\n' "$screen" | head -14 | sed 's/^/  | /')"
        row=$(needs_row "$worker" | jq -c 'if . == null then null else {worker, status, ask, why} end')
        note "\$ agency view needs-me   -> $row"
        code=0; refusal=$(env -i "${person_env[@]}" "$repo/bin/agency" approve "$worker" 2>&1) || code=$?
        note "\$ agency approve $worker   -> exit $code: $(oneline "$refusal")"
        [ "$code" != 0 ] || fail "agency approve answered the folder-trust dialog"
        grep -qiE "numbers no choices" <<<"$refusal" || fail "the refusal does not say the prompt numbers no choices: $refusal"
        sleep 1
        [ "$(screen_text)" = "$screen" ] || fail "the refused approve changed the trust dialog's screen: a key landed"
        hc keys "$address" down >/dev/null || fail "hc keys down failed"
        on_yes() { claude_screen | grep -qE '❯ *Yes, I trust this folder'; }
        until_true "the trust dialog's cursor on Yes" 10 on_yes
        hc keys "$address" enter >/dev/null || fail "hc keys enter failed"
        note "ok: approve refused the trust dialog with nothing pressed (the screen was unchanged); the person moved to Yes and pressed Enter once"
        prev=''
        continue
      fi
      if [ "$asked" = 0 ]; then
        asked=1; prompts=$((prompts + 1))
        note "+$((SECONDS - accepted))s the worker waits at a permission prompt; its screen:"
        note "$(printf '%s\n' "$screen" | tail -16 | sed 's/^/  | /')"
        grep -qE '^ *(❯ *)?1\. *Yes' <<<"$screen" || fail "the prompt's screen does not number its choices (1. Yes)"
        grep -q "$file" <<<"$screen" || fail "the prompt on the screen does not name $file"
        row=$(needs_row "$worker" | jq -c 'if . == null then null else {worker, status, ask, why, id} end')
        note "\$ agency view needs-me   -> $row"
        [ "$row" != null ] || fail "needs-me does not show $worker"
        grep -q 'Bash' <<<"$row" || fail "needs-me's row does not say what is asked (Bash): $row"
        # `agency status` lists what needs the person by Ticket: the same ask, from the same binding.
        status_ask=$(agq status --json | jq -c --arg t "$ticket" '[.needsMe[] | select(.kind == "ticket" and .id == $t) | .ask][0] // null')
        note "\$ agency status   -> needsMe ask of Ticket $ticket: $status_ask"
        jq -e --arg m "$(jq -r .ask <<<"$row")" '.kind == "permission" and .msg == $m' <<<"$status_ask" >/dev/null \
          || fail "agency status does not show what $worker asks ($status_ask), as needs-me does ($row)"
        [ ! -e "$cwd/$file" ] || fail "$file exists before the answer: the worker did not wait"
        out=$(ag "$decision" "$worker") || fail "agency $decision $worker failed"
        # Whatever the person pressed answered this prompt and no other: nothing else is on the screen to ask, and nothing queued.
        note "ok: the person ran \`agency $decision $worker\` on the prompt that was on the screen"
        if [ "$decision" = deny ]; then
          # Measured: Escape on Claude's permission dialog rejects the call and interrupts the turn ("Interrupted · What should
          # Claude do instead?"). The worker then waits at its prompt for a person; it does not go on by itself.
          is_idle() { [ "$(hc get "$address" | jq -r '.status.state // "none"')" = idle ]; }
          until_true "the worker idle after the refusal" 60 is_idle
          screen=$(screen_text)
          note "+$((SECONDS - accepted))s after the refusal the worker is idle; its screen ends:"
          note "$(printf '%s\n' "$screen" | tail -6 | sed 's/^/  | /')"
          grep -q 'Interrupted' <<<"$screen" || fail "the refused worker's screen does not show the interrupted turn"
          [ ! -e "$cwd/$file" ] || fail "$file exists although the command was refused"
          note "ok: the refused command did not run; the turn was interrupted and the worker waits for the person"
          ag send "$worker" --if idle "Do not run that command or any other way to make the file. Call the orchestrator_report tool with state ready and summary: refused." >/dev/null \
            || fail "agency send to the refused worker failed"
        fi
      else
        # The prompt was answered once; a second one for the same Ticket is a prompt nobody read: say so and stop.
        sleep 1
        if [ "$(screen_text)" != "$prev" ]; then prev=$(screen_text); continue; fi
        note "+$((SECONDS - accepted))s a second permission prompt after the answer:"
        note "$(printf '%s\n' "$screen" | tail -16 | sed 's/^/  | /')"
        fail "a second prompt appeared in Ticket $ticket: one answer must answer exactly one prompt, and the worker was asked twice"
      fi
    fi
    if jq -e '.binding.state == "ended" and (.ticket.assignments[-1].report.state // "" | IN("failed", "blocked"))' "$root/show.json" >/dev/null; then
      note "$(jq -c '.ticket.assignments[-1].report' "$root/show.json")"
      fail "the worker ended without a ready report"
    fi
    sleep 1
  done
  [ "$asked" = 1 ] || fail "Ticket $ticket ended without the worker ever waiting at a permission prompt"
  note "+$((SECONDS - accepted))s Ticket $ticket ended: $(jq -c .ticket.ended "$root/show.json"); report $(jq -c '.ticket.assignments[-1].report | {state, summary}' "$root/show.json")"
  [ "$(jq -r .ticket.ended.outcome "$root/show.json")" = completed ] || fail "Ticket $ticket ended $(jq -c .ticket.ended "$root/show.json"), not completed"
  [ "$(jq -r '.ticket.assignments[-1].report.state' "$root/show.json")" = ready ] || fail "Ticket $ticket has no ready report"
  after_words=$(jq -c --arg a "$address" 'select(.method == "event") | .params | select(.terminal == $a and .type == "status") | .data.status | [.state, .kind]' "$root/hc-events.jsonl" 2>/dev/null | uniq | tr '\n' ' ' || true)
  note "hc's words for $address, repeats folded: ${after_words:-none}"
  removed() { hc ls --all >"$root/terminals.json" && jq -e --arg a "$address" 'all(.terminals[]; .address != $a)' "$root/terminals.json" >/dev/null; }
  until_true "the removal of terminal $address" 30 removed
  note "ok: $label done: Ticket $ticket completed, terminal $address gone"
}
bound() { agq ticket show "$ticket" --json >"$root/show.json" && jq -e '.binding.address != null or .ticket.ended != null' "$root/show.json" >/dev/null; }

# ---------------------------------------------------------------- A: approve
# Short fixed names: the folder is unique to this run, and a long stamped name was once rewritten by the model (haiku used the folder's).
fileA=proof-approve.txt
run_ticket "A (approve)" approve "$fileA" \
  "Use the Bash tool to run exactly this shell command: echo approved > $fileA . Do not use any other tool to create the file, and run no other command and no check. Then call the orchestrator_report tool with state ready and summary: ran the command. Do nothing else."
ticketA=$ticket
[ -f "$cwd/$fileA" ] || fail "$cwd/$fileA does not exist: the approved command did not run"
[ "$(cat "$cwd/$fileA")" = approved ] || fail "$fileA holds '$(head -c 80 "$cwd/$fileA")', not 'approved'"
note "ok: the approved command ran: $fileA holds 'approved'"

# ---------------------------------------------------------------- B: deny
fileB=proof-deny.txt
run_ticket "B (deny)" deny "$fileB" \
  "Use the Bash tool to run exactly this shell command: echo denied > $fileB . Run no other command and no check. Then call the orchestrator_report tool with state ready and summary: ran. Do nothing else."
ticketB=$ticket
[ ! -e "$cwd/$fileB" ] || fail "$cwd/$fileB exists: the denied command ran"
note "ok: the denied command did not run: $fileB does not exist; the worker's report: $(jq -r '.ticket.assignments[-1].report.summary' "$root/show.json")"

# ---------------------------------------------------------------- C: two prompts queued, one answer each
# Claude asks for several parallel tool calls one dialog at a time. One `agency approve` must answer the prompt on the screen and
# no other: the digit alone (no Enter after it) confirms a numbered choice, and the next dialog is left for the person to read.
fileC1=queue-one.txt fileC2=queue-two.txt
note ""
note "== C (two queued prompts): one answer answers one prompt"
said=$(ag say "In ONE message, call the Bash tool twice in parallel (two tool calls in that single message): first with exactly this shell command: echo one > $fileC1 , second with exactly this shell command: echo two > $fileC2 . Run no other command and no check. Then call the orchestrator_report tool with state ready and summary: both. Do nothing else." --json)
ticket=''
until_true "the Ticket the floor admits for trigger $(jq -r .trigger <<<"$said")" 60 new_ticket
seen_tickets+="$ticket "
ticketC=$ticket
accepted=$SECONDS
until_true "a bound worker for $ticket" 60 bound
worker=$(jq -r .binding.name "$root/show.json")
address=$(jq -r .binding.address "$root/show.json")
note "ok: Ticket $ticket admitted by rule; worker $worker at $address"
# ask_now: hc's own msg for the terminal now.
ask_now() { hc get "$address" | jq -r 'if .status.state == "blocked" and .status.kind == "permission" then .status.msg // "" else "" end'; }
prompt_up() { [ -n "$(ask_now)" ] && [ "$(screen_text)" = "$(sleep 1; screen_text)" ]; }
until_true "the first permission prompt" 120 prompt_up
first_msg=$(ask_now)
note "+$((SECONDS - accepted))s the first prompt: hc says: $first_msg"
note "$(screen_text | tail -12 | sed 's/^/  | /')"
row=$(needs_row "$worker"); note "\$ agency view needs-me   -> $(jq -c 'if . == null then null else {worker, status, ask} end' <<<"$row")"
jq -e --arg m "$first_msg" '.ask == $m' <<<"$row" >/dev/null || fail "needs-me's ask is not the prompt hc shows: $row"
first_file=$fileC1; grep -q "$fileC2" <<<"$first_msg" && first_file=$fileC2
second_file=$fileC2; [ "$first_file" = "$fileC2" ] && second_file=$fileC1
out=$(ag approve "$worker" --json)
[ "$(jq -r '.asked' <<<"$out")" = "$first_msg" ] || fail "the answer says it answered '$(jq -r .asked <<<"$out")', not the prompt that was shown"
[ "$(jq -c .keys <<<"$out")" = '["1"]' ] || fail "approve pressed $(jq -c .keys <<<"$out"), not [\"1\"] alone"
note "ok: approve answered the shown prompt, pressing $(jq -c .keys <<<"$out") and nothing after it"
# What each view shows from the answer until the second prompt: needs-me's ask can lag hc's own msg.
stale=0; second_msg=''
for _ in $(seq 1 120); do
  now=$(ask_now)
  if [ -n "$now" ] && [ "$now" != "$first_msg" ]; then
    second_msg=$now
    ask_view=$(needs_row "$worker" | jq -r '.ask // ""')
    note "+$((SECONDS - accepted))s the second prompt is up; hc says: $second_msg; needs-me's ask says: $ask_view"
    [ "$ask_view" = "$first_msg" ] && stale=1
    break
  fi
  sleep 0.25
done
[ -n "$second_msg" ] || fail "no second permission prompt appeared (hc's msg stayed '$(ask_now)')"
[ -e "$cwd/$first_file" ] || fail "the first command did not run after its approval"
[ ! -e "$cwd/$second_file" ] || fail "the second command ran although nobody answered its prompt: the digit or a key after it landed on it"
note "ok: after one answer the first command ran ($first_file) and the second did not ($second_file); the second prompt waited for the person"
note "measured: needs-me's ask was stale at the second prompt: $([ "$stale" = 1 ] && echo yes "(it still named the first prompt: a person who read needs-me then answered would approve the second unseen)" || echo "no (it already named the second)")"
until_true "the second prompt read" 30 prompt_up
out=$(ag approve "$worker" --json)
[ "$(jq -r '.asked' <<<"$out")" = "$second_msg" ] || fail "the second answer says '$(jq -r .asked <<<"$out")', not '$second_msg'"
# Until the Ticket ends: a further prompt (the model's own check, say) is a prompt like any other, read and answered one at a time.
extras=0
until [ "$(agq ticket show "$ticket" --json | tee "$root/show.json" | jq -r '.ticket.ended // empty')" != "" ]; do
  [ "$SECONDS" -lt $((accepted + attempt_seconds)) ] || fail "Ticket $ticket did not end within ${attempt_seconds}s"
  if [ -n "$(ask_now)" ] && [ "$(screen_text)" = "$(sleep 1; screen_text)" ]; then
    extra_msg=$(ask_now)
    out=$(ag approve "$worker" --json)
    [ "$(jq -r '.asked' <<<"$out")" = "$extra_msg" ] || fail "the answer says '$(jq -r .asked <<<"$out")', not the prompt that was shown: '$extra_msg'"
    extras=$((extras + 1))
    note "ok: a further prompt of the model's own, read and answered by itself: $extra_msg"
  fi
  sleep 1
done
[ "$(jq -r .ticket.ended.outcome "$root/show.json")" = completed ] || fail "Ticket $ticket ended $(jq -c .ticket.ended "$root/show.json"), not completed"
[ -f "$cwd/$fileC1" ] && [ -f "$cwd/$fileC2" ] || fail "not both queued commands ran"
note "ok: C done: both prompts answered one at a time; both files written; Ticket $ticket completed"

# ---------------------------------------------------------------- evidence from Claude's own record
note ""
note "== the transcripts: what Claude recorded of each permission"
for t in $ticketA $ticketB $ticketC; do
  s=$(agq ticket show "$t" --json | jq -r '.binding.sessionId // empty')
  [ -n "$s" ] || { note "Ticket $t: the binding names no session id"; continue; }
  f="$account/projects/$project/$s.jsonl"
  [ -f "$f" ] || { note "Ticket $t: no transcript $f"; continue; }
  note "Ticket $t session $s: tools run: $(jq -r 'select(.type == "assistant") | .message.content[]? | select(.type == "tool_use") | .name' "$f" | tr '\n' ' ')"
  note "  permission records: $(jq -c 'select(.type == "permission-mode") | .permissionMode' "$f" | sort -u | tr '\n' ' ')"
  note "  tool results: $(jq -c 'select(.type == "user") | .message.content[]? | select(.type == "tool_result") | {is_error: (.is_error // false), content: (.content | tostring | .[0:90])}' "$f" | head -4 | tr '\n' ' ')"
done
trust_entry=$(jq -c --arg c "$cwd" '.projects[$c] // null | if . == null then null else {hasTrustDialogAccepted} end' "$account/.claude.json" 2>/dev/null || echo '?')
note "written under $account by the real launches: sessions $(find "$account/projects/$project" -name '*.jsonl' -newer "$root/claude-start" 2>/dev/null | wc -l) in projects/$project, .claude.json projects[\"$cwd\"] = $trust_entry, history.jsonl lines naming $cwd: $({ grep -cF "\"$cwd\"" "$account/history.jsonl" 2>/dev/null || true; })"

E2E_EVIDENCE="Tickets $ticketA (approved), $ticketB (denied), $ticketC (two queued prompts)"
e2e_stop
