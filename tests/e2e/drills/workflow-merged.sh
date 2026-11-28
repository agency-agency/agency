#!/usr/bin/env bash
# tests/e2e/drills/workflow-merged.sh: the workflow drill. A workflow script's nodes become Tickets by its run's rule, and a node
# whose Ticket ends merged counts as a success and answers its report's summary.
#
#   tests/e2e/drills/workflow-merged.sh [--transcript FILE] [--keep]
#
#   The workflow (tests/e2e/fixture-merged.workflow.js) runs three nodes in sequence: a, b, c. The GitHub Source is on, with
#   tests/e2e/drills/stub-gh.sh as its `cli`, so nothing reaches the network. Node b runs on the recipe `prgated`: once the
#   drill opens its gate, its worker runs `agency report ready "<summary>" --pr 7`, so b's Ticket follows pull request 7 and
#   stays open. The drill then has the stub answer merged, and the Source's next poll (pollSeconds, 60 at the least) ends b's
#   Ticket `merged`.
#   1. Node a's Ticket completes, and node b's opens.
#   2. b's Ticket follows pull request 7 after its worker's report, and is still open.
#   3. After the merge, b's Ticket ends {by: executor, outcome: merged}.
#   4. b counts as a success: the run goes on to c, whose prompt carries b's answer, and completes; the journal records b's
#      result as the report's summary.
#   5. Every node Ticket was admitted by the run (Mandate basis workflow/run/admission), and no Eval started outside the run.
# It exits 0 only when every step held.
set -euo pipefail
. "$(dirname "$(readlink -f "$0")")/lib.sh"
drill_init workflow-merged "$@"

repository=acme/widgets
stub="$root/gh"
mkdir -p "$stub"
# The floor starts from a cleared environment, so the stub's directory and repository are written into the `gh` it runs.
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
github_ready() { agq status --json | jq -e '.sources | any(.[]; .id == "github" and .state == "ready")' >/dev/null; }
until_true "the GitHub Source ready on the stub gh" 30 github_ready
note "ok: the GitHub Source is on for $repository with the stub gh: $(agq status --json | jq -c '[.sources[] | select(.id == "github")]')"

run_json() { agq workflow status "$run" --json | jq -c '(.runs // .) | if type == "array" then .[0] else . end'; }
node_ticket() { run_json | jq -r --arg label "$1" '.nodes[] | select(.label == $label) | .ticket_id // empty'; }

step "1. start the workflow; node a's Ticket completes and node b's opens"
started=$(ag workflow start "$repo/tests/e2e/fixture-merged.workflow.js" --recipe fake --cwd "$floor/cwd" --json)
run=$(jq -r .run_id <<<"$started")
[ -n "$run" ] && [ "$run" != null ] || fail "workflow start gave no run id"
b_has_ticket() { [ -n "$(node_ticket b)" ]; }
until_true "node b's Ticket" 60 b_has_ticket
ticket=$(node_ticket b)
a_ticket=$(node_ticket a)
[ "$(agq ticket show "$a_ticket" --json | jq -r .ticket.ended.outcome)" = completed ] || fail "node a's Ticket $a_ticket did not complete before b started"
note "ok: run $run: node a's Ticket $a_ticket completed; node b is Ticket $ticket"

step "2. node b's worker reports its pull request; the Ticket stays open on it"
assignment_runs 1
branch=$(jq -r '.ticket.execution.name // empty' "$root/show.json")
[ -n "$branch" ] || fail "Ticket $ticket names no execution: $(jq -c '.ticket | keys' "$root/show.json")"
# The pull request is the worker's when its head branch ends in the Ticket's AGENCY_TICKET_NAME (github-pull.ts).
printf 'agent/%s\n' "$branch" >"$stub/ref"
open_gate
follows() { show && jq -e '(.ticket.follows // []) | any(.thread == "github:7")' "$root/show.json" >/dev/null; }
until_true "Ticket $ticket following pull request 7" 40 follows
[ "$(jq -r .ticket.ended "$root/show.json")" = null ] || fail "Ticket $ticket ended before the merge: $(jq -c .ticket.ended "$root/show.json")"
[ "$(jq -r '.ticket.assignments[0].report.summary' "$root/show.json")" = beta-merged-by-pull-request ] || fail "b's report is $(jq -c '.ticket.assignments[0].report' "$root/show.json")"
note "ok: b's report is ready with its summary, and Ticket $ticket follows $(jq -c '.ticket.follows' "$root/show.json"), still open"

step "3. the pull request merges; the next poll ends the Ticket merged"
printf 'merged\n' >"$stub/state"
note "stub gh: pull request 7 is merged ($(wc -l <"$stub/calls") calls so far)"
merged_ends() { show && jq -e '.ticket.ended.outcome == "merged"' "$root/show.json" >/dev/null; }
until_true "Ticket $ticket ended merged" 150 merged_ends
note "ok: Ticket $ticket ended $(jq -c .ticket.ended "$root/show.json")"

step "4. a merged node is a success: the run goes on to c and completes with b's summary"
run_settled() { run_json >"$root/run.json" && jq -e '.state != null and .state != "running"' "$root/run.json" >/dev/null; }
until_true "the end of run $run" 90 run_settled
[ "$(jq -r .state "$root/run.json")" = completed ] || fail "run $run ended $(jq -c '{state, error, nodes: [.nodes[] | {label, state}]}' "$root/run.json")"
nodes=$(jq -c '[.nodes[] | {label, state, ticket_id}]' "$root/run.json")
[ "$(jq length <<<"$nodes")" = 3 ] || fail "run $run has $(jq length <<<"$nodes") nodes: $nodes"
note "ok: run $run completed; nodes $nodes"
trace=$(agq workflow trace "$run" --json)
printf '%s\n' "$trace" >"$root/trace.json"
jq -e '[.. | objects | select(.type? == "result") | .result | strings | select(. == "beta-merged-by-pull-request")] | length >= 1' <<<"$trace" >/dev/null \
  || fail "the journal has no result equal to b's report summary"
grep -q 'gamma-after-27' <<<"$trace" || fail "node c's reply (it carries the length of b's answer, 27) is not in the journal"
note "ok: the journal records b's result as its report's summary 'beta-merged-by-pull-request', and c, asked after it, answered gamma-after-27"

step "5. every node Ticket was admitted by its run, with no Eval outside the run"
for node_ticket_id in $(jq -r '.[].ticket_id' <<<"$nodes"); do
  mandate=$(agq ticket show "$node_ticket_id" --json | jq -c '.ticket.mandate | {strength, basis: {source: .basis.source, row: .basis.row, via: .basis.via}}')
  jq -e '.basis.source == "workflow" and .basis.row == "run" and .basis.via == "admission"' <<<"$mandate" >/dev/null || fail "node Ticket $node_ticket_id was not admitted by its run: $mandate"
done
note "ok: each of the 3 node Tickets has the Mandate $mandate"
asked=$(agq view recent --limit 500 --json | jq -c '[.rows[] | if type == "array" then {type: .[2], thread: .[4]} else . end | select(.type == "eval.started" and ((.thread // "") | startswith("workflow:") | not)) | .thread]')
[ "$asked" = '[]' ] || fail "an Eval started outside the run: $asked"
note "ok: no Eval started on a Thread outside the run"
run_terminals_gone() { hc ls --all --label "floor.run=$run" | jq -e '.terminals | length == 0' >/dev/null; }
until_true "the removal of the node terminals of run $run" 30 run_terminals_gone
note "ok: every node's terminal is gone from the core"

note ""
note "evidence: floor $floor_id on core $core_id; run $run, nodes $nodes"
drill_done
