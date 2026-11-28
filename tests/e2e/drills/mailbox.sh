#!/usr/bin/env bash
# tests/e2e/drills/mailbox.sh: the mailbox drill. A person leaves a message for a running worker; its terminal is typed one
# short doorbell line, never the message; the worker reads and acknowledges it through its own verbs; the message then shows
# as delivered. Until it does, the message is waiting and `agency view needs-me` lists the Ticket.
#
#   tests/e2e/drills/mailbox.sh [--transcript FILE] [--keep]
#
#   1. FAKE:inbox: a worker waits for the doorbell. `agency inbox leave` keeps the message (state queued); within a watch
#      the state is rung, the terminal shows the doorbell line once and the message text only where the worker printed it after reading.
#   2. `agency view needs-me` lists the Ticket (why: mailWaiting). The worker reads it (`agency inbox read` from its own
#      terminal, as its token proves): the screen shows INBOX READ with the text and the state is read, still in needs-me.
#   3. The person sends the worker one line; it acknowledges (`agency inbox ack`): the state is delivered and needs-me no
#      longer lists the Ticket. The worker reports ready and the Ticket completes. The doorbell was typed once throughout.
# It exits 0 only when every step held.
set -euo pipefail
. "$(dirname "$(readlink -f "$0")")/lib.sh"
drill_init mailbox "$@"

start_core
write_host
start_floor

BELL='A message from the agency floor waits'
screen() { agq read "$worker" --lines 200 --json | jq -r '.. | strings'; }
state_of() { agq inbox ls "$ticket" --json | jq -r '.[0].state // empty'; }
state_is() { [ "$(state_of)" = "$1" ]; }
in_needs_me() {
  agq view needs-me --json >"$root/needs.json" \
    && jq -e --arg t "$ticket" '.columns as $c | any(.rows[]; .[($c | index("id"))] == $t and (.[($c | index("why"))] | contains("mailWaiting")))' "$root/needs.json" >/dev/null
}
not_in_needs_me() { agq view needs-me --json >"$root/needs.json" && jq -e --arg t "$ticket" '.columns as $c | all(.rows[]; .[($c | index("id"))] != $t)' "$root/needs.json" >/dev/null; }

step "1. a message is kept, then the doorbell is typed once"
request 'FAKE:inbox wait for a message from a person' fake 'inbox'
assignment_runs 1
screen_has_wait() { screen | grep -q 'INBOX waiting for the doorbell'; }
until_true "the worker waiting for its doorbell" 30 screen_has_wait
left=$(ag inbox leave "$ticket" 'move the release to Friday and tell no one' --message k1 --json)
[ "$(jq -r .message <<<"$left")" = k1 ] || fail "the message was not kept as k1: $left"
rung_or_read() { local s; s=$(state_of); [ "$s" = rung ] || [ "$s" = read ]; }
until_true "the message rung" 30 rung_or_read
bells=$(screen | grep -c "$BELL" || true)
[ "$bells" = 1 ] || fail "the terminal shows the doorbell $bells times, not once"
typed=$(screen | grep 'move the release to Friday' | grep -vc '^INBOX READ' || true)
[ "$typed" = 0 ] || fail "the message text was typed into the terminal ($typed lines besides the worker's own INBOX READ)"
note "ok: the doorbell line appears once in $worker's terminal; the message text is there only as the worker's own INBOX READ"

step "2. unread, then read, the message waits in needs-me"
until_true "needs-me listing $ticket (mailWaiting)" 30 in_needs_me
ag view needs-me >/dev/null
read_shown() { screen | grep -q 'INBOX READ k1 (person.*move the release to Friday'; }
until_true "the worker's INBOX READ line" 30 read_shown
until_true "the message read" 30 state_is read
in_needs_me || fail "a read message left needs-me before it was acknowledged"
note "ok: the worker read k1 through its own token; the person still sees it waiting"

step "3. the worker acknowledges and the message shows as delivered"
ag send "$worker" go --json >/dev/null
until_true "the message delivered" 30 state_is delivered
until_true "needs-me without $ticket" 30 not_in_needs_me
ag inbox ls "$ticket" >/dev/null
ticket_ends completed
note "ok: k1 is delivered and gone from needs-me; $ticket completed"

note ""
note "evidence: floor $floor_id on core $core_id; Ticket $ticket (worker $worker)"
drill_done
