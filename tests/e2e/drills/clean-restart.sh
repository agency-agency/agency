#!/usr/bin/env bash
# tests/e2e/drills/clean-restart.sh: the clean restart drill. The floor is stopped (SIGTERM) while a worker is mid-work and
# started again on the same state dir.
#
#   tests/e2e/drills/clean-restart.sh [--transcript FILE] [--keep]
#
#   The same worker is adopted: the same name, terminal and pid on the core. Its Ticket is neither lost nor doubled, and its
#   report, made through the new floor, ends the Ticket. Neither a stop receipt nor the boot line's `adopted=1`, which counts
#   a bound worker before anyone looked at it, shows that nothing was doubled. So the drill counts what the core and the floor
#   hold before the stop and again after the restart, once a settle longer than the executor's watch interval has passed:
#   terminals on the core, Tickets on the floor, Assignments and bindings of the Ticket, `agency ps` rows.
#   restart.sh is the SIGKILL case, and the relaunch of a worker lost while no floor ran.
# It exits 0 only when every step held.
set -euo pipefail
. "$(dirname "$(readlink -f "$0")")/lib.sh"
drill_init clean-restart "$@"

start_core
write_host
start_floor

# counts: what the core and the floor hold, as one line of JSON; also refreshes $root/show.json and $root/ps.json.
counts() {
  local terminals tickets ps
  terminals=$(hc ls --all | jq '.terminals | length')
  tickets=$(agq ticket ls --json | jq length)
  agq ps --json >"$root/ps.json"
  ps=$(jq length "$root/ps.json")
  show
  jq -c --argjson terminals "$terminals" --argjson tickets "$tickets" --argjson ps "$ps" \
    '{terminals: $terminals, tickets: $tickets, assignments: (.ticket.assignments | length), bindings: (.bindings | length), ps: $ps}' "$root/show.json"
}
terminal() { hc get "$address" | jq -c '{address, name, state, pid}'; }
one='{"terminals":1,"tickets":1,"assignments":1,"bindings":1,"ps":1}'

step "1. a worker is mid-work on its Ticket"
request 'FAKE:summary=reported after the clean restart' gated 'clean restart'
assignment_runs 1
until_true "agency ps showing $worker working" 20 working
before=$(terminal)
counted=$(counts)
note "before the stop: terminal $before; counts $counted"
[ "$counted" = "$one" ] || fail "a worker mid-work on one Ticket should be one of each, not $counted"

step "2. stop the floor (SIGTERM); the worker runs on with no floor"
stop_floor
code=0
agq status --json >/dev/null 2>&1 || code=$?
[ "$code" != 0 ] || fail "agency status answered with the floor stopped"
during=$(terminal)
note "\$ hc get $address   -> with no floor $during"
[ "$during" = "$before" ] || fail "the worker did not survive the stop of the floor: $before, then $during"

step "3. start the floor again on the same state dir; it adopts the worker"
booted=$(grep -c 'orchestrator boot adopted=' "$floor_log" || true)
start_floor
[ "$(grep -c 'orchestrator boot adopted=' "$floor_log" || true)" -gt "$booted" ] || fail "no second boot line in the floor's log"
boot_line=$(grep 'orchestrator boot adopted=' "$floor_log" | tail -1 | sed 's/^.*orchestrator //')
note "floor log: $boot_line"
[[ "$boot_line" == "boot adopted=1 relaunched=0 cut=0 "* ]] || fail "the second boot did not adopt exactly one worker: $boot_line"
until_true "agency ps showing $worker working on the restarted floor" 20 working

step "4. nothing lost or doubled: counted after a settle, not from the stop receipt or the boot line"
# watchSeconds is 2 in the base host and resumeDelaySeconds 0: five seconds is two watch rounds after any relaunch.
sleep 5
after=$(counts)
note "after the restart: terminal $(terminal); counts $after"
[ "$after" = "$counted" ] || fail "the restart changed what the core and the floor hold: $counted before, $after after; terminals $(hc ls --all | jq -c '[.terminals[] | {address, name, state}]')"
[ "$(terminal)" = "$before" ] || fail "the worker's terminal changed: $before, then $(terminal)"
jq -e --arg w "$worker" --arg a "$address" '.binding.name == $w and .binding.address == $a and .binding.state == "running"' "$root/show.json" >/dev/null \
  || fail "the binding is $(jq -c '.binding | {name, address, state}' "$root/show.json"), not $worker running at $address"
jq -e --arg w "$worker" '[.[] | select(.worker == $w)] | length == 1' "$root/ps.json" >/dev/null || fail "agency ps does not list $worker exactly once"
note "ok: the restarted floor adopted $worker at $address, the same pid; one terminal, Ticket, Assignment, binding and ps row, as before"

step "5. the worker's report through the restarted floor ends the Ticket"
open_gate
ticket_ends completed
[ "$(jq '.ticket.assignments | length' "$root/show.json")" = 1 ] || fail "the Ticket was relaunched"
[ "$(jq -r '.ticket.assignments[0].report.summary' "$root/show.json")" = 'reported after the clean restart' ] || fail "the report is not the worker's"
note "ok: Ticket $ticket completed on its one Assignment with the report of the worker it had before the restart"

note ""
note "evidence: floor $floor_id on core $core_id; Ticket $ticket, worker $worker at $address"
drill_done
