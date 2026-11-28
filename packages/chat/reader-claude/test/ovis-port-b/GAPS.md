# Gaps found by the Ovis Claude rule specs B (Y15), for the reader-claude owner (C2) and chat-model (C1)

Each item names the `it.fails` case(s) in this directory. Item 1 is no `it.fails`: the specs settle each reply with the
row Claude writes, and the note says why.

1. **A reply that ends the turn is commentary until the next record.** The decoder holds the open response as a
   transient row until a different record settles it; only then does the projection see `stop_reason: end_turn` and mark
   the texts `final_answer`. Claude Code writes a `system/turn_duration` row right after a completed turn, so the
   window is short in practice; Ovis's synthetic records carry no such row, so the specs write it (`Follower.settle`,
   `TURN_DURATION`). A Claude version that stops writing `turn_duration` would leave the last answer drawn as work
   until the next prompt. Not a defect today; worth one live check per Claude release.
2. **Informational lines are not joined, and an echo is deduplicated only against the notice just before it**
   ("joins informational lines and deduplicates local-command echoes across chunk boundaries"). Ovis joins
   informational lines within a second into one notice ("Message held\nTry again") and drops a local-command echo of
   any of them; here `info Message held`, `info Try again`, `local Message held` give three notices.
3. **A cancelled draft stays as a user turn** ("removes sibling drafts after previews but retains prompts whose replies
   were committed"). Two user records with the same `parentUuid` and no reply between them are a draft and its resend;
   Ovis keeps only the resend, agency shows both.
4. **No hand-back reader** ("puts a subagent's hand-back report in its card, whichever of the two arrives first",
   "leaves a report longer than a card holds as the message it came as, whole"). C2 left Ovis's hand-back reader out
   (peer-rules.ts). A subagent's SubagentHandback report is shown as a peer notice with its frame text, and the task
   notification as a notice with its summary; Ovis puts the dedented report in the task's card. A report longer than
   the notice cap is cut, where Ovis keeps it whole as the message it came as.
5. **The cards differ in smaller ways** ("preserves peer dedup, queued human prompts, image refs, pastes and
   thinking-display updates"). Fixed in X4, the two that were defects: an image block with no data (`application/pdf`,
   no `data`) is dropped, as Ovis drops it, where it was drawn as an image with ref `inline:?`; and a notice keeps the
   source its reader names (`peer:<name>`), where the projection replaced it with the notice's kind and lost the
   sender. What still differs is chat-model's own choice: an image is addressed by its content hash
   (`inline:<hash>`), not Ovis's `<record uuid>:<index>`; the peer notice joins the assistant card rather than being its
   own turn; a prompt queued while working adds a "queued while working" notice; and the case writes no
   `turn_duration` row, so its last reply is unsettled (item 1).
6. **A completed answer that a Stop hook resumes merges with the work after it** ("keeps delayed tool and skill results
   across notices and completed assistant turns"): the same gap as Y14 item 1 (`test/ovis-port-a/GAPS.md`). Here an
   informational notice also sits inside the assistant card rather than in a user turn of its own. Tool parts carry no
   `skill` activity (name, loaded/failed), which chat-model's card model does not have.
7. **Fixed in T7b: a successful TaskStop result is a `cancelled` task notice.** ~~A successful TaskStop is not an end~~ ("shares accepted notice and successful TaskStop semantics without accepting
   quoted output"). A `tool_result` whose `toolUseResult` is `{ task_type: 'shell', task_id }` stops a background
   shell; Ovis counts it as that command's `cancelled` end, the decoder emits nothing, so the background command looks
   still running on the page.
8. **Fixed in T7b: a queue-operation row naming another session than the stream's makes no task notice.** ~~A row of another session counts~~ ("takes no end from a row of another session"). A queue-operation row whose
   `sessionId` names another session (copied by a fork or resume) still makes a task notice in this session's
   transcript.
