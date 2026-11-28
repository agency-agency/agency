# Gaps found by the hub wire abuse cases (Y18), for the approvals owner (C5)

1. **Fixed in T7b: each launch remembers the nonces it took (NONCES_MAX) and refuses a line it has seen.** ~~A replayed sealed request is held again~~ (`wire-abuse.spec.ts`, "holds a sealed request once: the same line
   sent again, after the first was released, is refused", an `it.fails`). The hub checks a request's launch, nonce
   shape and seal, but keeps no record of the nonces it has taken. A request line sent again, whole, after the first
   was released (its hook ended), makes a second card with the same command. The decision on it reaches only the
   connection that sent the replay, not the agent, so an Allow does not run anything; the cost is a phantom card on
   the page. The socket is a 0600 socket in a 0700 folder, so only the same user can read or replay a line.
   Fix: keep the nonces of the requests each launch took (bounded, like `LAUNCHES_MAX`) and refuse a nonce seen before.

Every other abuse case holds: a malformed line (5 forms), a line over LINE_MAX (with and without its newline), a wrong
or stale launch hash, a line sealed to the answer side, a tampered or cut seal and a seal under another nonce, a
connection closed mid-line, a held request whose connection closes, and a second request on one connection. Each
leaves no held card, crashes nothing, and leaves the hub answering the next genuine request through the relay.

The settingsFile port (`ovis-port/`) found no gap.
