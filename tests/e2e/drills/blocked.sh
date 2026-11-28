#!/usr/bin/env bash
# tests/e2e/drills/blocked.sh: the blocked drill (plan P2 F22). A worker blocked on a question for a person is shown, never
# typed into by a guarded send, and never killed.
#
#   tests/e2e/drills/blocked.sh [--transcript FILE] [--keep]
#
#   1. FAKE:blocked: the worker asks "proceed? (yes/no)". `agency ps` shows it blocked; `agency view needs-me` lists the
#      Ticket (why: blocked).
#   2. `agency send <worker> yes` exits 9 (blocked) and types nothing; after more than one watch period the terminal is
#      still live and its Assignment still running.
#   3. The person answers with `agency send <worker> yes --force`; the worker reports ready with the answer, and the
#      Ticket completes.
# It exits 0 only when every step held.
set -euo pipefail
. "$(dirname "$(readlink -f "$0")")/lib.sh"
drill_init blocked "$@"

start_core
write_host
start_floor

step "1. FAKE:blocked shows in ps and needs-me"
request 'FAKE:blocked ask a person before going on' fake 'blocked ask'
assignment_runs 1
blocked_ps() { agq ps --json >"$root/ps.json" && jq -e --arg w "$worker" 'any(.[]; .worker == $w and .hc.status == "blocked")' "$root/ps.json" >/dev/null; }
until_true "agency ps showing $worker blocked" 30 blocked_ps
note "\$ agency ps --json   -> $(jq -c --arg w "$worker" '.[] | select(.worker == $w) | {worker, state, hc}' "$root/ps.json")"
needs_blocked() {
  agq view needs-me --json >"$root/needs.json" \
    && jq -e --arg t "$ticket" '.columns as $c | any(.rows[]; .[($c | index("id"))] == $t and (.[($c | index("why"))] | contains("blocked")))' "$root/needs.json" >/dev/null
}
until_true "needs-me listing $ticket as blocked" 30 needs_blocked
ag view needs-me >/dev/null
note "ok: $worker is blocked on its question; needs-me lists Ticket $ticket (why: blocked)"

step "2. a guarded send exits 9 and the worker is not killed"
code=$(exit_of send "$worker" yes --json)
[ "$code" = 9 ] || fail "agency send to the blocked worker exited $code, not 9"
sleep 3   # more than one watchSeconds (2)
note "\$ hc get $address   -> $(hc get "$address" | jq -c '{state, status: .status.state, turn}')"
[ "$(hc get "$address" | jq -r .state)" = live ] || fail "the blocked worker's terminal is not live"
show
[ "$(jq -r .binding.state "$root/show.json")" = running ] && [ "$(jq -r .ticket.ended "$root/show.json")" = null ] || fail "the blocked worker was settled"
agq read "$worker" --lines 40 --json | jq -r '.. | strings' | grep -q 'QUESTION proceed' || fail "the worker's screen does not show its question"
! agq read "$worker" --lines 40 --json | jq -r '.. | strings' | grep -q 'answer: yes' || fail "the refused send was typed"
note "ok: agency send exits 9, nothing was typed, the terminal is live and Assignment 1 still runs"

step "3. a person's forced answer lets the worker finish"
ag send "$worker" yes --force --json >/dev/null
ticket_ends completed
summary=$(jq -r '.ticket.assignments[-1].report.summary' "$root/show.json")
[[ "$summary" == *"(answer: yes)" ]] || fail "the report does not carry the answer: $summary"
note "ok: the worker took the person's answer and reported '$summary'"

note ""
note "evidence: floor $floor_id on core $core_id; blocked Ticket $ticket (worker $worker)"
drill_done
