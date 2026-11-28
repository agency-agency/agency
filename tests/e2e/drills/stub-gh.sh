#!/bin/sh
# tests/e2e/drills/stub-gh.sh: the `gh` of the floor's GitHub Source in a drill (the source row's `cli`). It answers from files in
# $STUB_GH_DIR and from nothing else, so no call reaches the network:
#   `api user`                     the account, agent-bot
#   `api repos/<repo>/pulls/7`     pull request 7, by agent-bot from the branch named in $STUB_GH_DIR/ref (the drill writes it once
#                                  it knows the Ticket's branch name), open until $STUB_GH_DIR/state holds `merged`
#   `api ... --include`            a listing with the headers `gh` prints, and no items
#   `api ... --paginate --slurp`   one page with no items
#   `api .../check-runs`           no check runs
# Every call is appended to $STUB_GH_DIR/calls.
set -eu
dir="${STUB_GH_DIR:?}"
repo="${STUB_GH_REPO:?}"
printf '%s\n' "$*" >>"$dir/calls"
[ "$1" = api ] || { echo "stub-gh: only api is answered" >&2; exit 1; }
path="$2"
case "$path" in
  user) printf '{"login":"agent-bot"}\n'; exit 0 ;;
  "repos/$repo/pulls/7")
    ref=$(cat "$dir/ref" 2>/dev/null || echo unknown)
    state=$(cat "$dir/state" 2>/dev/null || echo open)
    if [ "$state" = merged ]; then merged=true status=closed extra='"merged_at":"2026-11-28T02:00:00Z",'; else merged=false status=open extra=''; fi
    printf '{"number":7,"title":"The drill pull request","state":"%s","merged":%s,%s"html_url":"https://github.com/%s/pull/7","user":{"login":"agent-bot"},"head":{"sha":"abc123","ref":"%s","repo":{"full_name":"%s"}}}\n' \
      "$status" "$merged" "$extra" "$repo" "$ref" "$repo"
    exit 0 ;;
  */check-runs*) printf '{"check_runs":[]}\n'; exit 0 ;;
esac
for arg in "$@"; do
  case "$arg" in
    --include) printf 'HTTP/2.0 200 OK\r\nX-Poll-Interval: 60\r\n\r\n[]'; exit 0 ;;
    --slurp) printf '[[]]\n'; exit 0 ;;
  esac
done
printf '{}\n'
