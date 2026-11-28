#!/usr/bin/env bash
# tests/e2e/drills/restart.sh: the restart drill (plan P2 F22). The floor is killed (SIGKILL) while a worker runs and
# started again on the same state dir.
#
#   tests/e2e/drills/restart.sh [--transcript FILE] [--keep]
#
#   A. The worker's program keeps running while no floor runs. The second boot adopts it (its log's boot line counts
#      adopted=1); the binding is the same terminal; the worker reports through the new floor's control socket with the
#      launch token it was given before the kill, and the Ticket completes on that one Assignment.
#   B. The floor is killed again, and its worker's holder too, while no floor runs. The next boot finds the terminal
#      ended `holder_lost`: Assignment 1 is `cut` and the Ticket is relaunched as Assignment 2, which completes.
# It exits 0 only when every step held.
set -euo pipefail
. "$(dirname "$(readlink -f "$0")")/lib.sh"
drill_init restart "$@"

start_core
write_host
start_floor

kill_floor() {
  local pid=$floor_pid
  kill -KILL "$floor_pid"
  set +e
  wait "$floor_pid" 2>/dev/null
  set -e
  floor_pid=''
  note "\$ kill -KILL $pid   (the floor)"
}
boots() { grep -c 'orchestrator boot adopted=' "$floor_log" || true; }

# ---------------------------------------------------------------- A. adopt
step "A. SIGKILL the floor while a worker runs; the next boot adopts the worker"
request 'FAKE:summary=reported to the restarted floor' gated 'restart adopt'
assignment_runs 1
until_true "agency ps showing $worker working" 20 working
before=$(hc get "$address" | jq -c '{address, state, pid}')
kill_floor
code=0
agq status --json >/dev/null 2>&1 || code=$?
note "\$ agency status   -> exit $code while no floor runs"
[ "$code" != 0 ] || fail "agency status answered with the floor killed"
sleep 1
during=$(hc get "$address" | jq -c '{address, state, pid}')
note "\$ hc get $address   -> before $before, with no floor $during"
[ "$during" = "$before" ] || fail "the worker did not survive the floor's death"
booted=$(boots)
start_floor
boot_line=$(grep 'orchestrator boot adopted=' "$floor_log" | tail -1 | sed 's/^.*orchestrator //')
note "floor log: $boot_line"
[ "$(boots)" -gt "$booted" ] || fail "no second boot line in the floor's log"
[[ "$boot_line" == "boot adopted=1 relaunched=0 cut=0 "* ]] || fail "the second boot did not adopt exactly one worker: $boot_line"
show
[ "$(jq -r .binding.address "$root/show.json")" = "$address" ] && [ "$(jq -r .binding.state "$root/show.json")" = running ] \
  && [ "$(jq '.ticket.assignments | length' "$root/show.json")" = 1 ] || fail "the restarted floor did not keep the binding: $(jq -c '.binding | {address, state}' "$root/show.json")"
until_true "agency ps showing $worker working on the restarted floor" 20 working
note "ok: the restarted floor adopted $worker at $address (Assignment 1 still running)"
open_gate
ticket_ends completed
[ "$(jq '.ticket.assignments | length' "$root/show.json")" = 1 ] || fail "the Ticket was relaunched"
[ "$(jq -r '.ticket.assignments[0].report.summary' "$root/show.json")" = 'reported to the restarted floor' ] || fail "the report is not the worker's"
note "ok: the worker reported to the restarted floor with its old launch token; verdict $(jq -c '.bindings[0].ended | {verdict, reason}' "$root/show.json")"
adopt_ticket=$ticket

# ---------------------------------------------------------------- B. lost while the floor was down
step "B. SIGKILL the floor, then the worker's holder; the next boot cuts and relaunches it"
request 'FAKE:summary=relaunched by the restarted floor' gated 'restart lost'
assignment_runs 1
until_true "agency ps showing $worker working" 20 working
a1_address=$address
kill_floor
holder=$(hc server status | jq -r '.holder.pid // empty')
[ -n "$holder" ] || fail "hc server status names no holder"
kill -KILL "$holder"
lost() { [ "$(hc get "$a1_address" | jq -r .reason)" = holder_lost ]; }
until_true "the core recording $a1_address holder_lost" 15 lost
note "\$ kill -KILL $holder   (the holder; no floor runs)   -> hc get $a1_address: $(hc get "$a1_address" | jq -c '{state, reason}')"
start_floor
note "floor log: $(grep 'orchestrator boot adopted=' "$floor_log" | tail -1 | sed 's/^.*orchestrator //')"
assignment_runs 2
show
[ "$(jq -r '.bindings[0].ended.verdict' "$root/show.json")" = cut ] && [ "$(jq -r '.bindings[0].ended.reason' "$root/show.json")" = holder_lost ] \
  || fail "Assignment 1's verdict is $(jq -c '.bindings[0].ended' "$root/show.json"), not cut (holder_lost)"
note "ok: verdict of Assignment 1: $(jq -c '.bindings[0] | {name, ended}' "$root/show.json"); Assignment 2 is $worker"
open_gate
ticket_ends completed
lost_ticket=$ticket

note ""
note "evidence: floor $floor_id on core $core_id; adopted Ticket $adopt_ticket, relaunched Ticket $lost_ticket"
drill_done
