#!/usr/bin/env bash
# tests/e2e/drills/scheduled.sh: the scheduled drill. An occurrence record placed in the floor's inbox is admitted by rule and
# runs; the same record replayed after a restart starts nothing.
#
#   tests/e2e/drills/scheduled.sh [--transcript FILE] [--keep]
#
#   The inbox is the private floor's own, `inbox/scheduled` beside its state directory (`inboxOf` in
#   packages/floor/src/sources/scheduled.ts), never the live one: the drill checks it is under its own root before it writes.
#   1. One record (`OccurrenceRecordSchema`) is handed over as the heartbeat hands one over: under the heartbeat's name for it,
#      written as a dot-file, then renamed to *.json. The Source moves it to .done/ and the rule admits it, with no person and
#      no agent: a Ticket titled namespace:item, its Mandate explicit on the Source's `occurrence` row, a Decision on the
#      occurrence's Thread. The worker runs under the record's recipe in the record's directory, and its report ends the Ticket.
#   2. The floor is stopped and started again, and the same bytes are replayed twice: under the record's own name, as a crash
#      between the receive and the move to .done/ leaves it, and under another name. The Source reads both into .done/ and
#      nothing starts: the Tickets, the Evals started and the terminals on the core are what they were, and so are the
#      Ticket's Assignments, counted after a settle rather than at the move.
#   3. A record that carries a typed `workflow` request in place of `text` (a script path inside the agency, its arguments, the
#      recipe of its nodes) starts that workflow run directly, with no Ticket of its own and no prose prompt handed to a worker:
#      the three-node fixture runs to its end, each node a Ticket admitted by the run, and the Source's health names the run.
#      The script is edited, and the record replayed after another restart starts no second run.
#   Through the three steps, `agency scheduled outcomes <item>` shows each occurrence's outcome: the first as the Ticket it became
#   and how that ended, the workflow occurrence as the run it started and how that ended; `agency workflow status <run>` names the
#   occurrence of the run; and the answers are the same after the restarts. (A refused occurrence is the floor spec's.)
# It exits 0 only when every step held.
set -euo pipefail
. "$(dirname "$(readlink -f "$0")")/lib.sh"
drill_init scheduled "$@"

start_core
write_host
start_floor

# threads_of TYPE: the Threads of the event log's TYPE rows, as a JSON array.
threads_of() {
  agq view recent --limit 500 --json \
    | jq -c --arg type "$1" '[.rows[] | if type == "array" then {type: .[2], thread: .[4]} else . end | select(.type == $type) | .thread]'
}
# tally: what a new occurrence would add to, as one line of JSON.
tally() {
  jq -nc --argjson tickets "$(agq ticket ls --json | jq length)" --argjson evals "$(threads_of eval.started | jq length)" \
    --argjson terminals "$(hc ls --all | jq '.terminals | length')" '{tickets: $tickets, evals: $evals, terminals: $terminals}'
}

step "1. a record in the floor's own inbox is admitted by rule, and its worker runs"
inbox="$floor/inbox/scheduled"
case "$inbox" in "$root"/*) ;; *) fail "the inbox $inbox is not under the drill's root $root" ;; esac
inbox_made() { [ -d "$inbox" ]; }
until_true "the Source's inbox at $inbox" 20 inbox_made
work="$floor/cwd/nightly"
mkdir -p "$work"
# The heartbeat's name for an occurrence: <namespace, '/' as '+'>~<item>@<due, to the minute>.
occurrence='e2e+proof~nightly-proof@20261128T0200Z'
record=$(jq -n --arg cwd "$work" '{v: 1, kind: "schedule", namespace: "e2e/proof", item: "nightly-proof", name: "Nightly proof",
  cwd: $cwd, due: "2026-11-28T02:00:00.000Z", missed: 0, revision: "3f9d2b7c1a0e",
  text: "Do the nightly proof, and change nothing.\nFAKE:summary=the scheduled work ran", recipe: "gated", by: "scheduled-heartbeat", at: "2026-11-28T02:00:04.000Z"}')
# drop NAME: the record as a dot-file, which the Source skips, then renamed to NAME.json.
drop() { printf '%s\n' "$record" >"$inbox/.$1.tmp" && mv "$inbox/.$1.tmp" "$inbox/$1.json"; note "dropped $inbox/$1.json"; }
read_away() { ! compgen -G "$inbox/*.json" >/dev/null; }
drop "$occurrence"
until_true "the Source reading the record out of the inbox" 40 read_away
[ -f "$inbox/.done/$occurrence.json" ] || fail "the read record is not in .done/: $(ls -A "$inbox" "$inbox/.done" "$inbox/.bad" | tr '\n' ' ')"
thread="scheduled:$occurrence"
until_true "the Ticket of the occurrence" 40 ticket_on "$thread"
show
note "Ticket $ticket: title $(jq -c .ticket.title "$root/show.json"), Mandate $(jq -c '.ticket.mandate | {strength, basis: (.basis | {source, row, via})}' "$root/show.json")"
# The rule's accept titles an occurrence's Ticket namespace:item (`admitByRule`, sources/rule-admission.ts).
[ "$(jq -r .ticket.title "$root/show.json")" = 'e2e/proof:nightly-proof' ] || fail "Ticket $ticket is titled $(jq -c .ticket.title "$root/show.json"), not as the rule titles an occurrence"
jq -e '.ticket.mandate | .strength == "explicit" and .basis.source == "scheduled" and .basis.row == "occurrence" and .basis.via == "admission"' "$root/show.json" >/dev/null \
  || fail "Ticket $ticket was not admitted on the scheduled Source's occurrence row: $(jq -c .ticket.mandate "$root/show.json")"
threads_of decision.recorded | jq -e --arg t "$thread" 'index($t) != null' >/dev/null || fail "the event log has no Decision on $thread"
assignment_runs 1
jq -e --arg cwd "$work" '.binding.recipe == "gated" and .binding.cwd == $cwd' "$root/show.json" >/dev/null \
  || fail "the worker does not run as the record says: $(jq -c '.binding | {recipe, cwd}' "$root/show.json"), not gated in $work"
open_gate
ticket_ends completed
[ "$(jq -r '.ticket.assignments[0].report.summary' "$root/show.json")" = 'the scheduled work ran' ] || fail "the report is not the worker's"
first_ticket=$ticket
# outcome ITEM: the one occurrence of ITEM `agency scheduled outcomes` lists, as one line of JSON.
outcome() {
  agq scheduled outcomes "$1" --json | jq -ec '.occurrences | if length == 1 then .[0] else error("not one occurrence of \($ARGS.positional[0])") end' --args "$1"
}
shown=$(outcome nightly-proof) || fail "agency scheduled outcomes nightly-proof did not list one occurrence"
jq -e --arg occurrence "$occurrence" --arg ticket "$first_ticket" '.occurrence == $occurrence and .state == "ended" and .outcome == "completed"
  and .became.kind == "ticket" and .became.id == $ticket and .agency == "e2e/proof" and .due == "2026-11-28T02:00:00.000Z"' <<<"$shown" >/dev/null \
  || fail "the outcome of the occurrence is not Ticket $first_ticket completed: $shown"
note "ok: scheduled outcomes: $(jq -c '{state, outcome, became}' <<<"$shown")"
note "ok: the record became Ticket $first_ticket, admitted by rule; its worker ran under gated in $work and reported 'the scheduled work ran'"

step "2. restart the floor; the same record replayed starts nothing"
before=$(tally)
[ "$before" = '{"tickets":1,"evals":1,"terminals":0}' ] || fail "before the restart the floor should hold one ended Ticket and one Eval, not $before"
stop_floor
start_floor
copy="$occurrence-copy"
drop "$occurrence"
drop "$copy"
until_true "the Source reading both replays out of the inbox" 40 read_away
# The move to .done/ follows the receive. A replay taken for a new occurrence would still have to pass the Engine and the
# rule-admit effect before it is a Ticket and a worker: wait several times that long before counting.
sleep 20
after=$(tally)
note "counts: before the restart $before, after the replays $after"
[ "$after" = "$before" ] || fail "the replays started something: $before before, $after after; Eval threads $(threads_of eval.started)"
show "$first_ticket"
[ "$(jq '.ticket.assignments | length' "$root/show.json")" = 1 ] || fail "Ticket $first_ticket was run again"
[ -f "$inbox/.done/$occurrence.1.json" ] && [ -f "$inbox/.done/$copy.json" ] \
  || fail "the replays are not both in .done/: $(ls -A "$inbox" "$inbox/.done" | tr '\n' ' ')"
[ -z "$(ls -A "$inbox/.bad")" ] || fail "a replay was set aside as invalid: $(ls -A "$inbox/.bad" | tr '\n' ' ')"
note "ok: both replays were read into .done/ ($(ls "$inbox/.done" | tr '\n' ' ')); nothing started, and Ticket $first_ticket kept its one Assignment"

step "3. a record with a typed workflow request starts the run, which runs its three nodes to the end"
mkdir -p "$work/flows"
cp "$repo/tests/e2e/fixture-3.workflow.js" "$work/flows/fixture-3.workflow.js"
flow_occurrence='e2e+proof~nightly-flow@20261129T0200Z'
flow_record=$(jq -n --arg cwd "$work" '{v: 1, kind: "schedule", namespace: "e2e/proof", item: "nightly-flow", name: "Nightly flow",
  cwd: $cwd, due: "2026-11-29T02:00:00.000Z", missed: 0, revision: "5a1c7e9b3d20",
  workflow: {script: "flows/fixture-3.workflow.js", args: {tag: "sched"}, recipe: "fake"}, by: "scheduled-heartbeat", at: "2026-11-29T02:00:03.000Z"}')
drop_flow() { printf '%s\n' "$flow_record" >"$inbox/.$1.tmp" && mv "$inbox/.$1.tmp" "$inbox/$1.json"; note "dropped $inbox/$1.json"; }
tickets_before=$(agq ticket ls --json | jq length)
drop_flow "$flow_occurrence"
until_true "the Source reading the workflow record out of the inbox" 40 read_away
[ -f "$inbox/.done/$flow_occurrence.json" ] || fail "the workflow record is not in .done/: $(ls -A "$inbox" "$inbox/.done" "$inbox/.bad" | tr '\n' ' ')"
[ ! -e "$inbox/.bad/$flow_occurrence.json" ] || fail "the workflow record was set aside: $(cat "$inbox/.bad/$flow_occurrence.json.error")"
flow_run() { agq workflow ls --json >"$root/runs.json" && jq -e '(.runs // .) | length == 1' "$root/runs.json" >/dev/null; }
until_true "the run the record asked for" 40 flow_run
run=$(jq -r '(.runs // .)[0].run_id' "$root/runs.json")
run_settled() {
  agq workflow status "$run" --json >"$root/run.json" || return 1
  jq -e '(.runs // .) | (if type == "array" then .[0] else . end) | .state != null and .state != "running"' "$root/run.json" >/dev/null
}
until_true "the end of run $run" 90 run_settled
runjson=$(jq -c '(.runs // .) | if type == "array" then .[0] else . end' "$root/run.json")
[ "$(jq -r .state <<<"$runjson")" = completed ] || fail "run $run ended $(jq -c '{state, error}' <<<"$runjson")"
[ "$(jq -r .name <<<"$runjson")" = e2e-fixture-3 ] && [ "$(jq '.nodes | length' <<<"$runjson")" = 3 ] \
  || fail "run $run is not the three-node fixture: $(jq -c '{name, nodes: (.nodes | length)}' <<<"$runjson")"
for node_ticket in $(jq -r '.nodes[].ticket_id' <<<"$runjson"); do
  [ "$(agq ticket show "$node_ticket" --json | jq -r .ticket.ended.outcome)" = completed ] || fail "node Ticket $node_ticket did not complete"
done
grep -q 'alpha-sched' "$root/run.json" || agq workflow trace "$run" --json | grep -q 'alpha-sched' || fail "the arguments of the record did not reach the script"
# The occurrence is no request for a worker: the only new Tickets are the run's three nodes, and none is titled for the item.
[ "$(agq ticket ls --json | jq length)" = "$((tickets_before + 3))" ] || fail "the Tickets are $(agq ticket ls --json | jq length), not $tickets_before and the run's three nodes"
agq ticket ls --json | jq -e 'all(.[]; .title != "e2e/proof:nightly-flow")' >/dev/null || fail "the workflow occurrence became a Ticket of its own"
# The Source's health names the record and the run it started, which is how a person reads the outcome against the item.
scheduled_health=$(agq status --json | jq -c '.sources[] | select(.id == "scheduled")')
jq -e --arg last "last: $flow_occurrence.json as $run" '.state == "ready" and (.detail | contains($last))' <<<"$scheduled_health" >/dev/null \
  || fail "the scheduled Source's health does not name run $run: $scheduled_health"
note "ok: run $run completed, three node Tickets, none for the occurrence itself; the Source's health: $(jq -r .detail <<<"$scheduled_health")"
flow_shown=$(outcome nightly-flow) || fail "agency scheduled outcomes nightly-flow did not list one occurrence"
jq -e --arg occurrence "$flow_occurrence" --arg run "$run" '.occurrence == $occurrence and .state == "ended" and .outcome == "completed"
  and .became.kind == "run" and .became.id == $run and .became.name == "e2e-fixture-3"' <<<"$flow_shown" >/dev/null \
  || fail "the outcome of the workflow occurrence is not run $run completed: $flow_shown"
# The run names its occurrence in turn, so the two meet from either side.
agq workflow status "$run" --json | jq -e --arg occurrence "$flow_occurrence" '(.runs // .) | (if type == "array" then .[0] else . end)
  | .occurrence.occurrence == $occurrence and .occurrence.item == "nightly-flow" and .occurrence.kind == "schedule"' >/dev/null \
  || fail "workflow status $run does not name its occurrence $flow_occurrence"
note "ok: scheduled outcomes: $(jq -c '{state, outcome, became}' <<<"$flow_shown"); workflow status names the occurrence"
# The script is edited before the replay. A run's own identity follows its script, so only the Source's note of the run the
# occurrence started makes the replay start nothing.
printf '%s\n' '// edited after the run' >>"$work/flows/fixture-3.workflow.js"
stop_floor
start_floor
drop_flow "$flow_occurrence-copy"
until_true "the Source reading the replayed workflow record" 40 read_away
# The Source starts a run before it moves the record to .done/, so a second run would be listed by now.
[ "$(agq workflow ls --json | jq '(.runs // .) | length')" = 1 ] || fail "the replayed workflow record started another run"
note "ok: after a restart, with the script edited, the same record replayed started no second run"
# The outcomes are what they were: read again from the records, they do not depend on the process that wrote them.
[ "$(outcome nightly-proof)" = "$shown" ] && [ "$(outcome nightly-flow)" = "$flow_shown" ] || fail "an outcome changed across the restarts"
note "ok: after the restarts, scheduled outcomes answers as before"

note ""
note "evidence: floor $floor_id on core $core_id; Ticket $first_ticket from $inbox/.done/$occurrence.json; run $run from $inbox/.done/$flow_occurrence.json"
drill_done
