#!/usr/bin/env bash
# tests/e2e/drills/proof-workflow-merged.sh: proof of line 4 of D. A workflow script whose nodes become Tickets by rule, and a
# node whose Ticket ends merged counts as success and returns its report's summary.
#
#   tests/e2e/drills/proof-workflow-merged.sh [--transcript FILE] [--keep]
#
#   The workflow (tests/e2e/workflow-merged.workflow.js) has three nodes in sequence: a, b, c. The GitHub Source is on, with
#   the stub gh of tests/e2e/drills/stub-gh.sh as its `cli` (nothing reaches the network). Node b runs on the recipe
#   `prgated`: its worker, once the drill opens its gate, runs `agency report ready "<summary>" --pr 7`, so b's Ticket
#   follows pull request 7 and stays open. The drill then flips the stub to merged. The Source's next poll (the row's
#   pollSeconds, 60 at the least) ends b's Ticket `merged`.
#   1. Each node is a Ticket admitted by the run's rule (Mandate basis workflow/run/admission): no candidate, no person.
#   2. b's Ticket is open on pull request 7 after its report, and ends {by: executor, outcome: merged} after the merge.
#   3. b counts as a success: the run goes on to c, whose prompt carries b's summary, and the run completes with b's result
#      equal to the report's summary, which the journal records as b's result.
# It exits 0 only when every step held.
set -euo pipefail
. "$(dirname "$(readlink -f "$0")")/lib.sh"
drill_init proof-workflow-merged "$@"

repository=acme/widgets
stub="$root/gh"
mkdir -p "$stub"
printf '#!/bin/sh\nSTUB_GH_DIR=%q STUB_GH_REPO=%q exec %q "$@"\n' "$stub" "$repository" "$drills/stub-gh.sh" >"$stub/gh"
chmod 0700 "$stub/gh"
: >"$stub/calls"
cat >"$root/github.patch.yml" <<YAML
- id: source-github
  disabled: false
  config:
    repository: $repository
    cli: $stub/gh
YAML
floor_serve_args=(--patch "$root/github.patch.yml")
drill_floor_json=$(jq -n --arg node "$node" --arg worker "$fake_worker" --arg agency "$repo/bin/agency" --arg gated "$drills/gated-agency.sh" --arg gates "$gates" '{
  recipes: {prgated: {harness: "fake", argv: [$node, $worker, "{brief}"], reportsStatus: true,
    env: {AGENCY_BIN: $gated, AGENCY_NODE: $node, DRILL_AGENCY: $agency, DRILL_GATES: $gates, FAKE_WORKER_STEP_MS: "200",
      FAKE_WORKER_REPORT: (["report", "{state}", "{summary}", "--pr", "7"] | tojson)},
    use_when: "a drill whose worker reports a pull request", caveat: "its report waits for the drill to open the Ticket gate"}}}')

start_core
write_host
start_floor
grep -q 'source-github' <(agq tree 2>/dev/null) || fail "agency tree lists no source-github row"
note "ok: the GitHub Source is on for $repository with the stub gh: $(agq status --json | jq -c '[.sources[] | select(.id == "github")]')"

run_json() { agq workflow status "$run" --json >"$root/run.json" && jq -c '(.runs // .) | if type == "array" then .[0] else . end' "$root/run.json"; }
node_ticket() { run_json | jq -r --arg label "$1" '.nodes[] | select(.label == $label) | .ticket_id // empty'; }

step "1. start the workflow; node a becomes a Ticket and completes"
started=$(ag workflow start "$repo/tests/e2e/workflow-merged.workflow.js" --recipe fake --cwd "$floor/cwd" --json)
run=$(jq -r .run_id <<<"$started")
[ -n "$run" ] && [ "$run" != null ] || fail "workflow start gave no run id"
b_has_ticket() { [ -n "$(node_ticket b)" ]; }
until_true "node b's Ticket" 60 b_has_ticket
ticket=$(node_ticket b)
a_ticket=$(node_ticket a)
note "run $run: node a is Ticket $a_ticket, node b is Ticket $ticket"

step "2. node b's worker reports its pull request; the Ticket stays open on it"
assignment_runs 1
branch=$(jq -r '.ticket.execution.name // empty' "$root/show.json")
[ -n "$branch" ] || fail "Ticket $ticket names no execution: $(jq -c '.ticket | keys' "$root/show.json")"
printf 'agent/%s\n' "$branch" >"$stub/ref"
open_gate
follows() { show && jq -e '(.ticket.follows // []) | any(.thread == "github:7")' "$root/show.json" >/dev/null; }
until_true "Ticket $ticket following pull request 7" 40 follows
[ "$(jq -r .ticket.ended "$root/show.json")" = null ] || fail "Ticket $ticket ended before the merge: $(jq -c .ticket.ended "$root/show.json")"
[ "$(jq -r '.ticket.assignments[0].report.summary' "$root/show.json")" = beta-merged-by-pull-request ] || fail "b's report is $(jq -c '.ticket.assignments[0].report' "$root/show.json")"
note "ok: b's report is ready with its summary and Ticket $ticket follows $(jq -c '.ticket.follows' "$root/show.json"), still open"

step "3. the pull request merges; the next poll ends the Ticket merged"
printf 'merged\n' >"$stub/state"
note "stub gh: pull request 7 is merged ($(wc -l <"$stub/calls") calls so far)"
merged_ends() { show && jq -e '.ticket.ended.outcome == "merged"' "$root/show.json" >/dev/null; }
until_true "Ticket $ticket ended merged" 150 merged_ends
note "ok: Ticket $ticket ended $(jq -c .ticket.ended "$root/show.json")"

step "4. a merged node is a success: the run goes on to c and completes with b's summary"
run_settled() { run_json >"$root/runjson" && jq -e '.state != null and .state != "running"' "$root/runjson" >/dev/null; }
until_true "the end of run $run" 90 run_settled
runjson=$(run_json)
[ "$(jq -r .state <<<"$runjson")" = completed ] || fail "run $run ended $(jq -c '{state, error, nodes: [.nodes[] | {label, state}]}' <<<"$runjson")"
nodes=$(jq -c '[.nodes[] | {label, state, ticket_id}]' <<<"$runjson")
[ "$(jq 'length' <<<"$nodes")" = 3 ] || fail "run $run has $(jq length <<<"$nodes") nodes: $nodes"
note "ok: run $run completed; nodes $nodes"
trace=$(agq workflow trace "$run" --json)
printf '%s\n' "$trace" >"$root/trace.json"
jq -e '[.. | objects | select(.type? == "result") | .result | strings | select(. == "beta-merged-by-pull-request")] | length >= 1' <<<"$trace" >/dev/null \
  || fail "the journal has no result equal to b's report summary"
grep -q 'gamma-after-27' <<<"$trace" || fail "node c's reply (it carries the length of b's summary, 27) is not in the journal"
note "ok: the journal records b's result as the report's summary 'beta-merged-by-pull-request', and c, asked after it, answered gamma-after-27"

step "5. every node Ticket was admitted by the run's rule, none by a person or a candidate"
for node_ticket_id in $(jq -r '.[].ticket_id' <<<"$nodes"); do
  mandate=$(agq ticket show "$node_ticket_id" --json | jq -c '.ticket.mandate | {strength, basis: {source: .basis.source, row: .basis.row, via: .basis.via}}')
  jq -e '.basis.source == "workflow" and .basis.row == "run" and .basis.via == "admission"' <<<"$mandate" >/dev/null || fail "node Ticket $node_ticket_id was not admitted by its run: $mandate"
done
note "ok: each of the 3 node Tickets has the Mandate $mandate"
asked=$(agq view recent --limit 500 --json | jq -c '[.rows[] | if type == "array" then {type: .[2], thread: .[4]} else . end | select(.type == "eval.started" and ((.thread // "") | startswith("workflow:") | not)) | .thread]')
[ "$asked" = '[]' ] || fail "an Eval started outside the run: $asked"
note "ok: no Eval started on a Thread outside the run"
for node_ticket_id in $(jq -r '.[].ticket_id' <<<"$nodes"); do
  ticket=$node_ticket_id
  for a in $(agq ticket show "$ticket" --json | jq -r '.bindings[] | .address // empty'); do until_true "the removal of terminal $a" 30 removed "$a"; done
done
note "ok: every node's terminal is gone from the core"

note ""
note "evidence: floor $floor_id on core $core_id; run $run, nodes $nodes"
drill_done
