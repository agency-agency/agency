# Ovis status cases not ported (Y12)

Donor: devswha/ovis @741a7f1d. Each line names the donor file and case, then the reason.

## shared/attention.test.ts

- "sections", its `groupAgentRows` and `activityOrder` parts : the sidebar sort (wait, recent, name) and activity order helpers were dropped by C4; only `AGENT_GROUPS` and `agentGroup` are ported.
- "one fixture, two surfaces" : the browser roster (`src/lib/agentRoster.ts`) and Ovis's demo machine fixture; chat-status has no roster.

## server/herdr-core/core-model.test.ts

- (all four ported)

## server/core/first-status-hub.test.ts

- (the one case ported; the pending-queue half is the claim that both models end with the same card)

## server/core/closed-pane-alert.test.ts

- "does not cancel a tracked agent's question when the move describes its provider" : pane moves (`onPaneMoved`) and the gjc tracker; hc terminals never move.
- "is delivered under the new ID when the pane moves without a status change" : pane moves.
- "calls off only the question when the pane moves and is already working" : pane moves; in chat-status any status change calls a waiting alert off, so the done half would differ anyway.

## server/core/claude-status-hub.test.ts

All of these read Claude's transcript or its Stop hook to decide a turn's end. chat-status takes status from OSC 7501 only (plan P3 C4); the transcript side is reader-claude's turn/end.

- "finishes a turn whose API error a retry answered before the rest" : transcript content decides the turn's end.
- "tells the failure of a turn held on its background work once that wait ends with no turn after it" : background-work wait read from the transcript.
- "tells nothing of a later turn's failure it did not see run, after one it saw answer" : transcript failure telling.
- "tells no failure of a turn that answered in a new session while the pane still names the old transcript (/clear)" : transcript binding.
- "tells a failure once, however often the pane works and rests after it without writing to its transcript" : transcript failure telling.
- "reads a retry whose prompt is only half written at its rest by herdr's word, not by the failure before it" : transcript read at rest.
- "reads the first turn of a new session, whose transcript did not exist as it began, ..." : transcript discovery.
- "finishes the first turn of a new session that answered" : transcript discovery.
- "tells no failure of a turn that answered after /clear while the lookup still names the old transcript, ending on an error" : transcript binding.
- "reads nothing of a transcript older than the turn that the pane's lookup names only once the turn began" : transcript binding.
- "tells no failure of a turn that answered in a new session while the lookup still names the previous one, ..." : transcript binding.
- "tells no failure of a turn that wrote no prompt into a new session's transcript of entries copied with fresh stamps" : transcript content.
- "tells no failure of a turn that answered after /clear, while herdr still names the session before, which failed at once" : transcript binding.
- "tells no second failure for a turn after a failure whose prompt opens on bash mode's tags" : transcript content.
- "reads an API error written after a rest whose turn took a queued prompt in after an answer" : transcript content.
- "tells no failure held on its background work when a new prompt, not its work's end, ends the wait" : transcript content.
- "is DONE at the hook's word while herdr still reads it at work, and stays DONE when herdr's rest follows" : Stop hook; chat-status reads no hook.
- "tells nothing for a Stop after herdr's rest, or for an agent the pane no longer runs" : Stop hook.
- "stays at work through the Stop of a turn whose queued prompt was told, and rests at the queued turn's Stop" : Stop hook and queued prompts.
- "rests at the Stop of the latest prompt a turn took in, and not at a Stop for a prompt no longer open" : Stop hook.
- "ends nothing at the late Stop of a prompt herdr's rest dropped, while a turn it did not tell of runs" : Stop hook.
- "keeps a prompt it was told through a snapshot read at rest before herdr reads the turn" : hook-told prompts.
