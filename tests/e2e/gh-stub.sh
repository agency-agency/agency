#!/bin/sh
# tests/e2e/gh-stub.sh: a stand-in for `gh` that never reaches the network, for the pull-request path of tests/e2e/proof.sh,
# tests/e2e/drills/workflow-merged.sh and scripts/demo --walk. Copy it into a folder of its own as `gh` and name that copy as the GitHub Source's `cli`: it keeps
# what GitHub would hold beside itself, one pull-<number>.json per pull request, and appends every call to calls.log.
#
#   gh api <path> [flags]                 what the GitHub Source asks: the account (agent-bot), a pull request from its file
#                                         (404 while there is none, as GitHub answers), no notifications, no checks, no comments
#   gh stub-pull <n> open <ref> <owner/name>
#                                         GitHub's side of a worker's pull request: <n> is open in the repository, by agent-bot,
#                                         on the branch <ref>
#   gh stub-pull <n> merged               pull request <n> (opened as above) is merged
set -eu
dir=$(dirname "$0")
case "${1:-}" in
  api)
    echo "$*" >>"$dir/calls.log"
    pull=$(expr "${2:-}" : 'repos/[^/]*/[^/]*/pulls/\([0-9][0-9]*\)$' || true)
    if [ -n "$pull" ]; then
      [ -s "$dir/pull-$pull.json" ] || { echo 'gh: Not Found (HTTP 404)' >&2; exit 1; }
      cat "$dir/pull-$pull.json"
      exit 0
    fi
    case "${2:-}" in
      user) echo '{"login":"agent-bot"}' ;;
      repos/*/notifications*) printf 'HTTP/2.0 200 OK\r\nX-Poll-Interval: 60\r\n\r\n[]\n' ;;
      *check-runs*) echo '[{"check_runs":[]}]' ;;
      *) case " $* " in *" --slurp "*) echo '[[]]' ;; *) echo '{}' ;; esac ;;
    esac ;;
  stub-pull)
    number=${2:?usage: gh stub-pull <n> open <ref> <owner/name> | gh stub-pull <n> merged}
    file="$dir/pull-$number.json" at=$(date -u +%FT%TZ)
    case "${3:-}" in
      open)
        jq -n --argjson number "$number" --arg ref "${4:?the branch}" --arg repo "${5:?the repository}" --arg at "$at" '{
          number: $number, title: "Pull request \($number)", state: "open", merged: false, body: "", created_at: $at,
          html_url: "https://example.invalid/\($repo)/pull/\($number)", user: {login: "agent-bot", type: "User"},
          head: {sha: "0000000000000000000000000000000000000000", ref: $ref, repo: {full_name: $repo}}}' >"$file.new" ;;
      merged)
        [ -s "$file" ] || { echo "gh stub: pull request $number is not open: gh stub-pull $number open … first" >&2; exit 1; }
        jq --arg at "$at" '.state = "closed" | .merged = true | .merged_at = $at | .closed_at = $at' "$file" >"$file.new" ;;
      *) echo "gh stub: stub-pull $number open|merged, not '${3:-}'" >&2; exit 2 ;;
    esac
    # One rename, so the floor never reads half a file.
    mv "$file.new" "$file" ;;
  *) echo "gh stub: only api calls: $*" >&2; exit 1 ;;
esac
