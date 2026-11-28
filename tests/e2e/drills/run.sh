#!/usr/bin/env bash
# tests/e2e/drills/run.sh: run the drills one after another, each in its own ~/.local/bin/runtime-test with the host
# checks around it (plan P2 F22).
#
#   tests/e2e/drills/run.sh [--transcripts DIR] [DRILL...]
#
#   DRILL is one of: cut closure restart clean-restart standing worktree fence exit blocked silence scheduled mailbox workflow-merged
#   workflow-hold (default: all, in that order, as drills.spec.ts lists them).
#   --transcripts DIR  write each drill's transcript to DIR/drill-<name>-<HHMM>.txt, and its floor log beside it.
# It prints one line per drill and exits 0 only when every drill exited 0.
set -euo pipefail
here=$(cd "$(dirname "$(readlink -f "$0")")" && pwd)
all=(cut closure restart clean-restart standing worktree fence exit blocked silence scheduled mailbox workflow-merged workflow-hold)
dir=''
names=()
while [ "$#" -gt 0 ]; do
  case "$1" in
    --transcripts) dir="$2"; shift 2 ;;
    -h|--help) sed -n '2,10p' "$0"; exit 0 ;;
    *) names+=("$1"); shift ;;
  esac
done
[ "${#names[@]}" -gt 0 ] || names=("${all[@]}")
failed=()
for name in "${names[@]}"; do
  [ -x "$here/$name.sh" ] || { echo "run: no drill $name (drills: ${all[*]})" >&2; exit 2; }
  args=()
  if [ -n "$dir" ]; then args=(--transcript "$dir/drill-$name-$(date +%H%M).txt"); fi
  start=$SECONDS
  set +e
  "$here/$name.sh" "${args[@]}" 2>"${TMPDIR:-/tmp}/drill-$name.$$.err"
  code=$?
  set -e
  if [ "$code" = 0 ]; then echo "drill $name: ok in $((SECONDS - start)) s${args[1]:+ -> ${args[1]}}"; else
    echo "drill $name: FAILED (exit $code) in $((SECONDS - start)) s${args[1]:+ -> ${args[1]}}"
    grep -m3 '^FAIL\|^LEAK\|^CHANGED' "${TMPDIR:-/tmp}/drill-$name.$$.err" | sed 's/^/  /'
    failed+=("$name")
  fi
  rm -f "${TMPDIR:-/tmp}/drill-$name.$$.err"
done
if [ "${#failed[@]}" -gt 0 ]; then echo "drills failed: ${failed[*]}"; exit 1; fi
echo "drills ok: ${names[*]}"
