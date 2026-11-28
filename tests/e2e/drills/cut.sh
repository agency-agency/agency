#!/usr/bin/env bash
# tests/e2e/drills/cut.sh: the cut drill (plan P2 F22, CHECKIN-1 §4). What the floor does when the hc core or the holder
# that keeps a worker's program goes away, judged by the Assignment's verdict (`agency ticket show`'s bindings), never by
# a change of core id: a core restarted in its own state dir keeps its id (measured by F11 and here).
#
#   tests/e2e/drills/cut.sh [--transcript FILE] [--keep]
#
#   A. `hc server restart` while a gated worker runs: the same core id, a new core pid, the same holder. The floor loses
#      hc and follows it again; the worker's program keeps running (same address, same pid); its Assignment is not
#      settled; once the gate opens it reports, and the Ticket completes on that one Assignment, its verdict `stopped`.
#   B. The holder is killed: the worker's terminal ends `holder_lost`; the floor settles Assignment 1 as `cut`, ends it
#      as the host's (`hostRestarted`) and relaunches the Ticket as Assignment 2 at once (executor.resumeDelaySeconds 0),
#      on a new holder; Assignment 2 reports and the Ticket completes.
#   C. The infrastructure budget: five cuts in a row are absorbed (Assignments 2-6 relaunch), the sixth ends the
#      Ticket's run with a `failed` report naming 6 infrastructure failures; no seventh Assignment starts; the Ticket
#      stays open, in needs-me. A person's retry starts Assignment 7, which reports, and the Ticket completes.
#   D. `hc server stop` while a worker runs, then `hc server start`: the floor goes not connected, then follows the core
#      again (same id); the terminal ended `server_stop`, so Assignment 1 is `cut` and Assignment 2 runs on the
#      restarted core and completes.
# It exits 0 only when every step held.
set -euo pipefail
. "$(dirname "$(readlink -f "$0")")/lib.sh"
drill_init cut "$@"

start_core
write_host
start_floor

hc_view() { hc get "$1" | jq -c '{address, state, reason, pid, exit_code}'; }
holder_pid() { hc server status | jq -r '.holder.pid // empty'; }
binding_k() { jq -c --argjson k "$1" '.bindings[$k - 1] | {assignment, name, address, state, ended}' "$root/show.json"; }
verdict_k() { jq -r --argjson k "$1" '.bindings[$k - 1].ended.verdict // "none"' "$root/show.json"; }
reason_k() { jq -r --argjson k "$1" '.bindings[$k - 1].ended.reason // "none"' "$root/show.json"; }
settled_k() { show && [ "$(verdict_k "$1")" != none ]; }

# ---------------------------------------------------------------- A. server restart
step "A. hc server restart while a worker runs: the worker continues"
request 'FAKE:summary=survived the core restart' gated 'cut restart'
assignment_runs 1
until_true "agency ps showing $worker working" 20 working
before=$(hc_view "$address")
holder_before=$(holder_pid)
note "\$ hc get $address   -> $before   (holder pid $holder_before)"
lost_before=$(grep -c 'lost hc at' "$floor_log" || true)
follows_before=$(grep -c 'following hc' "$floor_log" || true)
restarted=$(hc server restart)
note "\$ hc server restart   -> $(jq -c '{core: .core.id, pid, holder: .holder.pid, live}' <<<"$restarted")"
[ "$(jq -r .core.id <<<"$restarted")" = "$core_id" ] || fail "the restarted core has another id: $(jq -r .core.id <<<"$restarted")"
[ "$(jq -r .pid <<<"$restarted")" != "$core_pid" ] || fail "hc server restart left the core pid $core_pid in place"
[ "$(jq -r .holder.pid <<<"$restarted")" = "$holder_before" ] || fail "the restart replaced the holder"
core_pid=$(jq -r .pid <<<"$restarted")
note "ok: the core restarted with the same id $core_id (pid now $core_pid) and the same holder $holder_before"
refollowed() {
  [ "$(grep -c 'following hc' "$floor_log" || true)" -gt "$follows_before" ] || return 1
  agq status --json >"$root/status.json" && jq -e --arg c "$core_id" '.hc.connected == true and .hc.core == $c' "$root/status.json" >/dev/null
}
until_true "the floor following the restarted core" 30 refollowed
note "floor log: $(grep 'lost hc at\|following hc' "$floor_log" | tail -2 | cut -c1-200 | tr '\n' '|')"
[ "$(grep -c 'lost hc at' "$floor_log" || true)" -gt "$lost_before" ] || fail "the floor's log does not show it lost hc during the restart"
ag status --json >/dev/null
note "ok: the floor lost hc and follows the restarted core again ($(jq -c .hc "$root/status.json"))"
after=$(hc_view "$address")
note "\$ hc get $address   -> $after"
[ "$(jq -r .state <<<"$after")" = live ] && [ "$(jq -r .pid <<<"$after")" = "$(jq -r .pid <<<"$before")" ] \
  || fail "the worker's program did not survive the restart: before $before, after $after"
sleep 3   # more than one watchSeconds (2): the executor has looked at the worker on the restarted core
show
[ "$(jq -r .binding.state "$root/show.json")" = running ] && [ "$(jq '.ticket.assignments | length' "$root/show.json")" = 1 ] \
  || fail "the restart settled the worker: binding $(jq -c '.binding | {state, ended}' "$root/show.json")"
until_true "agency ps showing $worker working after the restart" 20 working
note "ok: $worker runs on at $address with the same pid; Assignment 1 is still running and was not settled"
open_gate
ticket_ends completed
show
[ "$(jq '.ticket.assignments | length' "$root/show.json")" = 1 ] || fail "the restart relaunched the Ticket: $(jq -c '[.ticket.assignments[] | {id, state, endedReason}]' "$root/show.json")"
[ "$(jq -r '.ticket.assignments[0].report.summary' "$root/show.json")" = 'survived the core restart' ] || fail "the report is not the worker's own"
[ "$(verdict_k 1)" = stopped ] || fail "Assignment 1's verdict is $(binding_k 1), not stopped"
! jq -e 'any(.events[]; .type == "assignment.ended")' "$root/show.json" >/dev/null || fail "an Assignment was ended by the restart"
note "ok: verdict of Assignment 1: $(binding_k 1) — the worker's own ready report ended the Ticket, the floor stopped its terminal"
restart_ticket=$ticket

# ---------------------------------------------------------------- B. a lost holder
step "B. the holder is killed: the worker is cut and its Assignment relaunched"
request 'FAKE:summary=relaunched after the holder loss' gated 'cut holder'
assignment_runs 1
until_true "agency ps showing $worker working" 20 working
a1_address=$address
holder=$(holder_pid)
[ -n "$holder" ] || fail "hc server status names no holder"
kill -KILL "$holder"
note "\$ kill -KILL $holder   (the holder of $a1_address, from hc server status)"
assignment_runs 2
show
note "\$ agency ticket show $ticket --json   -> bindings[0] $(binding_k 1); assignments $(jq -c '[.ticket.assignments[] | {id, state, endedReason}]' "$root/show.json")"
[ "$(verdict_k 1)" = cut ] && [ "$(reason_k 1)" = holder_lost ] || fail "Assignment 1's verdict is $(binding_k 1), not cut (holder_lost)"
[ "$(jq -r '.ticket.assignments[0].endedReason' "$root/show.json")" = hostRestarted ] || fail "Assignment 1 did not end as the host's"
jq -e 'any(.events[]; .type == "assignment.ended" and .data.reason == "hostRestarted")' "$root/show.json" >/dev/null \
  || fail "ticket show has no assignment.ended (hostRestarted) event"
note "\$ hc get $a1_address   -> $(hc_view "$a1_address")"
[ "$(hc get "$a1_address" | jq -r .reason)" = holder_lost ] || fail "the core does not record $a1_address as holder_lost"
new_holder=$(holder_pid)
[ -n "$new_holder" ] && [ "$new_holder" != "$holder" ] || fail "Assignment 2 is not on a new holder ($new_holder)"
note "ok: verdict of Assignment 1: cut (holder_lost); Assignment 2 ($worker) relaunched at once on holder $new_holder"
open_gate
ticket_ends completed
[ "$(jq -r '.ticket.assignments[-1].report.summary' "$root/show.json")" = 'relaunched after the holder loss' ] || fail "Assignment 2's report is missing"
note "ok: verdicts $(jq -c '[.bindings[] | {name, verdict: .ended.verdict, reason: .ended.reason}]' "$root/show.json")"
holder_ticket=$ticket

# ---------------------------------------------------------------- C. the infrastructure budget
step "C. the infrastructure budget: five cuts are absorbed, the sixth waits for a person"
request 'FAKE:summary=ran after the person retried' gated 'cut budget'
for k in 1 2 3 4 5 6; do
  assignment_runs "$k"
  holder=$(holder_pid)
  [ -n "$holder" ] || fail "hc server status names no holder for Assignment $k"
  kill -KILL "$holder"
  until_true "the settlement of Assignment $k" 30 settled_k "$k"
  note "cut $k: killed holder $holder; Assignment $k verdict $(verdict_k "$k") ($(reason_k "$k"))"
  [ "$(verdict_k "$k")" = cut ] || fail "Assignment $k's verdict is $(binding_k "$k")"
done
failed_report() { show && jq -e '.ticket.assignments[-1].report.state == "failed"' "$root/show.json" >/dev/null; }
until_true "the failed report after six infrastructure failures" 30 failed_report
summary=$(jq -r '.ticket.assignments[-1].report.summary' "$root/show.json")
note "report: $summary"
[[ "$summary" == *"6 infrastructure failures in a row"* && "$summary" == *"No worker failed its task"* ]] || fail "the failed report is not the infrastructure summary"
sleep 3   # a seventh launch would have started by now
show
[ "$(jq '.ticket.assignments | length' "$root/show.json")" = 6 ] || fail "a seventh Assignment started: $(jq -c '[.ticket.assignments[] | {id, state}]' "$root/show.json")"
[ "$(jq -r '.ticket.ended' "$root/show.json")" = null ] || fail "the Ticket ended: $(jq -c .ticket.ended "$root/show.json")"
needs=$(ag view needs-me --json)
jq -e --arg t "$ticket" '.columns as $c | any(.rows[]; .[($c | index("id"))] == $t)' <<<"$needs" >/dev/null || fail "needs-me does not list Ticket $ticket"
note "ok: six cuts: Assignments 1-5 were relaunched, the sixth ended the run with a failed report; the Ticket is open and in needs-me"
ag ticket retry "$ticket" --json >/dev/null
assignment_runs 7
open_gate
ticket_ends completed
[ "$(jq -r '.ticket.assignments[-1].report.summary' "$root/show.json")" = 'ran after the person retried' ] || fail "Assignment 7's report is missing"
note "ok: a person's retry ran Assignment 7 to completion; verdicts $(jq -c '[.bindings[] | .ended.verdict]' "$root/show.json")"
budget_ticket=$ticket

# ---------------------------------------------------------------- D. server stop, then start
step "D. hc server stop while a worker runs, then start: the worker is cut and relaunched on the restarted core"
request 'FAKE:summary=relaunched after the core stop' gated 'cut stop'
assignment_runs 1
until_true "agency ps showing $worker working" 20 working
a1_address=$address
note "\$ hc server stop   -> $(hc server stop | jq -c .)"
unfollowed() { agq status --json >"$root/status.json" && jq -e '.hc.connected == false' "$root/status.json" >/dev/null; }
until_true "agency status showing hc not connected" 30 unfollowed
ag status --json >/dev/null
note "ok: the floor goes on without hc: $(jq -c .hc "$root/status.json")"
started=$(hc server start)
note "\$ hc server start   -> $(jq -c '{core: .core.id, pid}' <<<"$started")"
[ "$(jq -r .core.id <<<"$started")" = "$core_id" ] || fail "the core started with another id"
assignment_runs 2
show
[ "$(verdict_k 1)" = cut ] && [ "$(reason_k 1)" = server_stop ] || fail "Assignment 1's verdict is $(binding_k 1), not cut (server_stop)"
note "ok: verdict of Assignment 1: $(binding_k 1); Assignment 2 ($worker) runs on the restarted core $core_id"
open_gate
ticket_ends completed
stop_ticket=$ticket

note ""
note "evidence: floor $floor_id on core $core_id; restart Ticket $restart_ticket, holder Ticket $holder_ticket, budget Ticket $budget_ticket, stop Ticket $stop_ticket"
drill_done
