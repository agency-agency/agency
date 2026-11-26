#!/usr/bin/env bash
# tests/e2e/drills/conwip.sh: the CONWIP drill (plan P2 F22). A recipe's maxWorkers holds launches; held work waits in the
# order it was accepted and never expires.
#
#   tests/e2e/drills/conwip.sh [--transcript FILE] [--keep]
#
#   With the `gated` recipe's maxWorkers 1, three Tickets are accepted in order. The first runs; `agency status` names
#   the holding cap (axis recipe, subject gated, cap 1) for the other two, whose Assignments stay pending, with no
#   report and no end, past several watch periods. Opening the first one's gate lets it complete, and the second (not
#   the third) launches; then the third. Each completes.
# Not covered: the floor axis's one extra slot for a person's launch (settings executor.maxWorkers + 1).
# It exits 0 only when every step held.
set -euo pipefail
. "$(dirname "$(readlink -f "$0")")/lib.sh"
drill_init conwip "$@"
drill_floor_json='{"recipes": {"gated": {"maxWorkers": 1}}}'

start_core
write_host
start_floor

assignment_of() { agq ticket show "$1" --json | jq -r '.ticket.assignments[-1].id'; }
state_of() { agq ticket show "$1" --json | jq -r '.ticket.assignments[-1].state'; }
held_list() { agq status --json | jq -c '[.conwip.held[] | {assignment, axis, subject, cap}]'; }

step "three accepts under a recipe cap of 1: the first runs, two are held"
tickets=()
for n in 1 2 3; do
  accept "FAKE:summary=conwip $n done" gated "conwip $n"
  tickets+=("$ticket")
done
ticket=${tickets[0]}
assignment_runs 1
first_worker=$worker
held_two() { [ "$(held_list | jq length)" = 2 ]; }
until_true "two holds in agency status" 30 held_two
status=$(ag status --json)
held=$(jq -c '[.conwip.held[] | {assignment, axis, subject, cap}]' <<<"$status")
note "conwip: $(jq -c '.conwip | {max, used}' <<<"$status"), held $held"
for t in "${tickets[1]}" "${tickets[2]}"; do
  a=$(assignment_of "$t")
  jq -e --arg a "$a" 'any(.[]; .assignment == $a and .axis == "recipe" and .subject == "gated" and .cap == 1)' <<<"$held" >/dev/null \
    || fail "agency status does not name the recipe cap gated 1 for $t (Assignment $a)"
done
note "ok: ${tickets[0]} runs as $first_worker; ${tickets[1]} and ${tickets[2]} are held by cap recipe:gated 1"

step "held work never expires"
sleep 6   # three watch periods
for t in "${tickets[1]}" "${tickets[2]}"; do
  shown=$(agq ticket show "$t" --json)
  jq -e '.ticket.ended == null and .ticket.assignments[-1].state == "pending" and (.ticket.assignments[-1].report == null) and (.binding == null)' <<<"$shown" >/dev/null \
    || fail "held Ticket $t changed: $(jq -c '{ended: .ticket.ended, a: .ticket.assignments[-1] | {state, report}, binding: .binding.state}' <<<"$shown")"
done
[ "$(held_list | jq length)" = 2 ] || fail "a hold was dropped: $(held_list)"
note "ok: after 6 s both held Tickets are open with a pending Assignment, no report and no worker"

step "FIFO: when the first ends, the second launches, then the third"
open_gate "${tickets[0]}"
ticket_ends completed
ticket=${tickets[1]}
assignment_runs 1
[ "$(state_of "${tickets[2]}")" = pending ] || fail "the third Ticket launched before the second ended"
held=$(held_list)
[ "$(jq length <<<"$held")" = 1 ] && [ "$(jq -r '.[0].assignment' <<<"$held")" = "$(assignment_of "${tickets[2]}")" ] || fail "the hold is not the third Ticket's: $held"
note "ok: the second Ticket launched ($worker); the third still waits: $held"
open_gate "${tickets[1]}"
ticket_ends completed
ticket=${tickets[2]}
assignment_runs 1
[ "$(held_list)" = '[]' ] || fail "holds remain: $(held_list)"
open_gate "${tickets[2]}"
ticket_ends completed
note "ok: the three Tickets ran one at a time in the order they were accepted, and each completed"

note ""
note "evidence: floor $floor_id on core $core_id; Tickets in order ${tickets[*]}"
drill_done
