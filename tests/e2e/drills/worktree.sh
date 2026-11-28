#!/usr/bin/env bash
# tests/e2e/drills/worktree.sh: the worktree drill (plan item 8). Two Tickets whose recipe asks for `worktree: true` work one
# fixture repository, each worker in a git checkout of its own, made through herdr-core's `machine.exec`.
#
#   tests/e2e/drills/worktree.sh [--transcript FILE] [--keep]
#
#   A. Two Tickets run under the recipe `wt`. Each worker's directory is its own checkout of the fixture repository, on its
#      own branch `agency/<name>`, beside the repository's own checkout (three entries in `git worktree list`); the two differ.
#      The drill commits in the first checkout, as a worker would.
#   B. The floor is killed (SIGKILL) while both workers run, and started again. The boot adopts both (adopted=2), and the
#      checkouts are the same ones: the same three entries.
#   C. Both Tickets end by their workers' own reports. Both checkouts are gone from disk and from git's list; the branches
#      stay, with the commit made in A.
# It exits 0 only when every step held.
set -euo pipefail
. "$(dirname "$(readlink -f "$0")")/lib.sh"
drill_init worktree "$@"

# The fixture repository, and the checkouts' parent: the floor makes them under ${TMPDIR:-/tmp}/agency-worktrees/<repository>,
# the repository's name being this directory's, so one name is this drill's own and its checkouts are cleaned with it.
fixture_name="wt-$(basename "$root")"
fixture="$root/$fixture_name"
checkouts_parent="${TMPDIR:-/tmp}/agency-worktrees/$fixture_name"
trap 'c=$?; rm -rf -- "$checkouts_parent"; (exit $c); drill_finish' EXIT
mkdir -p "$fixture"
gitf() { git -C "$fixture" -c user.email=drill@example.invalid -c user.name=drill "$@"; }
gitf init -q -b main
gitf commit -q --allow-empty -m first

drill_floor_json=$(jq -n --arg node "$node" --arg worker "$fake_worker" --arg gated "$drills/gated-agency.sh" --arg agency "$repo/bin/agency" \
  --arg gates "$gates" --arg cwd "$fixture" '{recipes: {wt: {harness: "fake", argv: [$node, $worker, "{brief}"], reportsStatus: true, cwd: $cwd, worktree: true,
    env: {AGENCY_BIN: $gated, AGENCY_NODE: $node, DRILL_AGENCY: $agency, DRILL_GATES: $gates, FAKE_WORKER_STEP_MS: "200"},
    use_when: "a drill", caveat: "each worker gets a git checkout of its own; its report waits for the drill to open the Ticket gate"}}}')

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
checkouts() { gitf worktree list --porcelain | sed -n 's/^worktree //p' | sort | tr '\n' ' '; }
cwd_of() { agq ticket show "$1" --json | jq -r .binding.cwd; }

# ---------------------------------------------------------------- A. two Tickets, two checkouts
step "A. two Tickets under a recipe with worktree: true each work in a checkout of their own"
request 'FAKE:summary=first checkout done' wt 'worktree one'
one=$ticket
assignment_runs 1
one_cwd=$(cwd_of "$one")
request 'FAKE:summary=second checkout done' wt 'worktree two'
two=$ticket
assignment_runs 1
two_cwd=$(cwd_of "$two")
note "Ticket $one works in $one_cwd, Ticket $two in $two_cwd"
[ "$one_cwd" != "$two_cwd" ] || fail "both Tickets work in $one_cwd"
for t in "$one_cwd" "$two_cwd"; do
  [ "$t" != "$fixture" ] && [ -d "$t" ] || fail "$t is not a checkout of its own"
  [ "$(git -C "$t" rev-parse --show-toplevel)" = "$(readlink -f "$t")" ] || fail "$t is not the top of a checkout"
  [ "$(git -C "$t" rev-parse --path-format=absolute --git-common-dir)" = "$(readlink -f "$fixture/.git")" ] || fail "$t is a checkout of another repository"
  case "$t" in "$HOME"/*) fail "$t is under the home directory" ;; esac
done
[ "$(git -C "$one_cwd" branch --show-current)" != "$(git -C "$two_cwd" branch --show-current)" ] || fail "both checkouts are on one branch"
want="$(printf '%s\n' "$(readlink -f "$fixture")" "$(readlink -f "$one_cwd")" "$(readlink -f "$two_cwd")" | sort | tr '\n' ' ')"
[ "$(checkouts)" = "$want" ] || fail "git lists $(checkouts), not $want"
note "ok: three checkouts: the repository's own and one per Ticket, on $(git -C "$one_cwd" branch --show-current) and $(git -C "$two_cwd" branch --show-current)"
one_branch=$(git -C "$one_cwd" branch --show-current)
echo work >"$one_cwd/work.txt"
git -C "$one_cwd" add work.txt
git -C "$one_cwd" -c user.email=drill@example.invalid -c user.name=drill commit -q -m 'work of the first Ticket'
[ ! -e "$two_cwd/work.txt" ] || fail "the first Ticket's file shows in the second checkout"
note "ok: a commit in the first checkout is on $one_branch and absent from the second"

# ---------------------------------------------------------------- B. a floor restart between
step "B. SIGKILL the floor while both workers run; the next boot adopts them in the same checkouts"
until_true "agency ps showing two workers" 20 bash -c "agq() { env -i PATH=\"$PATH\" HOME=\"$floor/home\" XDG_RUNTIME_DIR=\"$XDG_RUNTIME_DIR\" \"$repo/bin/agency\" \"\$@\"; }; [ \"\$(agq ps --json | jq 'length')\" = 2 ]"
kill_floor
[ "$(checkouts)" = "$want" ] || fail "the checkouts changed while no floor ran: $(checkouts)"
start_floor
boot_line=$(grep 'orchestrator boot adopted=' "$floor_log" | tail -1 | sed 's/^.*orchestrator //')
note "floor log: $boot_line"
[[ "$boot_line" == "boot adopted=2 relaunched=0 cut=0 "* ]] || fail "the second boot did not adopt both workers: $boot_line"
[ "$(cwd_of "$one")" = "$one_cwd" ] && [ "$(cwd_of "$two")" = "$two_cwd" ] || fail "a worker's directory changed across the restart"
[ "$(checkouts)" = "$want" ] || fail "the checkouts changed across the restart: $(checkouts)"
note "ok: both workers adopted in their own checkouts; the three entries are the same"

# ---------------------------------------------------------------- C. both Tickets end
step "C. both Tickets end by their workers' own reports; both checkouts are gone, the branches stay"
open_gate "$one"
open_gate "$two"
ticket=$one; ticket_ends completed
ticket=$two; ticket_ends completed
gone() { [ ! -e "$one_cwd" ] && [ ! -e "$two_cwd" ] && [ "$(checkouts)" = "$(readlink -f "$fixture") " ]; }
until_true "both checkouts removed" 30 gone
note "ok: git lists only $(checkouts); $one_cwd and $two_cwd are gone from disk"
gitf rev-parse --verify --quiet "refs/heads/$one_branch" >/dev/null || fail "branch $one_branch is gone"
[ "$(gitf log --format=%s "$one_branch" | head -1)" = 'work of the first Ticket' ] || fail "the commit of the first Ticket is not on $one_branch"
note "ok: branch $one_branch still holds the first Ticket's commit"

note ""
note "evidence: floor $floor_id on core $core_id; Tickets $one and $two; fixture $fixture"
drill_done
