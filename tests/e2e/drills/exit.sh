#!/usr/bin/env bash
# tests/e2e/drills/exit.sh: the exit drill (plan P2 F22). A worker whose program ends before it reports fails its task
# (the agent budget, never the infrastructure's): the floor writes the failed report, and the Ticket waits for a person.
#
#   tests/e2e/drills/exit.sh [--transcript FILE] [--keep]
#
#   1. FAKE:exit0: the program exits 0 with no report. Verdict `completed`; a failed report "Worker <name> exited without
#      a report."; no relaunch; the Ticket is open and in needs-me.
#   2. FAKE:crash: the program exits 1. Verdict `task-failed`; a failed report "Worker <name> exited 1 without a report.".
#   3. A person retries the first: Assignment 2 runs (and exits again the same way); then both are closed `canceled`.
# It exits 0 only when every step held.
set -euo pipefail
. "$(dirname "$(readlink -f "$0")")/lib.sh"
drill_init exit "$@"

start_core
write_host
start_floor

failed_k() { show && jq -e --argjson k "$1" '(.ticket.assignments | length) == $k and .ticket.assignments[-1].report.state == "failed"' "$root/show.json" >/dev/null; }
in_needs_me() { agq view needs-me --json | jq -e --arg t "$1" '.columns as $c | any(.rows[]; .[($c | index("id"))] == $t)' >/dev/null; }

# ---------------------------------------------------------------- 1. exit 0
step "1. FAKE:exit0 ends with a failed report: exited without a report"
request 'FAKE:exit0 leave without a word' fake 'exit zero'
zero=$ticket
until_true "the failed report of $zero" 30 failed_k 1
name=$(jq -r '.bindings[0].name' "$root/show.json")
summary=$(jq -r '.ticket.assignments[-1].report.summary' "$root/show.json")
note "\$ agency ticket show $zero --json   -> report '$summary', verdict $(jq -c '.bindings[0].ended | {verdict, exitCode, reason}' "$root/show.json")"
[ "$summary" = "Worker $name exited without a report." ] || fail "the report of $zero is '$summary'"
[ "$(jq -r '.bindings[0].ended.verdict' "$root/show.json")" = completed ] || fail "the verdict of $name is not completed"
sleep 3
show
[ "$(jq '.ticket.assignments | length' "$root/show.json")" = 1 ] && [ "$(jq -r .ticket.ended "$root/show.json")" = null ] \
  || fail "the floor relaunched or ended $zero: $(jq -c '{ended: .ticket.ended, n: (.ticket.assignments | length)}' "$root/show.json")"
in_needs_me "$zero" || fail "needs-me does not list $zero"
ag view needs-me >/dev/null
note "ok: $name exited 0 without a report: a failed report, no relaunch, the Ticket open and in needs-me"

# ---------------------------------------------------------------- 2. exit 1
step "2. FAKE:crash ends with a failed report: exited 1 without a report"
request 'FAKE:crash fall over' fake 'exit crash'
crash=$ticket
until_true "the failed report of $crash" 30 failed_k 1
name=$(jq -r '.bindings[0].name' "$root/show.json")
summary=$(jq -r '.ticket.assignments[-1].report.summary' "$root/show.json")
note "\$ agency ticket show $crash --json   -> report '$summary', verdict $(jq -c '.bindings[0].ended | {verdict, exitCode, reason}' "$root/show.json")"
[ "$summary" = "Worker $name exited 1 without a report." ] || fail "the report of $crash is '$summary'"
[ "$(jq -r '.bindings[0].ended.verdict' "$root/show.json")" = task-failed ] || fail "the verdict of $name is not task-failed"
in_needs_me "$crash" || fail "needs-me does not list $crash"
note "ok: $name exited 1: a failed report (task-failed), the Ticket open and in needs-me"

# ---------------------------------------------------------------- 3. a person's retry, then closure
step "3. a person retries the first Ticket; both are then closed"
ag ticket retry "$zero" --json >/dev/null
ticket=$zero
until_true "the second failed report of $zero" 30 failed_k 2
note "ok: Assignment 2 of $zero ran and ended the same way: $(jq -r '.ticket.assignments[-1].report.summary' "$root/show.json")"
for ticket in "$zero" "$crash"; do
  ag ticket close "$ticket" --reason canceled --json >/dev/null
  ticket_ends stopped
done

note ""
note "evidence: floor $floor_id on core $core_id; exit-0 Ticket $zero, crash Ticket $crash"
drill_done
