#!/usr/bin/env bash
# tests/e2e/drills/silence.sh: the silence drill (plan P2 F22). A worker that rests without reporting is reminded at most
# idleNudgeMax times, then waits for its person; the floor never ends its Ticket for it.
#
#   tests/e2e/drills/silence.sh [--transcript FILE] [--keep]
#
#   With executor.idleNudgeSeconds 10 (the schema's least) and idleNudgeMax 2: a FAKE:silent worker gets two reminders
#   (the binding's nudges reach 2), then `agency view needs-me` lists the Ticket
#   (why: nudgesExhausted); no third reminder follows, the Ticket stays open and its terminal live. A person then closes
#   it `canceled`.
# It exits 0 only when every step held.
set -euo pipefail
. "$(dirname "$(readlink -f "$0")")/lib.sh"
drill_init silence "$@"
drill_floor_json='{"executor": {"idleNudgeSeconds": 10, "idleNudgeMax": 2}}'

start_core
write_host
start_floor

step "a silent worker gets idleNudgeMax reminders, then waits in needs-me"
request 'FAKE:silent rest without a report' fake 'silence'
assignment_runs 1
nudged() { show && jq -e '(.binding.nudges // 0) >= 2' "$root/show.json" >/dev/null; }
until_true "two reminders to $worker" 60 nudged
note "\$ agency ticket show $ticket --json   -> binding $(jq -c '.binding | {name, state, lastStatus, nudges, idleSince}' "$root/show.json")"
needs_nudged() {
  agq view needs-me --json >"$root/needs.json" \
    && jq -e --arg t "$ticket" '.columns as $c | any(.rows[]; .[($c | index("id"))] == $t and (.[($c | index("why"))] | contains("nudgesExhausted")))' "$root/needs.json" >/dev/null
}
until_true "needs-me listing $ticket (nudgesExhausted)" 30 needs_nudged
ag view needs-me >/dev/null
grep -q "worker $worker needs its person" "$floor_log" || fail "the floor's log does not say $worker needs its person"
note "ok: needs-me lists $ticket (why nudgesExhausted); the floor's log: $(grep -m1 "worker $worker needs its person" "$floor_log" | sed 's/^.*orchestrator //')"
sleep 12   # more than idleNudgeSeconds: a third reminder would come now
show
[ "$(jq -r .binding.nudges "$root/show.json")" = 2 ] || fail "a third reminder went out: nudges $(jq -r .binding.nudges "$root/show.json")"
[ "$(jq -r .ticket.ended "$root/show.json")" = null ] && [ "$(jq -r .binding.state "$root/show.json")" = running ] || fail "the floor ended the silent Ticket"
[ "$(hc get "$address" | jq -r .state)" = live ] || fail "the silent worker's terminal is not live"
note "ok: no third reminder; the Ticket is open and $worker still runs at $address"
ag ticket close "$ticket" --reason canceled --json >/dev/null
ticket_ends stopped

note ""
note "evidence: floor $floor_id on core $core_id; silent Ticket $ticket (worker $worker)"
drill_done
