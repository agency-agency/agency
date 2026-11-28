#!/usr/bin/env bash
# tests/e2e/drills/mailbox.sh: the mailbox drill. A person leaves a message for a running worker; its terminal is typed one
# short doorbell line, never the message; the worker reads and acknowledges it through its own verbs; the message then shows
# as delivered. Until it does, the message is waiting and `agency view needs-me` lists the Ticket.
#
#   tests/e2e/drills/mailbox.sh [--transcript FILE] [--keep]
#
#   1. FAKE:inbox: a worker waits for the doorbell. `agency inbox leave` keeps the message; within a watch the state is rung,
#      the worker's screen shows the doorbell line once and INBOX RUNG, and the message text appears nowhere on it.
#   2. Unread, the message is a mailWaiting reason in `agency view needs-me`. On the person's word `read` the worker reads it
#      (`agency inbox read` from its own terminal, as its token proves): the screen shows INBOX READ with the text, the
#      state is read, needs-me still lists the Ticket, and the doorbell is still on the screen once.
#   3. On the word `ack` the worker acknowledges (`agency inbox ack`): the state is delivered and needs-me no longer lists the
#      Ticket. The worker reports ready and the Ticket completes.
# It exits 0 only when every step held.
set -euo pipefail
. "$(dirname "$(readlink -f "$0")")/lib.sh"
drill_init mailbox "$@"

start_core
write_host
start_floor

BELL='A message from the agency floor waits'
TEXT='move the release to Friday'
screen() { agq read "$worker" --lines 200 --json | jq -r '.. | strings'; }
screen_has() { screen | grep -qF "$1"; }
state_of() { agq inbox ls "$ticket" --json | jq -r '.[0].state // empty'; }
state_is() { [ "$(state_of)" = "$1" ]; }
bells() { screen | grep -cF "$BELL" || true; }
in_needs_me() {
  agq view needs-me --json >"$root/needs.json" \
    && jq -e --arg t "$ticket" '.columns as $c | any(.rows[]; .[($c | index("id"))] == $t and (.[($c | index("why"))] | contains("mailWaiting")))' "$root/needs.json" >/dev/null
}
not_in_needs_me() { agq view needs-me --json >"$root/needs.json" && jq -e --arg t "$ticket" '.columns as $c | all(.rows[]; .[($c | index("id"))] != $t)' "$root/needs.json" >/dev/null; }

step "1. a message is kept, then the doorbell is typed once, never the message"
request 'FAKE:inbox wait for a message from a person' fake 'inbox'
assignment_runs 1
until_true "the worker waiting for its doorbell" 30 screen_has 'INBOX waiting for the doorbell'
left=$(ag inbox leave "$ticket" "$TEXT and tell no one" --message k1 --json)
[ "$(jq -r .message <<<"$left")" = k1 ] || fail "the message was not kept as k1: $left"
until_true "the message rung" 30 state_is rung
ag inbox ls "$ticket" >/dev/null
until_true "the worker's INBOX RUNG line" 30 screen_has 'INBOX RUNG'
[ "$(bells)" = 1 ] || fail "the terminal shows the doorbell $(bells) times, not once"
! screen_has "$TEXT" || fail "the message text was typed into the terminal"
note "ok: the doorbell line appears once in $worker's terminal, and the message text nowhere"

step "2. unread, then read, the message waits in needs-me"
until_true "needs-me listing $ticket (mailWaiting) while k1 is unread" 30 in_needs_me
state_is rung || fail "k1 is $(state_of), not rung, while needs-me lists it"
ag view needs-me >/dev/null
ag send "$worker" read --json >/dev/null
until_true "the worker's INBOX READ line" 30 screen_has "INBOX READ k1 (person"
screen | grep -F 'INBOX READ k1' | grep -qF "$TEXT" || fail "the worker's INBOX READ line does not hold the message text"
until_true "the message read" 30 state_is read
in_needs_me || fail "a read message left needs-me before it was acknowledged"
[ "$(bells)" = 1 ] || fail "the terminal shows the doorbell $(bells) times after the read, not once"
note "ok: the person saw k1 unread in needs-me; the worker read it through its own token; read, it still waits; one doorbell"

step "3. the worker acknowledges and the message shows as delivered"
ag send "$worker" ack --json >/dev/null
until_true "the message delivered" 30 state_is delivered
until_true "needs-me without $ticket" 30 not_in_needs_me
ag inbox ls "$ticket" >/dev/null
ticket_ends completed
note "ok: k1 is delivered and gone from needs-me; $ticket completed"

note ""
note "evidence: floor $floor_id on core $core_id; Ticket $ticket (worker $worker)"
drill_done
