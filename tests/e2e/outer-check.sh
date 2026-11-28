# shellcheck shell=bash
# tests/e2e/outer-check.sh: the outer check every end-to-end script and drill runs around ~/.local/bin/runtime-test, once.
# A script sources it by its exact path (never by a text range), after it has set MARK, uid, root and its note/fail/oneline helpers:
#
#   . "$here/outer-check.sh"
#   outer_before NAME          record the live user units, the real /run/user entries and the live floor's pid; refuse to go on
#                              if the units cannot be read (the root is removed first)
#   …run the steps inside runtime-test…
#   outer_after                sets bad=1 when a process of the test tree is left, the live units or the real entries changed
#
# The real agency-floor/ entries belong to the live floor (factory-floor.service): its manager may restart it during a run, which
# makes a new socket there. That alone is not a change when the herdr-core entries are identical and the new main pid listens on it.

# The host pids of this user whose environment carries the test tree's marker $1.
marked() {
  local d pid
  for d in /proc/[0-9]*; do
    [ -O "$d" ] || continue
    pid=${d#/proc/}
    [ "$pid" = "$$" ] && continue
    if { tr '\0' '\n' <"$d/environ"; } 2>/dev/null | grep -qxF "$MARK=$1"; then echo "$pid"; fi
  done
}

# A failure of `units` is the caller's: an unreadable list is not an empty one.
outer_units() { systemctl --user list-units 'hc-*' 'dshd*' 'herdr*' --all --no-legend --plain --no-pager 2>&1; }
outer_entries() { find "/run/user/$uid/herdr-core" "/run/user/$uid/agency-floor" -maxdepth 1 -printf '%p %y %i %T@\n' 2>/dev/null | sort || true; }
outer_live_floor() { systemctl --user show factory-floor.service -p InvocationID -p MainPID 2>/dev/null | sort | paste -sd' ' || true; }
# Whether the live floor's own process (MainPID $1) listens on the real control socket.
outer_live_listens() { [ "${1:-0}" != 0 ] && ss -xlpn 2>/dev/null | grep -F " /run/user/$uid/agency-floor/floor.sock " | grep -qF "pid=$1,"; }

outer_before() {
  outer_name=$1
  units_before=$(outer_units) || { rmdir -- "$root"; fail "cannot read the live user units, so 'unchanged' cannot be checked: $(oneline "$units_before")"; }
  entries_before=$(outer_entries)
  live_before=$(outer_live_floor)
  note "$outer_name: live user units before (hc-*, dshd*, herdr*):"
  note "$(printf '%s\n' "$units_before" | sed 's/^/  /')"
  note "$outer_name: entries of the real /run/user/$uid/{herdr-core,agency-floor} before:"
  note "$(printf '%s\n' "$entries_before" | sed 's/^/  /')"
}

outer_after() {
  local left units_after units_read=1 entries_after live_after live_pid
  left=$(marked "$root" | tr '\n' ' ')
  units_after=$(outer_units) || units_read=0
  entries_after=$(outer_entries)
  live_after=$(outer_live_floor)
  live_pid=$(sed -n 's/.*MainPID=\([0-9]*\).*/\1/p' <<<"$live_after")
  bad=0
  if [ -n "$left" ]; then note "LEAK: processes of the test tree still run on the host: $left"; bad=1; else note "ok: no process on the host carries $MARK=$root"; fi
  if [ "$units_read" = 0 ]; then note "FAIL: cannot read the live user units, so 'unchanged' cannot be checked after the run: $(oneline "$units_after")"; bad=1
  elif [ "$units_after" = "$units_before" ]; then note "ok: the live user units are identical before and after"; else
    note "CHANGED: the live user units differ:"; note "$(diff <(printf '%s\n' "$units_before") <(printf '%s\n' "$units_after") || true)"; bad=1; fi
  if [ "$entries_after" = "$entries_before" ]; then note "ok: the real /run/user/$uid/{herdr-core,agency-floor} entries are identical before and after"
  elif [ "$(grep -v "^/run/user/$uid/agency-floor" <<<"$entries_after")" = "$(grep -v "^/run/user/$uid/agency-floor" <<<"$entries_before")" ] \
    && [ "$live_after" != "$live_before" ] && outer_live_listens "$live_pid"; then
    note "ok: the real /run/user/$uid/herdr-core entries are identical; agency-floor/ changed because its manager restarted the live floor"
    note "  during the run ($live_before -> $live_after), whose MainPID $live_pid listens on the new socket:"
    note "$(diff <(printf '%s\n' "$entries_before") <(printf '%s\n' "$entries_after") | sed 's/^/  /' || true)"
  else
    note "CHANGED: the real /run/user/$uid entries differ:"; note "$(diff <(printf '%s\n' "$entries_before") <(printf '%s\n' "$entries_after") || true)"; bad=1; fi
}
