#!/usr/bin/env bash
# tests/e2e/drills/proof-restart.sh: proof of line 6 of D (the morning checklist). The floor is stopped (SIGTERM, a clean
# stop) while a fake worker is mid-work and started again on the same state dir.
#
#   tests/e2e/drills/proof-restart.sh [--transcript FILE] [--keep]
#
#   The same worker is adopted (same name, same terminal address, same pid on the core), its Ticket is neither lost nor
#   doubled, and its report, made through the new floor, ends the Ticket. A stop receipt is not proof of quiescence, so
#   "not doubled" is counted from the core and the floor after the restart and after a settle longer than the executor's
#   watch interval: terminals on the core, Assignments of the Ticket, Tickets on the floor, bindings, `agency ps` rows.
# (tests/e2e/drills/restart.sh proves the SIGKILL case and the holder-lost relaunch; this is the clean-stop case with counts.)
# It exits 0 only when every step held.
set -euo pipefail
. "$(dirname "$(readlink -f "$0")")/lib.sh"
drill_init proof-restart "$@"

start_core
write_host
start_floor

# terminals: how many terminals the core holds, running or not (every state, as `hc ls --all` lists them).
terminals() { hc ls --all | jq '.terminals | length'; }
tickets() { agq ticket ls --json | jq 'length'; }
count_state() {
  show
  note "counts: terminals $(terminals), tickets $(tickets), assignments $(jq '.ticket.assignments | length' "$root/show.json"), bindings $(jq '.bindings | length' "$root/show.json"), ps rows $(agq ps --json | jq 'length')"
}

step "1. a worker is mid-work on its Ticket"
request 'FAKE:summary=reported after the clean restart' gated 'restart proof'
assignment_runs 1
until_true "agency ps showing $worker working" 20 working
before=$(hc get "$address" | jq -c '{address, name, state, pid}')
terminals_before=$(terminals)
tickets_before=$(tickets)
note "before the stop: $before; terminals $terminals_before, tickets $tickets_before"
[ "$terminals_before" = 1 ] || fail "expected exactly one terminal before the stop, the core holds $terminals_before"

step "2. stop the floor (SIGTERM), let the worker run on with no floor"
stop_floor
code=0
agq status --json >/dev/null 2>&1 || code=$?
[ "$code" != 0 ] || fail "agency status answered with the floor stopped"
during=$(hc get "$address" | jq -c '{address, name, state, pid}')
note "\$ hc get $address   -> with no floor $during"
[ "$during" = "$before" ] || fail "the worker did not survive the stop of the floor: $before then $during"

step "3. start the floor again on the same state dir"
booted=$(grep -c 'orchestrator boot adopted=' "$floor_log" || true)
start_floor
boot_line=$(grep 'orchestrator boot adopted=' "$floor_log" | tail -1 | sed 's/^.*orchestrator //')
note "floor log: $boot_line"
[ "$(grep -c 'orchestrator boot adopted=' "$floor_log" || true)" -gt "$booted" ] || fail "no second boot line"
[[ "$boot_line" == "boot adopted=1 relaunched=0 cut=0 "* ]] || fail "the second boot did not adopt exactly one worker: $boot_line"
until_true "agency ps showing $worker working on the restarted floor" 20 working
note "ok: the restarted floor adopted $worker at $address"

step "4. nothing doubled: counted after a settle longer than the watch interval, not from the stop receipt"
# watchSeconds is 2 in the base host; five seconds is two watch rounds and a resume delay of 0 on top.
sleep 5
count_state
[ "$(terminals)" = "$terminals_before" ] || fail "the core holds $(terminals) terminals after the restart, not $terminals_before: $(hc ls --all | jq -c '[.terminals[] | {address, name, state}]')"
[ "$(tickets)" = "$tickets_before" ] || fail "the floor holds $(tickets) Tickets after the restart, not $tickets_before"
[ "$(jq '.ticket.assignments | length' "$root/show.json")" = 1 ] || fail "the Ticket has $(jq '.ticket.assignments | length' "$root/show.json") Assignments, not 1"
[ "$(jq '.bindings | length' "$root/show.json")" = 1 ] || fail "the Ticket has $(jq '.bindings | length' "$root/show.json") bindings, not 1"
[ "$(jq -r .binding.name "$root/show.json")" = "$worker" ] && [ "$(jq -r .binding.address "$root/show.json")" = "$address" ] \
  || fail "the binding is $(jq -c '.binding | {name, address}' "$root/show.json"), not $worker at $address"
[ "$(agq ps --json | jq --arg w "$worker" '[.[] | select(.worker == $w)] | length')" = 1 ] || fail "agency ps does not list $worker exactly once"
[ "$(hc get "$address" | jq -c '{address, name, state, pid}')" = "$before" ] || fail "the worker's terminal changed: $(hc get "$address" | jq -c '{address, name, state, pid}')"
note "ok: one terminal, one Ticket count unchanged, one Assignment, one binding, the same pid; nothing doubled"

step "5. the worker's report through the restarted floor ends the Ticket"
open_gate
ticket_ends completed
[ "$(jq '.ticket.assignments | length' "$root/show.json")" = 1 ] || fail "the Ticket was relaunched"
[ "$(jq -r '.ticket.assignments[0].report.summary' "$root/show.json")" = 'reported after the clean restart' ] || fail "the report is not the worker's"
sleep 3
[ "$(terminals)" = 0 ] || fail "terminals left after the Ticket ended: $(hc ls --all | jq -c '[.terminals[] | {address, name, state}]')"
note "ok: Ticket $ticket completed on its one Assignment with the worker's own report; no terminal is left"

note ""
note "evidence: floor $floor_id on core $core_id; Ticket $ticket, worker $worker at $address"
drill_done
