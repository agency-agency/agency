#!/bin/sh
# tests/e2e/drills/gated-agency.sh: the `agency` a drill's `gated` recipe gives the testkit fake worker (AGENCY_BIN). It
# waits until the drill opens its Ticket's gate (the file $DRILL_GATES/$AGENCY_TICKET), then runs the real agency
# ($DRILL_AGENCY) with the same arguments. So the worker shows `working` and holds its report until the drill lets it go.
set -eu
gate="${DRILL_GATES:?}/${AGENCY_TICKET:?}"
while [ ! -e "$gate" ]; do sleep 0.2; done
exec "${DRILL_AGENCY:?}" "$@"
