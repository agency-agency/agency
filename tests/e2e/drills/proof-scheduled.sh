#!/usr/bin/env bash
# tests/e2e/drills/proof-scheduled.sh: proof of line 5 of D. A scheduled occurrence record placed in the inbox is admitted by
# rule and runs; the same record replayed after a restart starts nothing.
#
#   tests/e2e/drills/proof-scheduled.sh [--transcript FILE] [--keep]
#
#   The inbox is this private floor's own (`inbox/scheduled` beside its state directory), never the live one: the script
#   checks it is under its own root before it writes anything.
#   1. A record (OccurrenceRecordSchema, packages/floor/src/sources/scheduled.ts) is written the way the heartbeat does: a
#      temporary name, then renamed to *.json. The Source reads it, moves it to .done/, and a Ticket opens whose Decision
#      says it was admitted by rule (no person, no agent); the worker runs and the Ticket completes with the record's summary.
#   2. The floor is stopped and started again. The identical record (same bytes, new file name) is placed in the inbox. The
#      Source reads it and moves it away, and nothing starts: the Ticket count, the Evals started, the terminals on the
#      core and the Assignments are what they were, counted after a settle longer than the Source's read interval.
# It exits 0 only when every step held.
set -euo pipefail
. "$(dirname "$(readlink -f "$0")")/lib.sh"
drill_init proof-scheduled "$@"

start_core
write_host
start_floor

terminals() { hc ls --all | jq '.terminals | length'; }
rows() { agq view recent --limit 500 --json | jq -c '[.rows[] | if type == "array" then {type: .[2], ticket: .[3], thread: .[4]} else . end]'; }
tickets() { agq ticket ls --json | jq 'length'; }
evals_started() { agq view recent --limit 500 --json | jq '[.rows[] | if type == "array" then {type: .[2]} else . end | select(.type == "eval.started")] | length'; }

step "1. a record in the floor's own inbox is admitted by rule and its worker runs"
# The Source's inbox is `inbox/scheduled` beside the floor's state directory (the CLI shows it nowhere; the panel's settings do),
# so a private floor reads one under its own root. The drill's root must contain it, so the live inbox is never written.
expected="$floor/inbox/scheduled"
inbox=$expected
case "$inbox" in "$root"/*) ;; *) fail "the inbox $inbox is not under the drill's root $root" ;; esac
[ -d "$inbox" ] || fail "the Source made no inbox at $inbox"

record=$(jq -n --arg cwd "$floor/cwd" '{v: 1, kind: "schedule", namespace: "e2e/proof", item: "nightly-proof", name: "Nightly proof",
  cwd: $cwd, due: "2026-11-28T02:00:00.000Z", missed: 0, revision: "3f9d2b7c1a0e",
  text: "Do the nightly proof, and change nothing.\nFAKE:summary=the scheduled work ran", recipe: "gated", by: "scheduled-heartbeat", at: "2026-11-28T02:00:04.000Z"}')
drop() { printf '%s\n' "$record" >"$inbox/.$1.tmp" && mv "$inbox/.$1.tmp" "$inbox/$1.json"; }
drop e2e-proof-nightly-proof-20261128T020000Z
note "dropped $inbox/e2e-proof-nightly-proof-20261128T020000Z.json"
waiting() { ls "$inbox"/*.json >/dev/null 2>&1; }
read_away() { ! waiting; }
until_true "the Source reading the record out of the inbox" 40 read_away
[ -f "$inbox/.done/e2e-proof-nightly-proof-20261128T020000Z.json" ] || fail "the read record is not in .done/: $(ls -A "$inbox" "$inbox/.done" "$inbox/.bad" | tr '\n' ' ')"
thread_of() { ticket_on 'scheduled:e2e-proof-nightly-proof-20261128T020000Z'; }
until_true "the Ticket of the occurrence" 40 thread_of
show
decision=$(jq -c '[.events[] | select(.type | test("decision|admitted"))] | .[0] // empty' "$root/show.json")
note "Ticket $ticket; origin $(jq -c '.ticket.origin' "$root/show.json")"
note "events: $(jq -c '[.events[].type]' "$root/show.json")"
[ "$(jq -r '.ticket.origin.triggerIds[0]' "$root/show.json")" != null ] || fail "Ticket $ticket names no Trigger"
mandate=$(jq -c '.ticket.mandate // .mandate // empty' "$root/show.json")
note "mandate: ${mandate:-none}"
admitted_by_rule() { show && jq -e 'tostring | test("admitted by rule|\"via\":\"admission\"")' "$root/show.json" >/dev/null; }
admitted_by_rule || fail "Ticket $ticket carries no sign of rule admission: $(jq -c '.ticket | {mandate, origin}' "$root/show.json")"
assignment_runs 1
open_gate
ticket_ends completed
[ "$(jq -r '.ticket.assignments[0].report.summary' "$root/show.json")" = 'the scheduled work ran' ] || fail "the report is not the worker's"
first_ticket=$ticket
note "ok: the occurrence in the inbox became Ticket $first_ticket, admitted by rule, and its worker reported 'the scheduled work ran'"

step "2. restart the floor; the same record replayed starts nothing"
tickets_before=$(tickets)
evals_before=$(evals_started)
[ "$tickets_before" = 1 ] || fail "expected one Ticket before the restart, the floor holds $tickets_before"
stop_floor
start_floor
drop e2e-proof-nightly-proof-replayed
note "replayed the same record as $inbox/e2e-proof-nightly-proof-replayed.json"
until_true "the Source reading the replayed record out of the inbox" 40 read_away
# the Source reads every pollSeconds (default 10); settle two further rounds before counting, not from the move alone.
sleep 25
[ "$(tickets)" = "$tickets_before" ] || fail "the replay opened a Ticket: $(tickets) Tickets, not $tickets_before"
[ "$(evals_started)" = "$evals_before" ] || fail "the replay started an Eval: $(evals_started), not $evals_before"
[ "$(terminals)" = 0 ] || fail "the replay launched a worker: $(hc ls --all | jq -c '[.terminals[] | {address, name, state}]')"
show "$first_ticket"
[ "$(jq '.ticket.assignments | length' "$root/show.json")" = 1 ] || fail "the first Ticket was run again"
[ "$(ls "$inbox/.bad" | wc -l)" = 0 ] || fail "the replay was quarantined as invalid: $(ls "$inbox/.bad")"
ls "$inbox"/.done/*.json >/dev/null
note "eval.started threads: $(agq view recent --limit 500 --json | jq -c '[.rows[] | if type == "array" then {type: .[2], thread: .[4]} else . end | select(.type == "eval.started") | .thread]')"
note "ok: the replayed record was read and moved to .done/ ($(ls "$inbox/.done" | tr '\n' ' ')); Tickets $(tickets), Evals started $(evals_started), terminals $(terminals), Assignments of Ticket $first_ticket 1; nothing started"

note ""
note "evidence: floor $floor_id on core $core_id; Ticket $first_ticket from the record in $inbox"
drill_done
