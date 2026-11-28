#!/usr/bin/env bash
# tests/e2e/drills/closure.sh: the closure drill (plan P2 F22). A person ends a Ticket only with a closure reason, and
# `superseded` (like `escalation` and `handed_off_to`) only with a target.
#
#   tests/e2e/drills/closure.sh [--transcript FILE] [--keep]
#
#   1. On a running Ticket (a FAKE:silent worker), `agency ticket close` is refused with exit 6 (invalid_params) before
#      the floor is asked: no reason, an unknown reason, superseded / escalation / handed_off_to without a target, a target
#      longer than 200 characters. The Ticket is still open and its worker still runs.
#   2. `--reason superseded --target <successor>` ends it as {by: human, outcome: stopped, reason: superseded:<successor>};
#      its worker is stopped (verdict `stopped`) and its terminal removed; the successor Ticket completes on its own.
#   3. `--reason escalation --target tom` on another running Ticket records `escalation:tom`.
#   4. After the end: closing the ended Ticket again exits 10 (conflict), an unknown Ticket exits 3 (not_found).
# It exits 0 only when every step held.
set -euo pipefail
. "$(dirname "$(readlink -f "$0")")/lib.sh"
drill_init closure "$@"

start_core
write_host
start_floor

# ---------------------------------------------------------------- 1. refusals before the floor is asked
step "1. ticket close without a valid reason or target is refused (exit 6) and changes nothing"
request 'FAKE:silent hold this terminal until a person closes the Ticket' fake 'closure target'
assignment_runs 1
first=$ticket first_address=$address first_worker=$worker
long=$(printf 'x%.0s' $(seq 1 201))
refusals=('' '--reason nope' '--reason superseded' '--reason escalation' '--reason handed_off_to' "--reason superseded --target $long")
for args in "${refusals[@]}"; do
  # shellcheck disable=SC2086 # the words of each refusal are its arguments
  code=$(exit_of ticket close "$first" $args --json)
  label=${args:-with no reason}
  if [ "${#label}" -gt 50 ]; then label="${label:0:50}… (${#args} characters)"; fi
  [ "$code" = 6 ] || fail "ticket close $label exited $code, not 6"
  note "ok: ticket close $label exits 6"
done
show "$first"
[ "$(jq -r .ticket.ended "$root/show.json")" = null ] && [ "$(jq -r .binding.state "$root/show.json")" = running ] \
  || fail "a refused close changed Ticket $first: $(jq -c '{ended: .ticket.ended, binding: .binding.state}' "$root/show.json")"
! jq -e 'any(.events[]; .type == "ticket.ended")' "$root/show.json" >/dev/null || fail "a refused close left a ticket.ended event"
note "ok: after ${#refusals[@]} refusals Ticket $first is open and $first_worker still runs at $first_address"

# ---------------------------------------------------------------- 2. superseded with a target
step "2. superseded --target <successor> records superseded:<successor>"
request 'FAKE:summary=the successor did the work' fake 'closure successor'
successor=$ticket
closed=$(ag ticket close "$first" --reason superseded --target "$successor" --json)
jq -e --arg r "superseded:$successor" '.ended.reason == $r and .ended.by == "human" and .ended.outcome == "stopped"' <<<"$closed" >/dev/null \
  || fail "the close answered $(jq -c .ended <<<"$closed")"
ticket=$first
until_true "the end of Ticket $first" 30 ended
until_true "the removal of terminal $first_address" 30 removed "$first_address"
show "$first"
note "\$ agency ticket show $first --json   -> ended $(jq -c .ticket.ended "$root/show.json"), binding $(jq -c '.bindings[0] | {name, state, ended}' "$root/show.json")"
[ "$(jq -r .ticket.ended.reason "$root/show.json")" = "superseded:$successor" ] || fail "the stored end reason is $(jq -c .ticket.ended "$root/show.json")"
[ "$(jq -r '.bindings[0].ended.verdict' "$root/show.json")" = stopped ] || fail "the closed Ticket's worker verdict is $(jq -c '.bindings[0].ended' "$root/show.json")"
jq -e 'any(.events[]; .type == "ticket.ended")' "$root/show.json" >/dev/null || fail "ticket show has no ticket.ended event"
note "ok: Ticket $first ended {by: human, outcome: stopped, reason: superseded:$successor}; its worker was stopped and its terminal removed"
ticket=$successor
ticket_ends completed
note "ok: the successor $successor completed on its own"

# ---------------------------------------------------------------- 3. escalation with a target
step "3. escalation --target records escalation:<target>"
request 'FAKE:silent hold this terminal until a person escalates the Ticket' fake 'closure escalation'
assignment_runs 1
escalated=$ticket
ag ticket close "$escalated" --reason escalation --target tom --json >/dev/null
until_true "the end of Ticket $escalated" 30 ended
until_true "the removal of terminal $address" 30 removed "$address"
[ "$(jq -r .ticket.ended.reason "$root/show.json")" = escalation:tom ] || fail "the escalation is stored as $(jq -c .ticket.ended "$root/show.json")"
note "ok: Ticket $escalated ended $(jq -c .ticket.ended "$root/show.json")"

# ---------------------------------------------------------------- 4. after the end
step "4. a closed Ticket cannot be closed again; an unknown one is not found"
code=$(exit_of ticket close "$first" --reason canceled --json)
[ "$code" = 10 ] || fail "closing the ended Ticket $first again exited $code, not 10 (conflict)"
code=$(exit_of ticket close 0123456789abcdef0123456789abcdef --reason canceled --json)
[ "$code" = 3 ] || fail "closing an unknown Ticket exited $code, not 3 (not_found)"
show "$first"
[ "$(jq -r .ticket.ended.reason "$root/show.json")" = "superseded:$successor" ] || fail "the second close changed the end reason"
note "ok: a second close exits 10 and leaves superseded:$successor in place; an unknown Ticket exits 3"

note ""
note "evidence: floor $floor_id on core $core_id; superseded Ticket $first by $successor; escalated Ticket $escalated"
drill_done
