#!/usr/bin/env bash
# tests/e2e/drills/fence.sh: the recovery drill (plan item 9). The floor is killed (SIGKILL) while a worker runs, and a second
# terminal that carries the same labels appears while no floor runs. The restarted floor adopts the worker its binding names,
# stops the second terminal, and says why on the Ticket where a person reads it.
#
#   tests/e2e/drills/fence.sh [--transcript FILE] [--keep]
#
#   A. A gated worker runs. The floor is killed. A second terminal is started with every label of the worker's terminal.
#   B. The next boot adopts the worker (boot adopted=1). The second terminal is stopped and removed; the worker's terminal runs
#      on, same address and pid; `agency ticket show` lists a `terminal.fenced` event with the address, the Assignment, what was
#      done and the reason in words; the Ticket still has one Assignment, which completes when its gate opens.
# It exits 0 only when every step held.
set -euo pipefail
. "$(dirname "$(readlink -f "$0")")/lib.sh"
drill_init fence "$@"

start_core
write_host
start_floor

step "A. SIGKILL the floor while a worker runs; a second terminal carries the same labels"
request 'FAKE:summary=the worker the binding names' gated 'fence'
assignment_runs 1
until_true "agency ps showing $worker working" 20 working
before=$(hc get "$address" | jq -c '{address, state, pid}')
labels=()
while IFS= read -r pair; do labels+=(--label "$pair"); done < <(hc get "$address" | jq -r '.labels | to_entries[] | "\(.key)=\(.value)"')
[ "${#labels[@]}" -ge 12 ] || fail "the worker's terminal carries too few labels to copy: ${#labels[@]}"
pid=$floor_pid
kill -KILL "$floor_pid"
set +e; wait "$floor_pid" 2>/dev/null; set -e
floor_pid=''
note "\$ kill -KILL $pid   (the floor)"
twin=$(hc run --json --bg --no-parent --outlive-parent --no-notify --name stray-twin "${labels[@]}" -- sh -c 'sleep 600' | jq -r .address)
[ -n "$twin" ] && [ "$twin" != "$address" ] || fail "no second terminal"
note "\$ hc run --name stray-twin <the labels of $address> -- sleep 600   -> $twin: $(hc get "$twin" | jq -c '{address, state, labels: (.labels | {"floor.assignment", "floor.worker"})}')"

step "B. the restarted floor adopts the worker its binding names and fences the second terminal with a reason"
start_floor
boot_line=$(grep 'orchestrator boot adopted=' "$floor_log" | tail -1 | sed 's/^.*orchestrator //')
note "floor log: $boot_line"
[[ "$boot_line" == "boot adopted=1 relaunched=0 cut=0 "* ]] || fail "the boot did not adopt exactly one worker: $boot_line"
gone() { hc ls --all | jq -e --arg a "$twin" 'all(.terminals[]; .address != $a)' >/dev/null; }
until_true "the second terminal $twin stopped and removed" 30 gone
show
fenced=$(jq -c '[.events[] | select(.type == "terminal.fenced")] | first // empty' "$root/show.json")
[ -n "$fenced" ] || fail "ticket show lists no terminal.fenced event: $(jq -c '[.events[].type]' "$root/show.json")"
note "\$ agency ticket show $ticket --json   -> events: $fenced"
[ "$(jq -r .data.address <<<"$fenced")" = "$twin" ] && [ "$(jq -r .data.action <<<"$fenced")" = stopped ] \
  && [ "$(jq -r .data.assignment <<<"$fenced")" = "$assignment" ] || fail "the event does not name $twin, $assignment and a stop: $fenced"
reason=$(jq -r .data.reason <<<"$fenced")
[[ "$reason" == *"is bound to terminal $address"* && "$reason" == *"worked twice"* ]] || fail "the reason does not say why: $reason"
note "reason: $reason"
after=$(hc get "$address" | jq -c '{address, state, pid}')
[ "$after" = "$before" ] || fail "the worker's terminal changed: before $before, after $after"
[ "$(jq '.ticket.assignments | length' "$root/show.json")" = 1 ] || fail "the Ticket has more than one Assignment"
note "ok: $twin fenced with its reason; $address runs on ($after); one Assignment"
open_gate
ticket_ends completed
[ "$(jq '.ticket.assignments | length' "$root/show.json")" = 1 ] || fail "the Ticket was worked twice"
note "ok: the one worker reported to the restarted floor; Ticket $ticket completed on its one Assignment"

drill_done
