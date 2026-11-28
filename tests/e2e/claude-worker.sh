#!/usr/bin/env bash
# tests/e2e/claude-worker.sh: one real Claude Code worker through the floor, on a private hc core: the shipped `claude` recipe
# (every permission open, the floor's MCP bridge, the model from the recipe), admitted by rule from one `agency say`.
#
#   tests/e2e/claude-worker.sh [--transcript FILE] [--keep] [--seconds N] [--cwd DIR]
#
#   --transcript FILE  also write the transcript (every command, the answers that prove each step) to FILE, and the
#                      floor's own log beside it as <FILE without .txt>-floor.log. E2E_TRANSCRIPT=FILE does the same.
#   --keep             leave the test root (/var/tmp/ff-e2e-claude-*) in place.
#   --seconds N        how long the worker may take, from its accept to its Ticket's end (default 600).
#   --cwd DIR          run the worker in DIR, a directory the account already trusts, itself or (outside a git
#                      repository) through a folder above it: Claude 2.1.331 counts a trusted ancestor; the run records
#                      whether the folder-trust dialog still showed. It writes hello-<ts>.txt there. E2E_CLAUDE_CWD=DIR does
#                      the same. Without it the worker gets a fresh /tmp/ff-overnight/e2e/claude-<ts>-<n> and the script
#                      answers the trust dialog.
#
# One run is one attempt: run it at most twice (an attempt and one retry). Each run spends one short session of the Claude
# account that E2E_CLAUDE_CONFIG_DIR names (default ~/.claude-work). The account is used in place: this script never
# copies, prints or edits anything there; Claude itself writes its new session there. That is why no spec runs this script
# and ./check-runtime never reaches it. E2E_CLAUDE_BIN (default: claude on PATH) and E2E_CLAUDE_MODEL (default: the shipped
# recipe's own model) pick the program and the model; E2E_STOP_GRACE (default 5) is the floor's executor.stopGraceSeconds.
#
# Outside ~/.local/bin/runtime-test it records the live user units (hc-*, dshd*, herdr*) and the entries of the real
# /run/user/<uid>/{herdr-core,agency-floor}, runs itself inside the wrapper (through scripts/with-node), and afterwards
# checks that both are unchanged and that no process of the test tree is left on the host (as tests/e2e/proof.sh does).
# Inside the wrapper it runs the steps:
#   1. asserts the private runtime, starts a private herdr-core (the fleet 0.1.22) from a cleared environment, and follows
#      its events (`hc events`) from the start, so every OSC 7501 report hc parses is on record;
#   2. the gates: claude --version is at least 2.1.286, the account dir holds its credentials file (checked by name only),
#      and the worker's directory is a fresh /tmp/ff-overnight/e2e/claude-<ts>-<n> (or the given --cwd);
#   3. writes a host whose default recipe `claude` is the shipped one, read from packages/service/examples/floor.jsonc
#      itself (the brief first, `--model {model}`, `--dangerously-skip-permissions`, `--mcp-config {mcpConfig}
#      --strict-mcp-config`) with this run's paths, and starts bin/agency-service as factory-floor.service does;
#   4. `agency say` the task (write hello.txt, or hello-<ts>.txt in a given --cwd, then orchestrator_report ready): the floor
#      admits it by rule under the default recipe, with no `eval decide` and no person's accept;
#   5. watches the worker: when its screen shows the folder-trust dialog the script, as the person, answers it once
#      through the private core (`hc keys`: down to "Yes, I trust this folder", whose cursor starts on "No, exit", then
#      Enter); it records each status hc holds for the terminal, and the environment names of the Claude process and of
#      its `agency mcp` bridge; a worker that ends with a failed or blocked report ends the attempt;
#   6. the Ticket ends completed by Claude's own orchestrator_report, hello.txt holds one line; the script follows the
#      terminal from the report to its end (each status and turn hc shows), and the terminal is removed; it records the
#      bridge's `agency mcp: connected … as worker` line, the tools Claude was first shown, the 7501 words hc saw and the
#      word the report's turn ended on, the session id (the recipe passes --session-id) and transcript path, and every file
#      written under the account dir while it ran. With a report grace the transcript must hold the report's tool_use and
#      its tool_result: the floor stopped the worker only after its turn ended (G1);
#   7. SIGTERM ends the floor with 0; the core stops; no process of the test tree is left (the D-Bus session daemons Claude
#      autolaunches in the sandbox, which has no session bus, are named and stopped).
# It exits 0 only when every step held.
set -euo pipefail

self=$(readlink -f "$0")
repo=$(cd "$(dirname "$self")/../.." && pwd)
E2E_NAME=claude-worker
E2E_OK='CLAUDE WORKER OK'
E2E_TAKES_CWD=1
# The arguments, the outer host checks, steps 1 to 3 and step 7 (e2e_stop) are claude-lib.sh's, shared with
# claude-approval.sh, claude-doorbell.sh and claude-standing.sh.
# shellcheck source=tests/e2e/claude-lib.sh
. "$(dirname "$self")/claude-lib.sh"

# ---------------------------------------------------------------- 4. the task, accepted by a person
note ""
note "== step 4: agency say the task; the floor admits it by rule under the default recipe (no eval decide)"
task="Create a file named $hello in the current directory whose whole content is the single line: hello from claude. "
task+="Then call the orchestrator_report tool with state ready and summary: wrote $hello. Do nothing else."
touch "$root/claude-start"
said=$(ag say "$task" --json)
say_trigger=$(jq -r .trigger <<<"$said")
ticket=''
admitted() {
  agq ticket ls --json >"$root/tickets.json" || return 1
  ticket=$(jq -r '.[0].id // empty' "$root/tickets.json")
  [ -n "$ticket" ]
}
until_true "the Ticket the floor admits for trigger $say_trigger" 60 admitted
[ "$(jq -r 'length' "$root/tickets.json")" = 1 ] || fail "more than one Ticket after one say: $(jq -c '[.[] | {id, title}]' "$root/tickets.json")"
accepted_at=$SECONDS
note "ok: trigger $say_trigger was admitted by rule as Ticket $ticket at $(date +%T)"

# ---------------------------------------------------------------- 5. watch the worker
note ""
note "== step 5: the worker runs; the script acts as the person only for the folder-trust dialog"
bound() { agq ticket show "$ticket" --json >"$root/show.json" && jq -e '.binding.address != null or .ticket.ended != null' "$root/show.json" >/dev/null; }
until_true "a bound worker for $ticket" 60 bound
jq -e '.ticket.ended == null' "$root/show.json" >/dev/null || fail "Ticket $ticket ended before its worker ran: $(jq -c .ticket.ended "$root/show.json")"
worker=$(jq -r .binding.name "$root/show.json")
address=$(jq -r .binding.address "$root/show.json")
note "\$ agency ticket show $ticket --json   -> binding $(jq -c '.binding | {state, name, address, recipe, core}' "$root/show.json")"
note "\$ hc get $address   -> $(hc get "$address" | jq -c '{name, state, identity, labels}')"
frozen_env=$(jq -r '.binding.frozen.env // [] | join(" ")' "$root/show.json")
note "the floor's launch environment (names): ${frozen_env:-?}"
case " $frozen_env " in *" CLAUDECODE "*|*" CLAUDE_CODE_"*) fail "the floor passed a CLAUDECODE/CLAUDE_CODE_* variable to the worker" ;; esac
trust_pressed=0 claude_env='' bridge_env='' last_status='' last_screen='' screen_since=$SECONDS first_screen=0 ended=0
deadline=$((accepted_at + attempt_seconds))
while :; do
  if agq ticket show "$ticket" --json >"$root/show.json" && jq -e '.ticket.ended != null' "$root/show.json" >/dev/null; then ended=1; break; fi
  [ "$SECONDS" -lt "$deadline" ] || break
  kill -0 "$floor_pid" 2>/dev/null || fail "the floor exited while its worker ran"
  got=$(hc get "$address" 2>/dev/null || true)
  status=$(jq -c '.status // null' <<<"$got" 2>/dev/null || echo '?')
  if [ "$status" != "$last_status" ]; then note "+$((SECONDS - accepted_at))s hc status of $address: $status"; last_status=$status; fi
  pid=$(jq -r '.foreground.pid // empty' <<<"$got" 2>/dev/null || true)
  if [ -z "$claude_env" ] && [ -n "$pid" ] && [ "$(tr '\0' ' ' <"/proc/$pid/cmdline" 2>/dev/null | cut -d' ' -f1)" = claude ]; then
    claude_env=$(env_names "$pid" | tr '\n' ' ')
    note "+$((SECONDS - accepted_at))s the Claude process (pid $pid) has the environment names: $claude_env"
  fi
  if [ -z "$bridge_env" ]; then
    for d in /proc/[0-9]*; do
      if tr '\0' ' ' <"$d/cmdline" 2>/dev/null | grep -q 'packages/cli/src/main.ts mcp'; then
        bridge_env=$(env_names "${d#/proc/}" | tr '\n' ' ')
        note "+$((SECONDS - accepted_at))s the agency mcp bridge (pid ${d#/proc/}) has the environment names: $bridge_env"
        break
      fi
    done
  fi
  screen=$(claude_screen)
  if [ "$screen" != "$last_screen" ]; then last_screen=$screen; screen_since=$SECONDS; fi
  if [ "$first_screen" = 0 ] && [ -n "$(tr -d '[:space:]' <<<"$screen")" ]; then
    first_screen=1
    note "+$((SECONDS - accepted_at))s first screen (agency read $worker):"
    note "$(printf '%s\n' "$screen" | grep -v '^[[:space:]]*$' | head -25 | cut -c1-140 | sed 's/^/  | /')"
  fi
  # Measured on 2.1.331 (run 02:32): the dialog's cursor starts on "No, exit", so Enter alone exits Claude ("Claude Code
  # didn't start because this folder isn't trusted"). The person moves to "Yes, I trust this folder" first, and presses
  # Enter only once the screen shows the cursor there.
  if [ "$trust_pressed" = 0 ] && grep -qiE 'yes, i trust this folder' <<<"$screen"; then
    note "+$((SECONDS - accepted_at))s the folder-trust dialog is on the screen:"
    note "$(printf '%s\n' "$screen" | grep -v '^[[:space:]]*$' | head -20 | cut -c1-140 | sed 's/^/  | /')"
    if ! grep -qE '❯ *Yes, I trust this folder' <<<"$screen"; then
      grep -qE '❯ *No, exit' <<<"$screen" || fail "the trust dialog's cursor is on neither choice"
      pressed=$(hc keys "$address" down) || fail "hc keys $address down failed"
      note "+$((SECONDS - accepted_at))s the cursor is on \"No, exit\": \$ hc keys $address down   -> $pressed"
      on_yes() { claude_screen | grep -qE '❯ *Yes, I trust this folder'; }
      until_true "the trust dialog's cursor on Yes" 10 on_yes
    fi
    pressed=$(hc keys "$address" enter) || fail "hc keys $address enter failed"
    trust_pressed=1
    note "+$((SECONDS - accepted_at))s the cursor is on \"Yes, I trust this folder\"; the person pressed Enter once: \$ hc keys $address enter   -> $pressed"
  fi
  # A failed or blocked report leaves the Ticket open for a person (core assignments.ts report): this attempt is over.
  if jq -e '.binding.state == "ended" and (.ticket.assignments[-1].report.state // "" | IN("failed", "blocked"))' "$root/show.json" >/dev/null; then
    note "+$((SECONDS - accepted_at))s the worker ended with report $(jq -c '.ticket.assignments[-1].report' "$root/show.json"); the screen:"
    note "$(claude_screen | grep -v '^[[:space:]]*$' | tail -20 | cut -c1-140 | sed 's/^/  | /')"
    fail "the worker ended without a ready report"
  fi
  if [ $((SECONDS - screen_since)) -ge 180 ]; then
    note "+$((SECONDS - accepted_at))s the screen has not changed for 180 s:"
    note "$(printf '%s\n' "$screen" | grep -v '^[[:space:]]*$' | tail -30 | cut -c1-140 | sed 's/^/  | /')"
    fail "the worker is stuck; this attempt ends"
  fi
  sleep 1
done
if [ "$ended" = 0 ]; then
  note "the screen when the time ran out:"
  note "$(claude_screen | grep -v '^[[:space:]]*$' | tail -30 | cut -c1-140 | sed 's/^/  | /')"
  fail "Ticket $ticket did not end within ${attempt_seconds}s of its accept"
fi
note "+$((SECONDS - accepted_at))s Ticket $ticket ended: $(jq -c .ticket.ended "$root/show.json")"
# From the report on, the floor stops the worker once its turn ends, at most executor.stopGraceSeconds later (F25, G1):
# follow what hc shows of the terminal until it ends, with the time since the script saw the Ticket's end.
ended_ms=$(date +%s%3N)
last_seen='' after_report=''
while :; do
  got=$(hc get "$address" 2>/dev/null || true)
  seen=$(jq -c '{state, turn, status: (if .status == null then null else .status.state end), reason}' <<<"$got" 2>/dev/null || echo '{"state":"gone"}')
  [ -n "$seen" ] || seen='{"state":"gone"}'
  if [ "$seen" != "$last_seen" ]; then
    line="+$(( $(date +%s%3N) - ended_ms ))ms $seen"
    note "  after the report: hc get $address   -> $line"
    after_report+="$line"$'\n'
    last_seen=$seen
  fi
  case "$(jq -r .state <<<"$seen")" in finished|gone) break ;; esac
  [ $(( $(date +%s%3N) - ended_ms )) -lt $(( (grace + 15) * 1000 )) ] || fail "worker $worker still runs $((grace + 15))s after its report"
  sleep 0.1
done

# ---------------------------------------------------------------- 6. the evidence
note ""
note "== step 6: the Ticket, $hello, and what the run measured"
note "\$ agency ticket show $ticket --json   -> ended $(jq -c .ticket.ended "$root/show.json"), report $(jq -c '.ticket.assignments[-1].report' "$root/show.json")"
[ "$(jq -r .ticket.ended.outcome "$root/show.json")" = completed ] || fail "Ticket $ticket ended $(jq -c .ticket.ended "$root/show.json"), not completed"
[ "$(jq -r '.ticket.assignments[-1].report.state' "$root/show.json")" = ready ] || fail "the last Assignment has no ready report"
removed() { hc ls --all >"$root/terminals.json" && jq -e --arg a "$address" 'all(.terminals[]; .address != $a)' "$root/terminals.json" >/dev/null; }
until_true "the removal of terminal $address" 30 removed
note "ok: Ticket $ticket completed on a ready report; terminal $address is gone from the private core"
[ -f "$cwd/$hello" ] || fail "$cwd/$hello does not exist"
lines=$(wc -l <"$cwd/$hello")
note "\$ cat $cwd/$hello   -> $(head -c 200 "$cwd/$hello" | jq -Rsc .) ($lines newline(s), $(wc -c <"$cwd/$hello") bytes)"
[ "$(grep -c . "$cwd/$hello")" = 1 ] || fail "$hello does not hold exactly one line"
note "ok: $hello holds one line; the folder holds: $(ls -A "$cwd" | tr '\n' ' ')"

kill "$events_pid" 2>/dev/null || true
wait "$events_pid" 2>/dev/null || true
events_pid=''
# The bridge's side of the link: its own lines (AGENCY_MCP_LOG), which say whom the floor took it for.
if [ -f "$mcp_log" ]; then
  note "the bridge's link lines ($mcp_log):"
  note "$(head -20 "$mcp_log" | cut -c1-240 | sed 's/^/  /')"
fi
bridge_line=$(grep -o 'agency mcp: connected .*' "$mcp_log" 2>/dev/null | head -1 || true)
# Claude's side: its MCP log for the orchestrator server, under the worker's HOME.
mcp_logs="$floor/home/.cache/claude-cli-nodejs/$project"
claude_mcp=$(find "$mcp_logs/mcp-logs-orchestrator" -name '*.jsonl' 2>/dev/null | head -1)
if [ -n "$claude_mcp" ]; then
  note "Claude's MCP log of the orchestrator server ($claude_mcp):"
  note "$(jq -r '"\(.timestamp) \(.debug // .error // .)"' "$claude_mcp" 2>/dev/null | grep -v 'Channel notifications skipped' | head -20 | cut -c1-240 | sed 's/^/  /')"
fi
note "Claude's MCP logs for this cwd: $(ls "$mcp_logs" 2>/dev/null | sed 's/^mcp-logs-//' | tr '\n' ' ')(servers it started)"
# The session: the transcript of the id the recipe passed. With stopGraceSeconds 0 Claude's last transcript lines may
# never reach the file, since the floor ends the terminal as soon as the report lands; its tools-used records name every
# tool it ran.
session=$session_id transcript_file="$account/projects/$project/$session_id.jsonl"
[ -f "$transcript_file" ] || fail "no transcript $transcript_file for the session id the recipe passed"
calls=$(jq -r 'select(.type == "assistant") | .message.content[]? | select(.type == "tool_use") | .name' "$transcript_file" 2>/dev/null | tr '\n' ' ' || true)
used=$(jq -c 'select(.type == "tools-used") | .tools' "$transcript_file" 2>/dev/null | tail -1)
models=$(jq -r 'select(.type == "assistant") | .message.model // empty' "$transcript_file" 2>/dev/null | sort -u | tr '\n' ' ' || true)
mode=$(jq -r 'select(.type == "permission-mode") | .permissionMode' "$transcript_file" 2>/dev/null | sort -u | tr '\n' ' ' || true)
# What Claude was shown of the orchestrator server, delta by delta (MCP tools are deferred: named, loaded by ToolSearch).
deltas=$(jq -c 'select(.type == "attachment" and .attachment.type == "deferred_tools_delta") | .attachment
  | {pending: .pendingMcpServers, failed: .failedMcpServers,
     orchestrator: [.addedNames[]? | if type == "object" then .name else . end | select(startswith("mcp__orchestrator__"))],
     others: ([.addedNames[]? | if type == "object" then .name else . end | select(startswith("mcp__orchestrator__") | not)] | length)}' \
  "$transcript_file" 2>/dev/null || true)
first_shown=$(jq -r 'select(.orchestrator | length > 0) | .orchestrator | join(" ")' <<<"$deltas" 2>/dev/null | head -1 || true)
note "session $session: transcript $transcript_file ($(wc -l <"$transcript_file") lines)"
note "  permission mode: $mode; models: $models"
note "  assistant tool calls written to the file, in order: ${calls:-none}"
note "  tools-used (Claude's own record of every tool it ran): ${used:-none}"
note "  deferred-tool deltas Claude was given (orchestrator names; how many other names; servers still pending):"
note "$(printf '%s\n' "${deltas:-none}" | cut -c1-400 | sed 's/^/    /')"
jq -e 'index("mcp__orchestrator__orchestrator_report") != null' <<<"${used:-[]}" >/dev/null || grep -qw mcp__orchestrator__orchestrator_report <<<"$calls" \
  || fail "the transcript records no mcp__orchestrator__orchestrator_report call: the report was not Claude's own"
note "ok: the ready report is Claude's own mcp__orchestrator__orchestrator_report call"
# G1: the report's tool_use and its tool_result are both in the transcript, and what Claude wrote after the result.
report_use=$(jq -r 'select(.type == "assistant") | .message.content[]? | select(.type == "tool_use" and .name == "mcp__orchestrator__orchestrator_report") | .id' \
  "$transcript_file" 2>/dev/null | head -1 || true)
report_result=''
if [ -n "$report_use" ]; then
  report_result=$(jq -c --arg id "$report_use" 'select(.type == "user") | .message.content[]? | select(.type == "tool_result" and .tool_use_id == $id)
    | {is_error: (.is_error // false), content: (.content | tostring | .[0:200])}' "$transcript_file" 2>/dev/null | head -1 || true)
fi
# The records after the one that holds the result (Claude writes one compact JSON object per line).
after_result=$(awk -v id="${report_use:-none}" 'found {print} index($0, "\"tool_use_id\":\"" id "\"") {found=1}' "$transcript_file" \
  | jq -c 'select(.type == "assistant") | [.message.content[]? | if .type == "text" then {text: (.text | .[0:120])} else {type} end]' 2>/dev/null | head -5 | tr '\n' ' ' || true)
note "transcript: the report's tool_use: ${report_use:-none}; its tool_result: ${report_result:-none}"
note "transcript: what the assistant wrote after that result: ${after_result:-nothing}"
last_type=$(tail -1 "$transcript_file" | jq -r '.type // "?"' 2>/dev/null || echo '?')
note "transcript: $(wc -l <"$transcript_file") lines; the last record's type: $last_type"
if [ "$grace" -gt 0 ]; then
  [ -n "$report_use" ] || fail "the transcript holds no tool_use of mcp__orchestrator__orchestrator_report (grace ${grace}s)"
  [ -n "$report_result" ] || fail "the transcript holds the report's tool_use but not its tool_result: the worker was stopped mid-turn (grace ${grace}s)"
  note "ok: the transcript holds the report's tool_use and its tool_result: the floor let the turn end (grace ${grace}s)"
fi
# The 7501 words: every status event hc recorded for the terminal, in order.
# `hc events` prints the core's notifications as they come: {method: event, params: {type, terminal, seq, data}}; a status
# event's data is {status, records, reported}, where reported says the status came from the program's own OSC 7501.
events() { jq -c --arg a "$address" 'select(.method == "event") | .params | select(.terminal == $a)' "$root/hc-events.jsonl" 2>/dev/null || true; }
words=$(events | jq -c 'select(.type == "status") | {seq, reported: .data.reported, status: .data.status}' 2>/dev/null | head -80 || true)
note "hc events for $address: $(events | jq -r .type | uniq -c | awk '{printf "%s×%s ", $2, $1}')"
note "status events hc recorded for $address (one per line, in order; reported = from the program's own OSC 7501):"
note "$(printf '%s\n' "${words:-none}" | cut -c1-220 | sed 's/^/  /')"
seven=$(jq -r 'if .status == null then "null" else "\(.status.state)\(if .status.kind then ":" + .status.kind else "" end)" end' <<<"${words:-}" 2>/dev/null | uniq | tr '\n' ' ' || true)
apps=$(jq -r '.status.app // empty' <<<"${words:-}" 2>/dev/null | sort | uniq -c | awk '{printf "%s×%s ", $2, $1}' || true)
finished=$(events | jq -c 'select(.type == "finished") | .data' | head -1)
note "finished event for $address: ${finished:-none}"
# The word each turn ended on (hc's `turn` event: the root word when the status left working; null: it cleared).
turn_words=$(events | jq -c 'select(.type == "turn") | .data' 2>/dev/null | tr '\n' ' ' || true)
note "turn events for $address (the word each turn ended on): ${turn_words:-none}"
ended_at=$(jq -r .ticket.ended.at "$root/show.json")
finished_ms=$(jq -r '.finished_ms // empty' <<<"${finished:-null}" 2>/dev/null || true)
stop_after=''
if [ -n "$finished_ms" ]; then stop_after=$(( finished_ms - $(date -d "$ended_at" +%s%3N) )); fi
note "the Ticket ended at $ended_at; the terminal finished ${stop_after:-?} ms later (executor.stopGraceSeconds $grace)"
note "what hc showed of the terminal from the Ticket's end to its own (as the script polled it):"
note "$(printf '%s' "${after_report:-none}" | sed 's/^/  /')"
# What changed under the account dir while the worker ran: this session's own files by name, the rest only counted (the
# account is shared with every live session on this seat).
own='' others=''
while IFS= read -r path; do
  [ -n "$path" ] || continue
  # A given --cwd's project dir holds other sessions too: only this session's id marks its own files there.
  if [[ -n "$session" && "$path" == *"$session"* ]] || { [ -z "$given_cwd" ] && [[ "$path" == *"$project"* ]]; }; then own+="$path"$'\n'
  else others+="$path"$'\n'; fi
done < <(find "$account" -xdev -type f -newer "$root/claude-start" -printf '%P\n' 2>/dev/null | sort)
note "files written under $account while the worker ran:"
note "  this session's own: $(printf '%s' "$own" | tr '\n' ' ')"
note "  others (other live sessions on the seat, or shared files), by top-level entry: $(printf '%s' "$others" | sed 's|/.*||' | sort | uniq -c | awk '{printf "%s×%s ", $2, $1}')"
trust_entry=$(jq -c --arg c "$cwd" '.projects[$c] // null | if . == null then null else {hasTrustDialogAccepted} end' "$account/.claude.json" 2>/dev/null || echo '?')
note "  $account/.claude.json projects[\"$cwd\"]: $trust_entry"
note "  $account/history.jsonl lines naming $cwd (the prompt history): $(grep -cF "\"$cwd\"" "$account/history.jsonl" 2>/dev/null || echo 0)"
note ""
note "measured: claude $semver ($model); folder-trust dialog: $([ "$trust_pressed" = 1 ] && echo 'shown, Enter pressed once' || echo 'not shown')"
note "measured: bridge line: ${bridge_line:-none (no AGENCY_MCP_LOG line)}"
note "measured: the first orchestrator tools Claude was shown: ${first_shown:-none}$(grep -q whoami <<<"$first_shown" && echo ' (whoami only: the floor did not know the bridge yet)')"
note "measured: HC_TERMINAL_ID $(grep -qw HC_TERMINAL_ID <<<"$bridge_env" && echo 'reached' || echo 'did not reach') the bridge; AGENCY_WORKER $(grep -qw AGENCY_WORKER <<<"$bridge_env" && echo 'reached' || echo 'did not reach') it"
note "measured: CLAUDE* names in the Claude process: $(tr ' ' '\n' <<<"$claude_env" | grep '^CLAUDE' | tr '\n' ' ')"
note "measured: OSC 7501 words hc saw (state:kind, repeats folded): ${seven:-none}; app on each report: ${apps:-none}"
note "measured: the word the report's turn ended on (last turn event): $(jq -r '.state // "null"' <<<"$(events | jq -c 'select(.type == "turn") | .data' | tail -1)" 2>/dev/null || echo none); the stop came ${stop_after:-?} ms after the Ticket's end"
note "measured: session $session, transcript $transcript_file"

E2E_EVIDENCE="Ticket $ticket, worker $worker ($address), session $session"
e2e_stop
