# Ovis Codex rollout cases not ported (Y16)

Donor: devswha/ovis @741a7f1d, `server/codex.test.ts` and `server/codex-question.test.ts`. The port reads Ovis's
synthetic records the way Codex writes them, and two adaptations hold for every case:

- **Prompts in both lanes.** Ovis's parser takes a prompt from the response lane (`response_item` user message).
  reader-codex (C3) takes it from the display lane (`user_message`, or `item_completed` from 0.169 on) and reads a
  response-lane user message as model input. Codex writes both for every typed prompt, so the port's `prompt()` writes
  both. Likewise an answer is read from the response lane, never from an `agent_message` alone.
- **Turns that start and end.** Ovis's records carry no `task_started` / `task_complete`; the decoder marks the answer
  when the turn ends, so the port's `turn()` adds them where the donor expects a `final_answer`.

Cases left out, with the reason:

## codex.test.ts

- "does not deduplicate identical messages in separate turns" : it pairs a response-lane message with a display-lane
  event 2 s apart. Under reader-codex's lane rule that pair is one prompt and its model copy, whatever the time, so the
  case has no counterpart.
- the CPU-time ratio of "bounds citation parsing with many unmatched backtick lengths" : a timing check on a shared
  runner; the result is ported.
- the 100-turn cap of "bounds tool output and history ..." : chat-model pages history instead of capping it.
- the file tail read of "tells whether the rollout's last ended turn failed, from the file's end" (`codexLastTurnEnd`) :
  reader-codex has the text rule `codexTurnEnd` only; the text half is ported.
- "pairs citation-bearing answers across writes and previews without changing earlier snapshots" and "pairs duplicates
  and tool results across writes without mutating earlier snapshots" (incremental Codex records) : chat-model has no
  preview call; that any split of a rollout gives the one-shot journal is C3's `decoder.spec.ts` and Y17's invariant.
- "a Codex process's own store" (2), "CODEX_HOME in a ps -E line", "Codex rollout resolution" (16),
  "Codex submitted first exchange" (12), "Codex's store, read whether or not a Codex holds it" (6) and both
  "a Codex pane whose last answer ..." describes (32) : process, store, SQLite and screen binding, not the rollout
  parser. reader-codex binds by open rollout or header (binding.spec.ts, C3), not by matching the screen.
- "lists the questions still unanswered, reading only what the rollout appends" and "scans a rollout once however many
  ask at the same time" : Ovis's queued-question scanner; reader-codex has none.

## codex-question.test.ts

All five cases answer a question through Ovis's approvals `CodexServers` and a fake herdr socket (the Codex app-server
request path). That is approvals (C5) and the hub, not the rollout parser:

- "answers a question its Codex server waits on as data, with no key, and only once"
- "takes no key for a question the terminal answered, whatever the answer"
- "answers a card only for the request it was read for, not another asked alike since"
- "takes no key for a question Ovis answered before its connection to the server was lost"
- "leaves a note and several picks to the TUI"
