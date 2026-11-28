#!/usr/bin/env bash
# tests/e2e/lifecycle.sh: the Ticket verbs a person uses once a rule admitted a request, and a workflow abort, end to end on a private hc
# core and floor, driven only through the `agency` CLI (CHECKIN-2 defect 14; modelled on tests/e2e/proof.sh, on the drills'
# harness tests/e2e/drills/lib.sh, which it sources as a whole file).
#
#   tests/e2e/lifecycle.sh [--transcript FILE] [--keep]
#
#   --transcript FILE  also write every command with the answer that proves its step to FILE, and the floor's log beside it
#                      as <FILE without .txt>-floor.log. E2E_TRANSCRIPT=FILE does the same.
#   --keep             leave the test root (/var/tmp/ff-drill-*) in place.
#
# Outside ~/.local/bin/runtime-test it records the live user units and the real /run/user/<uid>/{herdr-core,agency-floor},
# runs itself inside the wrapper, then checks both are unchanged and no process of the test tree is left on the host. The
# steps, each through `agency` verbs (hc is read only to see the core's own record):
#   1. a private 0.1.22 core, a host whose recipes are `fake`, `fake-alt` (the same fake worker under another name) and
#      `fake-held` (the fake worker told FAKE:hold ahead of its brief), and bin/agency-service as factory-floor.service runs it;
#   2. ticket retry: a FAKE:fail worker reports failed; the Ticket stays open and waits for a person; retrying a running
#      Ticket is refused (exit 10); `ticket retry` runs Assignment 2, which fails the same way; `ticket retry --recipe
#      fake-held` runs Assignment 3 under fake-held, which holds working until released, then completes the Ticket;
#   3. ticket handoff: a held worker under `fake` is handed to `fake-alt`; an unknown recipe is refused (exit 6); Assignment 1
#      ends and its terminal goes, Assignment 2 runs under fake-alt (its floor.recipe label says so), the handoff event names
#      both Assignments, and `agency ps` lists only the new worker while `agency ps --all` lists both, the first ended;
#   4. ticket block and resolve: a FAKE:silent worker's Ticket is blocked on something; its open question shows in `ticket
#      show` and in needs-me, and the worker is told; resolving it with an answer clears the question and tells the worker the
#      answer; a second resolve is refused (exit 10); the Ticket is then closed by its person, and a block of the closed
#      Ticket is refused (exit 10);
#   5. workflow abort: a run whose first wave never reports (tests/e2e/fixture-abort.workflow.js) is aborted while both node
#      workers run; the run ends failed with `aborted: <reason>`, both node Tickets end and their terminals go, the second
#      wave never gets a Ticket, a second abort answers the ended run unchanged, and an unknown run exits 3;
#   6. ps --all: no worker is left running, and `agency ps --all` lists every worker of every Ticket above, each ended;
#   7. SIGTERM ends the floor with 0; no terminal is left; the core stops; no process of the test tree is left.
# It exits 0 only when every step held.
set -euo pipefail
# shellcheck source=drills/lib.sh
. "$(dirname "$(readlink -f "$0")")/drills/lib.sh"
drill_init lifecycle "$@"

fixture="$repo/tests/e2e/fixture-abort.workflow.js"
recipe_of() { jq -n --arg node "$node" --arg worker "$fake_worker" --arg agency "$repo/bin/agency" --arg lead "${1:-}" '{
  harness: "fake", argv: ([$node, $worker] + (if $lead == "" then [] else [$lead] end) + ["{brief}"]), reportsStatus: true,
  env: {AGENCY_BIN: $agency, AGENCY_NODE: $node, FAKE_WORKER_STEP_MS: "400"}, use_when: "the lifecycle proof",
  caveat: "does no work: it reports with its summary marker"}'; }
drill_floor_json=$(jq -n --argjson alt "$(recipe_of)" --argjson held "$(recipe_of 'FAKE:hold the retry under fake-held, until released')" \
  '{recipes: {"fake-alt": $alt, "fake-held": $held}}')

# release WORKER: type one line into a FAKE:hold worker while hc shows it working; from there it reports ready on its own.
release() {
  local sent
  sent=$(ag send "$1" 'the lifecycle proof has seen you working: report' --if working --json) || fail "agency send --if working to $1 failed"
  jq -e --arg w "$1" '.worker == $w and .status == "working"' <<<"$sent" >/dev/null || fail "agency send did not type into $1 while it showed working: $sent"
}
# waits: the Ticket waits for its person (needs-me) and its worker reported STATE last.
reported() { show && jq -e --arg s "$1" '.ticket.ended == null and (.ticket.assignments[-1].report.state // "") == $s' "$root/show.json" >/dev/null; }
needs_me_has() { agq view needs-me --json >"$root/needs.json" && jq -e --arg t "$1" '[.rows[] | tostring | select(contains($t))] | length >= 1' "$root/needs.json" >/dev/null; }
screen_has() { agq read "$1" --lines 60 --json >"$root/screen.json" && jq -r '.text // ""' "$root/screen.json" | grep -qF -- "$2"; }
binding_of() { jq -c --argjson k "$1" '.bindings[$k] | {name, recipe, state, ended: (.ended // null)}' "$root/show.json"; }

start_core
write_host
start_floor

# ---------------------------------------------------------------- 2. retry
step "ticket retry: a failed report waits for a person; retry, then retry under another recipe"
request 'FAKE:fail report failed, so a person retries this Ticket' fake 'lifecycle retry'
retry_ticket=$ticket
assignment_runs 1
first_worker=$worker
until_true "the failed report of $ticket" 30 reported failed
note "\$ agency ticket show $ticket --json   -> stage $(jq -c '.ticket | {ended, report: .assignments[-1].report.state, attention: (.attention.question // null)}' "$root/show.json")"
until_true "Ticket $ticket in needs-me" 20 needs_me_has "$ticket"
note "ok: Assignment 1 reported failed; the Ticket is open and in needs-me ($(jq -c --arg t "$ticket" '[.rows[] | tostring | select(contains($t))][0]' "$root/needs.json" | cut -c1-200))"
code=$(exit_of ticket retry "$ticket" --recipe no-such-recipe --json)
[ "$code" = 6 ] || fail "ticket retry --recipe no-such-recipe exited $code, not 6"
retried=$(ag ticket retry "$ticket" --json) || fail "ticket retry $ticket failed"
[ "$(jq -r .ticket <<<"$retried")" = "$ticket" ] && [ "$(jq -r '.assignment // empty' <<<"$retried")" != "" ] || fail "ticket retry answered $retried"
assignment_runs 2
[ "$worker" != "$first_worker" ] || fail "the retry reused the worker name $worker"
first_stopped() { show && jq -e '.bindings[0].state == "ended"' "$root/show.json" >/dev/null; }
until_true "Assignment 1's worker $first_worker stopped" 30 first_stopped
show
[ "$(jq -r '.binding.recipe' "$root/show.json")" = fake ] || fail "a plain retry changed the recipe: $(jq -c .binding "$root/show.json")"
until_true "Assignment 2's failed report" 30 reported failed
note "ok: ticket retry ran Assignment 2 ($worker) under the same recipe, and it failed as its brief says"
retried=$(ag ticket retry "$ticket" --recipe fake-held --json) || fail "ticket retry --recipe fake-held failed"
[ "$(jq -r .recipe <<<"$retried")" = fake-held ] || fail "ticket retry --recipe answered $retried"
code=$(exit_of ticket retry "$ticket" --json)
[ "$code" = 10 ] || fail "ticket retry of a Ticket whose worker runs exited $code, not 10"
note "ok: a retry while Assignment 3 runs is refused (exit 10, conflict)"
assignment_runs 3
[ "$(jq -r '.binding.recipe' "$root/show.json")" = fake-held ] || fail "Assignment 3 does not run under fake-held: $(jq -c .binding "$root/show.json")"
[ "$(hc get "$address" | jq -r '.labels["floor.recipe"]')" = fake-held ] || fail "Assignment 3's terminal is not labelled floor.recipe=fake-held"
until_true "agency ps showing $worker working" 20 working
release "$worker"
ticket_ends completed
[ "$(jq '.ticket.assignments | length' "$root/show.json")" = 3 ] || fail "Ticket $ticket has $(jq '.ticket.assignments | length' "$root/show.json") Assignments, not 3"
note "ok: verdicts $(jq -c '[.bindings[] | {name, recipe, verdict: .ended.verdict}]' "$root/show.json")"
note "ok: ticket retry --recipe fake-held ran Assignment 3 under fake-held (label floor.recipe=fake-held), and it completed the Ticket"

# ---------------------------------------------------------------- 3. handoff
step "ticket handoff: a running worker's Ticket goes to another recipe"
request 'FAKE:hold until the lifecycle proof hands this Ticket off' fake 'lifecycle handoff'
handoff_ticket=$ticket
assignment_runs 1
from_worker=$worker from_address=$address from_assignment=$assignment
until_true "agency ps showing $worker working" 20 working
code=$(exit_of ticket handoff "$ticket" --to no-such-recipe --json)
[ "$code" = 6 ] || fail "ticket handoff --to no-such-recipe exited $code, not 6"
show
[ "$(jq '.ticket.assignments | length' "$root/show.json")" = 1 ] && [ "$(jq -r .binding.state "$root/show.json")" = running ] \
  || fail "the refused handoff changed the Ticket: $(jq -c '{n: (.ticket.assignments | length), binding: .binding.state}' "$root/show.json")"
note "ok: a handoff to an unknown recipe is refused (exit 6) and changes nothing"
handed=$(ag ticket handoff "$ticket" --to fake-alt --json) || fail "ticket handoff failed"
jq -e '.recipe == "fake-alt" and .closure == "handed_off_to:fake-alt"' <<<"$handed" >/dev/null || fail "ticket handoff answered $handed"
assignment_runs 2
[ "$(jq -r .binding.recipe "$root/show.json")" = fake-alt ] || fail "Assignment 2 does not run under fake-alt"
[ "$(hc get "$address" | jq -r '.labels["floor.recipe"]')" = fake-alt ] || fail "Assignment 2's terminal is not labelled floor.recipe=fake-alt"
# The handed-off worker is stopped at once; its ended terminal stays in hc until the Ticket ends (the executor removes the
# ended workers of a Ticket only once the Ticket has ended), and ticket_ends below waits for that removal.
first_ended() { show && jq -e '.bindings[0].state == "ended" and .bindings[0].ended.verdict == "stopped"' "$root/show.json" >/dev/null; }
until_true "Assignment 1's worker $from_worker stopped" 30 first_ended
note "ok: Assignment 1 $(binding_of 0), Assignment 2 $(binding_of 1)"
from_state=$(hc get "$from_address" | jq -r '.state')
[ "$from_state" != live ] || fail "Assignment 1's terminal $from_address is still live after the handoff"
note "\$ hc get $from_address   -> state $from_state (stopped; removed when the Ticket ends)"
jq -e --arg from "$from_assignment" --arg to "$assignment" \
  'any(.events[]; .type == "ticket.handoff" and .data.to == "fake-alt" and .data.from == $from and .data.assignment == $to and .data.by == "person")' \
  "$root/show.json" >/dev/null || fail "no ticket.handoff event names Assignment $from_assignment -> $assignment: $(jq -c '[.events[].type]' "$root/show.json")"
note "ok: the ticket.handoff event: $(jq -c '[.events[] | select(.type == "ticket.handoff") | .data][0]' "$root/show.json")"
until_true "agency ps showing $worker working" 20 working
ag ps >/dev/null
agq ps --all --json >"$root/ps-all.json"
jq -e --arg w "$worker" --arg f "$from_worker" '(map(select(.worker == $w or .worker == $f)) | length) == 1 and any(.[]; .worker == $w)' "$root/ps.json" >/dev/null \
  || fail "agency ps lists the handed-off worker $from_worker, or not $worker: $(jq -c '[.[].worker]' "$root/ps.json")"
jq -e --arg w "$worker" --arg f "$from_worker" 'any(.[]; .worker == $w and .state != "ended") and any(.[]; .worker == $f and .state == "ended" and .recipe == "fake")' \
  "$root/ps-all.json" >/dev/null || fail "agency ps --all does not list $from_worker ended and $worker live: $(jq -c '[.[] | {worker, state}]' "$root/ps-all.json")"
note "\$ agency ps --all --json   -> $(jq -c --arg t "${ticket}" '[.[] | select(.ticket == $t) | {worker, recipe, state}]' "$root/ps-all.json")"
note "ok: agency ps lists only $worker; agency ps --all also lists $from_worker, ended, under recipe fake"
release "$worker"
ticket_ends completed
note "ok: the Ticket completed under fake-alt on Assignment 2"

# ---------------------------------------------------------------- 4. block and resolve
step "ticket block and resolve: an open question for a person, told to the worker, then answered"
request 'FAKE:silent hold this terminal while the lifecycle proof blocks and resolves the Ticket' fake 'lifecycle block'
block_ticket=$ticket
assignment_runs 1
silent_idle() { agq ps --json >"$root/ps.json" && jq -e --arg w "$worker" 'any(.[]; .worker == $w and .hc.status == "idle")' "$root/ps.json" >/dev/null; }
until_true "the silent worker $worker idle" 20 silent_idle
blocked=$(ag ticket block "$ticket" --on 'the schema review' --why 'a person must approve the migration first' --json) || fail "ticket block failed"
question='Blocked on the schema review: a person must approve the migration first'
[ "$(jq -r .attention.question <<<"$blocked")" = "$question" ] || fail "ticket block answered $blocked"
show
[ "$(jq -r '.ticket.attention.question // empty' "$root/show.json")" = "$question" ] || fail "ticket show has no open question after the block"
jq -e 'any(.events[]; .type == "ticket.blocked" and .data.on == "the schema review" and .data.by == "person")' "$root/show.json" >/dev/null \
  || fail "no ticket.blocked event: $(jq -c '[.events[].type]' "$root/show.json")"
until_true "Ticket $ticket in needs-me" 20 needs_me_has "$ticket"
note "ok: the open question '$question' is on the Ticket and in needs-me ($(jq -c --arg t "$ticket" '[.rows[] | tostring | select(contains($t))][0]' "$root/needs.json" | cut -c1-200))"
until_true "the block told to $worker" 30 screen_has "$worker" 'Hold this work until a person resolves it.'
note "ok: the worker was told: $(jq -r '.text' "$root/screen.json" | grep -F 'Blocked on' | tail -1 | cut -c1-160)"
code=$(exit_of ticket block "$ticket" --on 'x' --json)
[ "$code" = 2 ] || fail "ticket block without --why exited $code, not 2"
resolved=$(ag ticket resolve "$ticket" approved: go ahead with the migration --json) || fail "ticket resolve failed"
[ "$(jq -r .resolved <<<"$resolved")" = "$question" ] && [ "$(jq -r '.trigger // empty' <<<"$resolved")" != "" ] || fail "ticket resolve answered $resolved"
show
[ "$(jq -r '.ticket.attention // null' "$root/show.json")" = null ] || fail "the Ticket still has an open question after resolve"
jq -e --arg q "$question" 'any(.events[]; .type == "ticket.resolved" and .data.question == $q and .data.text == "approved: go ahead with the migration")' "$root/show.json" >/dev/null \
  || fail "no ticket.resolved event with the answer: $(jq -c '[.events[] | select(.type == "ticket.resolved")]' "$root/show.json")"
until_true "the answer told to $worker" 30 screen_has "$worker" 'approved: go ahead with the migration'
note "ok: resolved; the question is cleared, the ticket.resolved event carries the answer, and the worker was told it"
code=$(exit_of ticket resolve "$ticket" --json)
[ "$code" = 10 ] || fail "a second ticket resolve exited $code, not 10"
note "ok: a second resolve is refused (exit 10: no open question)"
ag ticket close "$ticket" --reason canceled --json >/dev/null || fail "ticket close $ticket failed"
ticket_ends stopped
code=$(exit_of ticket block "$ticket" --on 'anything' --why 'it has ended' --json)
[ "$code" = 10 ] || fail "ticket block of an ended Ticket exited $code, not 10"
note "ok: the Ticket closed by its person; a block of the ended Ticket is refused (exit 10)"

# ---------------------------------------------------------------- 5. workflow abort
step "workflow abort: a run whose first wave never reports, aborted while its node workers run"
started=$(ag workflow start "$fixture" --recipe fake --cwd "$floor/cwd" --args '{"tag":"lifecycle"}' --json)
run=$(jq -r .run_id <<<"$started")
[ -n "$run" ] && [ "$run" != null ] || fail "workflow start gave no run id"
node_tickets() {
  agq workflow status "$run" --json >"$root/run.json" || return 1
  jq -e '(.runs // .) | (if type == "array" then .[0] else . end) | [.nodes[] | select(.ticket_id != null)] | length == 2' "$root/run.json" >/dev/null
}
until_true "two node Tickets of run $run" 60 node_tickets
runjson() { jq -c '(.runs // .) | if type == "array" then .[0] else . end' "$root/run.json"; }
nodes=$(runjson | jq -c '[.nodes[] | select(.ticket_id != null) | {label, state, ticket_id}]')
node_running() { show "$1" && jq -e '.binding.state == "running"' "$root/show.json" >/dev/null; }
node_addresses=()
for node_ticket in $(jq -r '.[].ticket_id' <<<"$nodes"); do
  until_true "node Ticket $node_ticket running" 30 node_running "$node_ticket"
  node_addresses+=("$(jq -r .binding.address "$root/show.json")")
done
listed=$(hc ls --all --label "floor.run=$run" | jq '.terminals | length')
[ "$listed" = 2 ] || fail "the private core lists $listed terminals under floor.run=$run, not 2"
note "ok: run $run runs nodes $nodes, each on a live terminal (${node_addresses[*]}) labelled floor.run=$run"
aborted=$(ag workflow abort "$run" --reason 'the lifecycle proof' --json) || fail "workflow abort failed"
jq -e '(.run // .) | .state == "failed" and .error == "aborted: the lifecycle proof"' <<<"$aborted" >/dev/null || fail "workflow abort answered $aborted"
for node_ticket in $(jq -r '.[].ticket_id' <<<"$nodes"); do
  ticket=$node_ticket
  until_true "the end of node Ticket $ticket" 30 ended
  note "\$ agency ticket show $ticket --json   -> ended $(jq -c .ticket.ended "$root/show.json"), verdict $(jq -c '.bindings[-1].ended // null' "$root/show.json")"
done
run_terminals_gone() { hc ls --all --label "floor.run=$run" >"$root/terminals.json" && jq -e '.terminals | length == 0' "$root/terminals.json" >/dev/null; }
until_true "the removal of the node terminals of run $run" 30 run_terminals_gone
note "ok: both node Tickets ended and their terminals are gone from the private core"
sleep 4
agq workflow status "$run" --json >"$root/run.json"
note "\$ agency workflow status $run --json   -> $(runjson | jq -c '{state, error, nodes: [.nodes[] | {label, state, ticket_id}]}')"
runjson | jq -e '.state == "failed" and .error == "aborted: the lifecycle proof"' >/dev/null || fail "run $run is not failed with the abort's error"
runjson | jq -e '[.nodes[] | select(.label == "b1" and .ticket_id != null)] | length == 0' >/dev/null || fail "wave b's node b1 got a Ticket after the abort"
runjson | jq -e '[.nodes[] | select(.label == "a1" or .label == "a2") | .state] == ["stopped", "stopped"]' >/dev/null \
  || fail "the aborted nodes a1 and a2 do not show stopped: $(runjson | jq -c '[.nodes[] | {label, state}]')"
agq ticket ls --json >"$root/tickets.json"
jq -e '[.[] | select((.title // "") | test("b1"))] | length == 0' "$root/tickets.json" >/dev/null || fail "a Ticket for b1 exists: $(jq -c '[.[] | .title]' "$root/tickets.json")"
[ "$(hc ls --all --label "floor.run=$run" | jq '.terminals | length')" = 0 ] || fail "a terminal of run $run came back after the abort"
note "ok: 4 s after the abort the run is still failed (aborted), a1 and a2 show stopped, b1 never got a Ticket, and no terminal of the run came back"
again=$(ag workflow abort "$run" --json) || fail "a second workflow abort failed"
jq -e '(.run // .) | .state == "failed" and .error == "aborted: the lifecycle proof"' <<<"$again" >/dev/null || fail "a second abort changed the run: $again"
code=$(exit_of workflow abort wf-no-such-run --json)
[ "$code" = 3 ] || fail "workflow abort of an unknown run exited $code, not 3"
note "ok: a second abort answers the ended run unchanged; an unknown run exits 3"

# ---------------------------------------------------------------- 6. ps --all
step "ps --all: every worker above, ended; ps lists none"
agq ps --json >"$root/ps.json"
[ "$(jq 'length' "$root/ps.json")" = 0 ] || fail "agency ps still lists workers: $(jq -c '[.[] | {worker, state}]' "$root/ps.json")"
ag ps --all >/dev/null
agq ps --all --json >"$root/ps-all.json"
want=$(for t in "$retry_ticket" "$handoff_ticket" "$block_ticket" $(jq -r '.[].ticket_id' <<<"$nodes"); do show "$t"; jq -r '.bindings[].name' "$root/show.json"; done | sort | paste -sd' ')
got=$(jq -r '.[] | select(.role == "worker") | .worker' "$root/ps-all.json" | sort | paste -sd' ')
[ "$got" = "$want" ] || fail "agency ps --all lists [$got], not the workers of the Tickets above [$want]"
jq -e 'all(.[]; .state == "ended")' "$root/ps-all.json" >/dev/null || fail "agency ps --all has a worker that is not ended: $(jq -c '[.[] | {worker, state}]' "$root/ps-all.json")"
note "ok: agency ps lists none; agency ps --all lists all $(jq length "$root/ps-all.json") workers, each ended: $(jq -c '[.[] | {worker, recipe, ticket: .ticket[0:12]}]' "$root/ps-all.json")"

drill_done
