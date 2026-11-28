#!/usr/bin/env bash
# tests/e2e/drills/standing.sh: the standing-worker drill (plan item 9). A person brings a worker up once, by name; the floor
# hands it Tickets instead of launching a fresh terminal.
#
#   tests/e2e/drills/standing.sh [--transcript FILE] [--keep]
#
#   A. `agency up --fresh` starts the standing worker `helper` (recipe `serve`, which takesTickets). Nothing else runs. The
#      recipe names one directory, so its Tickets run where `helper` runs (a Ticket with a directory of its own gets its own terminal).
#   B. A Ticket under recipe `serve` runs in that same terminal (same address, same pid, named `helper`), its worker reports
#      through its own `agency report`, and the Ticket completes. The terminal is not stopped or removed: it is `helper` again.
#   C. A second Ticket runs in that same terminal too. The core held exactly one terminal throughout.
#   D. `agency down` stops what the floor started: the standing worker.
# It exits 0 only when every step held.
set -euo pipefail
. "$(dirname "$(readlink -f "$0")")/lib.sh"
drill_init standing "$@"

drill_floor_json=$(jq -n --arg node "$(readlink -f "$(command -v node)")" --arg worker "$(cd "$(dirname "$(readlink -f "$0")")/../../.." && pwd)/packages/testkit/src/fake-worker.mjs" \
  --arg agency "$(cd "$(dirname "$(readlink -f "$0")")/../../.." && pwd)/bin/agency" --arg cwd "$floor/cwd" '{
  recipes: {serve: {harness: "fake", argv: [$node, $worker, "{brief}"], reportsStatus: true, cwd: $cwd,
    env: {AGENCY_BIN: $agency, AGENCY_NODE: $node, FAKE_WORKER_STEP_MS: "300", FAKE_WORKER_MODE: "serve"},
    use_when: "a drill", caveat: "a standing worker: it reports each Ticket the floor types into it"}},
  standing: [{name: "helper", recipe: "serve", takesTickets: true}]}')

start_core
write_host
start_floor

count() { hc ls --all | jq '.terminals | length'; }
on_helper() { # K: the Ticket's K-th Assignment is bound to the standing terminal (it may have reported already)
  show && jq -e --arg a "$helper_address" --argjson k "$1" '(.ticket.assignments | length) == $k and .binding.address == $a and .binding.name == "helper"' "$root/show.json" >/dev/null
}
ends_in_place() { # the Ticket completed and its terminal is still there, with the standing worker's labels only
  local outcome=$1
  until_true "the end of Ticket $ticket" 60 ended
  [ "$(jq -r .ticket.ended.outcome "$root/show.json")" = "$outcome" ] || fail "Ticket $ticket ended $(jq -c .ticket.ended "$root/show.json"), not $outcome"
  note "\$ agency ticket show $ticket --json   -> ended $(jq -c .ticket.ended "$root/show.json"), report $(jq -c '(.ticket.assignments[-1].report // {}) | {state, summary}' "$root/show.json")"
}
given_back() { # live, with its own labels again: the Assignment's are gone, its own (floor.recipe included) are back
  hc get "$helper_address" >"$root/helper.json" && jq -e '.state == "live" and (.labels["floor.assignment"] == null) and (.labels["floor.ticket"] == null)
    and .labels["floor.worker"] == "helper" and .labels["floor.recipe"] == "serve"' "$root/helper.json" >/dev/null
}

# ---------------------------------------------------------------- A. up
step "A. agency up --fresh brings the standing worker up once"
up=$(ag up --fresh --json)
[ "$(jq -r '.[0].worker + " " + .[0].action' <<<"$up")" = "helper launched" ] || fail "up did not launch helper: $(jq -c . <<<"$up")"
helper_address=$(jq -r '.[0].address' <<<"$up")
helper_pid=$(hc get "$helper_address" | jq -r .pid)
[ "$(count)" = 1 ] || fail "the core holds $(count) terminals, not 1"
note "ok: helper runs at $helper_address (pid $helper_pid); the core holds 1 terminal"

# ---------------------------------------------------------------- B. a first Ticket
step "B. a Ticket is handed to the standing worker, not to a new terminal"
request 'FAKE:summary=the standing worker did the first' serve 'standing one'
first=$ticket
until_true "Ticket $first bound to $helper_address" 30 on_helper 1
note "ok: Assignment 1 of $first ran in $helper_address as $(jq -r .binding.name "$root/show.json")"
ends_in_place completed
[ "$(jq -r '.ticket.assignments[-1].report.summary' "$root/show.json")" = 'the standing worker did the first' ] || fail "the report is not the worker's own"
until_true "$helper_address given back to helper" 30 given_back
[ "$(jq -r .pid "$root/helper.json")" = "$helper_pid" ] || fail "helper's program changed: pid $(jq -r .pid "$root/helper.json"), not $helper_pid"
stopped_k() { show && [ "$(jq -r '.bindings[0].ended.verdict // "none"' "$root/show.json")" = stopped ]; }
until_true "the verdict of Assignment 1 (stopped)" 30 stopped_k
note "ok: Ticket $first completed; $helper_address is live (pid $helper_pid), labelled floor.worker=helper with no Assignment"

# ---------------------------------------------------------------- C. a second Ticket
step "C. a second Ticket runs in the same terminal"
request 'FAKE:summary=the standing worker did the second' serve 'standing two'
second=$ticket
[ "$second" != "$first" ] || fail "no second Ticket"
until_true "Ticket $second bound to $helper_address" 30 on_helper 1
ends_in_place completed
[ "$(jq -r '.ticket.assignments[-1].report.summary' "$root/show.json")" = 'the standing worker did the second' ] || fail "the second report is not the worker's own"
until_true "$helper_address given back to helper" 30 given_back
[ "$(count)" = 1 ] || fail "the core holds $(count) terminals after two Tickets"
[ "$(jq -r .pid "$root/helper.json")" = "$helper_pid" ] || fail "helper's program changed between the Tickets"
note "ok: Tickets $first and $second both ran in $helper_address; the core held 1 terminal throughout, pid $helper_pid"

# ---------------------------------------------------------------- D. down
step "D. agency down stops the standing worker"
down=$(ag down --reason "the drill is over" --json)
[ "$(jq -r '.[0].action' <<<"$down")" = stopped ] || fail "down: $(jq -c . <<<"$down")"
note "ok: $(jq -c '.[0] | {worker, action}' <<<"$down")"

note ""
note "evidence: floor $floor_id on core $core_id; Tickets $first and $second in $helper_address"
drill_done
