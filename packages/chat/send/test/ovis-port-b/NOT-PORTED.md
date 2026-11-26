# Ovis send cases not ported (Y11)

Donor: devswha/ovis @741a7f1d, `server/core/`. Each line names the donor file and case, then the reason.

## card-wait-send.test.ts

- (all four cases ported; the fourth with the opposite assertion: factory-floor holds a send to a blocked worker and never passes `force`)

## claude-draft-send.test.ts

- "Send it refuses without writes when the named draft became %j" : Ovis's named-draft confirmation flow; hc keeps a person's draft itself (it pastes only after they send or clear it), so chat never names or compares a draft.
- "Clear it and send still sends different text when the named draft is already gone" : the same named-draft flow; chat never clears a draft.

## claude-rewind-send.test.ts

- (all three ported; the HTTP pane route is replaced by the queue and `interrupt`, the only key path chat has)

## codex-data-send.test.ts

- "sends a bare /plan to the Codex server Ovis started, typing nothing, and takes its answer as the result" : Codex app-server data route; factory-floor runs no Codex server.
- "types /plan where Ovis has no server for the pane, the TUI shows another thread, or the server sent nothing" : the fallback from that data route to typing.
- "routes only Codex's bare /plan and /compact" : `commandDataRoute`, the data-route selector.
- "offers /plan again only in a pane whose Codex server Ovis serves" : the Ovis slash palette.

## outcome-delivery.test.ts

- "binds a Codex command at send time: <scenario>" (pid reuse, wrapper restart, suspended, no agent process) : process-identity binding for a command's screen outcome; only the send-time binding of evidence is ported (one case).
- "does not preview an unchanged pi screen after immediate delivery without a screen baseline" : screen preview.
- "keeps the changed-screen preview when a send-time baseline exists" : screen preview.
- "does not rewrite /model when the resolved pane agent is OmO" : OmO command alias rewriting; chat sends the text as written.
- "delivers before a <failure> <dependency> read for its outcome can affect its deadline" : outcome screen reads; the deadline part is covered by the ported "delivers before outcome discovery" case.
- "records a send's history row as the live screen's while another device has the terminal scrolled up" : screen history rows.
- "uses an already discovered inline skill only for the same pane identity" : Ovis inline skill discovery.
