#!/usr/bin/env bash
# tests/e2e/drills/workflow-hold.sh: the workflow hold drill. A run is held between nodes, the floor is restarted, and the run is
# still held; resumed, it finishes with every node run once.
#
#   tests/e2e/drills/workflow-hold.sh [--transcript FILE] [--keep]
#
#   The workflow (tests/e2e/fixture-hold.workflow.js) runs three nodes in sequence: n1, n2, n3. Node n1 is on the `gated` recipe,
#   so it works until the drill opens its Ticket's gate.
#   1. Node n1 works. `agency workflow hold` holds the run: the status says held, by whom and since which node, and the run's
#      state is still running.
#   2. The gate opens: n1 finishes and its result is journaled, and n2 does not start (the run holds one Ticket, one node done).
#   3. The floor is stopped and started again: the run is still held, with one node done and none running, and the restart
#      raised nothing again (still one Ticket, one terminal's worth of Assignment, no process of the run).
#   4. `agency workflow resume`: the run goes on from the journal and completes with n2 and n3 asked after n1's answer.
#   5. Each node ran once: three Tickets with one Assignment each, one `result` journal line per node, and one `started` line for
#      n1, which finished before the restart, and for n3, first asked after the resume.
# It exits 0 only when every step held.
set -euo pipefail
. "$(dirname "$(readlink -f "$0")")/lib.sh"
drill_init workflow-hold "$@"

start_core
write_host
start_floor

run_json() { agq workflow status "$run" --json | jq -c '(.runs // .) | if type == "array" then .[0] else . end'; }
run_json_ok() { run_json >/dev/null; }
node_field() { run_json | jq -r --arg label "$1" --arg field "$2" '.nodes[] | select(.label == $label) | .[$field] // empty'; }
states() { run_json | jq -c '[.nodes[] | {label, state}]'; }
# held_with N_DONE: the run is held, still running, with N_DONE nodes done and no node whose Ticket works.
held_with() {
  run_json >"$root/run.json" || return 1
  jq -e --argjson done "$1" '.state == "running" and .hold != null and ([.nodes[] | select(.state == "done")] | length) == $done
    and ([.nodes[] | select(.state == "ticket" or .state == "offered")] | length) == 0' "$root/run.json" >/dev/null
}
live_terminals() { hc ls --all --label "floor.run=$run" | jq '.terminals | length'; }

step "1. start the workflow; node n1 works; hold the run while it does"
started=$(ag workflow start "$repo/tests/e2e/fixture-hold.workflow.js" --recipe fake --cwd "$floor/cwd" --json)
run=$(jq -r .run_id <<<"$started")
[ -n "$run" ] && [ "$run" != null ] || fail "workflow start gave no run id"
n1_has_ticket() { [ -n "$(node_field n1 ticket_id)" ]; }
until_true "node n1's Ticket" 60 n1_has_ticket
ticket=$(node_field n1 ticket_id)
assignment_runs 1
held=$(ag workflow hold "$run" --reason "the drill holds it after the first node" --json)
jq -e '.run.state == "running" and .run.hold.by == "the person" and (.run.hold.reason | test("drill")) and (.run.hold.at | length > 0)' <<<"$held" >/dev/null \
  || fail "workflow hold answered $held"
run_json >"$root/run.json"
jq -e '.hold.by == "the person" and .state == "running"' "$root/run.json" >/dev/null || fail "the run's status does not say held: $(cat "$root/run.json")"
note "ok: run $run is held: $(jq -c '.hold' "$root/run.json"); its state is still $(jq -r .state "$root/run.json"), and node n1 (Ticket $ticket) works"

step "2. n1 finishes and is journaled; n2 does not start"
open_gate
ticket_ends completed
n1_done() { [ "$(node_field n1 state)" = done ]; }
until_true "node n1 done" 40 n1_done
# watchSeconds is 2: five seconds is two watch rounds, long enough for a node that was going to start to have started.
sleep 5
held_with 1 || fail "the held run is not one node done and none running: $(cat "$root/run.json")"
[ "$(agq ticket ls --json | jq length)" = 1 ] || fail "a node started under the hold: $(agq ticket ls --json | jq -c '[.[] | .id]')"
[ "$(live_terminals)" = 0 ] || fail "a terminal of the run still lives after n1 finished"
note "ok: n1 done, no node running, one Ticket in all; nodes $(states)"

step "3. restart the floor: the run is still held, one node done and none running"
stop_floor
start_floor
until_true "the restarted floor to give the run's status" 30 run_json_ok
until_true "the run held after the restart, with one node done" 30 held_with 1
sleep 5
held_with 1 || fail "after the restart the run is not held with one node done: $(cat "$root/run.json")"
jq -e '.hold.by == "the person"' "$root/run.json" >/dev/null || fail "the hold lost its holder: $(jq -c .hold "$root/run.json")"
[ "$(agq ticket ls --json | jq length)" = 1 ] || fail "the restart raised a node: $(agq ticket ls --json | jq -c '[.[] | .id]')"
[ "$(live_terminals)" = 0 ] || fail "a terminal of the run lives after the restart"
[ "$(agq ps --json | jq length)" = 0 ] || fail "a worker runs after the restart: $(agq ps --json | jq -c '[.[] | .worker]')"
note "ok: after the restart run $run is held ($(jq -c .hold "$root/run.json")), nodes $(states), still one Ticket and no worker"

step "4. resume: the run goes on from the journal and completes"
resumed=$(ag workflow resume "$run" --json)
jq -e '.run.hold == null and .run.state == "running"' <<<"$resumed" >/dev/null || fail "workflow resume answered $resumed"
run_settled() { run_json >"$root/run.json" && jq -e '.state != null and .state != "running"' "$root/run.json" >/dev/null; }
until_true "the end of run $run" 120 run_settled
[ "$(jq -r .state "$root/run.json")" = completed ] || fail "run $run ended $(jq -c '{state, error, nodes: [.nodes[] | {label, state}]}' "$root/run.json")"
jq -e '.hold == null' "$root/run.json" >/dev/null || fail "a completed run still says held"
note "ok: run $run completed after the resume; nodes $(states)"

step "5. each node ran exactly once"
[ "$(agq ticket ls --json | jq length)" = 3 ] || fail "the run has $(agq ticket ls --json | jq length) Tickets, not 3"
for id in $(agq ticket ls --json | jq -r '.[].id'); do
  [ "$(agq ticket show "$id" --json | jq '.ticket.assignments | length')" = 1 ] || fail "Ticket $id ran more than one Assignment"
done
trace=$(agq workflow trace "$run" --json)
printf '%s\n' "$trace" >"$root/trace.json"
# n1 finished before the restart, so the resumed run answered it from the journal and wrote no second line for it. n2 was asked,
# and waited at the hold, when the floor stopped (the interpreter journals a call's `started` line before it hands the call on), so the
# resumed run asked it again: its second `started` line is the journal's own form, and what must be single is its Ticket and its
# result. n3 was first asked after the resume.
for label in n1 n3; do
  [ "$(jq --arg label "$label" '[.lines[] | select(.type == "started" and .label == $label)] | length' <<<"$trace")" = 1 ] \
    || fail "$label has not exactly one started line in the journal"
done
[ "$(jq '[.lines[] | select(.type == "result")] | length' <<<"$trace")" = 3 ] || fail "the journal has not exactly three results"
jq -e '.lines | map(select(.type == "result") | .result) == ["first", "second", "third"]' <<<"$trace" >/dev/null || fail "the results are $(jq -c '[.lines[] | select(.type == "result") | .result]' <<<"$trace")"
note "ok: three Tickets with one Assignment each; the journal has one result per node and one started line for n1 and n3: first, second, third"
run_terminals_gone() { [ "$(live_terminals)" = 0 ]; }
until_true "the removal of the node terminals of run $run" 30 run_terminals_gone

note ""
note "evidence: floor $floor_id on core $core_id; run $run"
drill_done
