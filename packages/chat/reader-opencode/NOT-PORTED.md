# reader-opencode: what is not ported, and the decisions taken

`src/decoder.ts` ports the row rules of Ovis's `server/opencode.ts` (devswha/ovis@741a7f1d, MIT): `opencodeRecord`
and `opencodeTurns`, restated as journal events over an exported row stream (Y2, 26 Nov 2026). This file lists what
`opencode.ts` does that this package does not, and the choices made where the work packet left room.

## Not ported

- **Most of the store.** `withStore`, `sessionView`, the 2.4 `session_part` split content, `/undo` reverts
  (`session_v2.revert`, 1.x `session.revert`) and the busy and unusable store handling. `src/store.ts` (I3) ports
  `opencodeDatabasePath`, `storeFlavor`, the 1.x load and `adaptMessage1`, and reads a 2.x store's `session_message`
  rows as they are, read-only through node:sqlite. The decoder still never opens a database: the export feeds it.
- **Paging and windows.** `pageStart`, `OPENCODE_WINDOW_BYTES`, prompt-counted pages, cursors and history ids,
  and the parsed-record and page caches. The journal's own paging (chat-model) applies instead.
- **Session metadata.** `sessionMetadata` (the footer's model, reasoning variant and context use, and dropping the
  usage a compaction made stale). Each `assistant/message` carries its own `model` and `usage`; `model-switched`
  rows are counted and skipped rather than mapped to `settings/change`.
- **Blob images.** `media:<sha256>` file entries checked against `blob_ref`, and `opencodeImage` and
  `opencodeToolOutput`, which serve an image or a whole tool output by ref. Only inline images (a `data:` URI, or
  inline data with an image mime) become `image` blocks; their refs keep Ovis's form `opencode:<row id>:<n>`, but
  nothing here resolves them yet.
- **Subagent task cards.** A synthetic row whose source is `subagent` is shown as the same task-notification text
  as any other wake-up (its description, then its unwrapped answer), not as a `task_result` card with a status.
- **Skill chips.** `opencodeSkillInvocation` (a typed `/skill` prompt), the prompt's `skills` list and the `skill`
  tool's chip. A skill tool is an ordinary `tool/call` and `tool/result`.
- **Tool card details.** Summaries (`toolSummary`), output trimming (`trimOutput` with its ref and size) and the
  16 000-character notice cut: the projection in chat-model does these from the journal.
- **The HTTP service and the screen.** `opencode-native.ts` (the service client), `opencodeFreshSession` and the
  start-screen test, `opencodeSessionsTitled` and terminal titles.
- **Binding through Herdr.** `opencodeSessionId` reads Herdr's `agent_session`; hc has none. `locateOpencode` (I3)
  binds from the floor.chat.* labels, else from the store the process's environment names (`XDG_DATA_HOME`,
  `OPENCODE_DB`) and the first top-level session created in its folder since the process started (never a guess
  between two). It then keeps an export: an NDJSON file of changed row snapshots under `AGENCY_CHAT_EXPORT_DIR`
  (default `<tmpdir>/agency-chat-<uid>/opencode`), polled every 500 ms until two looks after the process ends. A new
  export of a session starts a fresh file, so a follower of an old one starts over.
- **Live chunks.** An unsettled assistant snapshot is kept in state but not shown as `assistant/live-chunk` rows.

## Decisions (where the packet left room)

1. **Row validity.** A row type the decoder does not know is counted `unknown`. `system`, `agent-switched` and
   `model-switched`, which `opencode.ts` reads and drops on purpose, are counted `skipped`, not `unknown`. A row
   without a string id is skipped and counted in `extra.rowsWithoutId`; a new id whose `seq` is not above the last
   new id's is decoded and counted in `extra.seqBackwards` (a later snapshot keeps its first seq, so only new ids
   are compared).
2. **Shell and compaction rewrites.** The packet says a repeated id of a non-assistant type is a rewrite and is
   ignored. That holds for `user`, `idle` and `synthetic`. A `shell` row carries a status and a `compaction` row
   has a running state, so their first snapshot may come before their output: a rewrite of either is counted as a
   rewrite and adds only what was not emitted yet (the `command/done` once its output is non-empty, the summary
   once its status is `completed`), exactly once, the way an assistant rewrite adds a completed call's result.
3. **Model.** `assistant/message.model` is `data.modelID` when it is a string, else `data.model.id` (the
   opencode 2 row shape, as `sessionMetadata` reads it).
4. **A failed or stopped step with nothing said.** When a settled assistant row has an `error` and no text,
   reasoning or tool blocks, no empty `assistant/message` is written: its `assistant/attempt` (api-error) or its
   `turn/end` (interrupted) stands for it. An error that is not `aborted` and has no message still writes the
   attempt and an `error` turn end, without `detail`. The step counter advances either way.
5. **Tool results.** The text is the error's message for `error`, else the call's text items joined by a line
   break, unwrapped only for the `subagent` tool, as `toolText` does (a `<shell>` tag in other output is kept). An
   empty text writes no text block. A tool's inline images follow its text as `image` blocks, numbered across the
   message's tool images in order (`opencode:<row id>:<n>`), as `opencode.ts` numbers them. A result a rewrite
   brings for a call the settled snapshot did not have counts in `stats.orphanResults`.
6. **Call ids.** A tool block without a non-blank string id, or whose id repeats inside its row, takes
   `<row id>:<index>`, so event ids stay unique.
7. **Prompt text.** `metadata.displayText` when it is a non-blank string, else `text` (Ovis's `text()` test, so a
   blank displayText falls back). `correlation.textKey` is set only when the prompt has text. A synthetic row's
   `user/message` has an empty correlation: the chat never sent it.
8. **Shell output.** `command/run` also carries `command`, and `command/done` carries `stdout`: both are optional
   keys of the contract and have a value here. Trailing line breaks are cut from the output as `opencode.ts`
   does; an output that is empty after that writes no `command/done`. chat-model's projection reads a bash
   command's output from Claude's `<bash-stdout>` tags only, so opencode's output reaches the card once the
   projection also reads `stdout`: that is the projection's change, not this package's.
9. **Compaction trigger.** `compaction/end.trigger` is `'opencode'` as the packet says; the row's `reason`
   (`manual` or `auto`) is not carried.
10. **At the end.** `stats.turnsOpenAtEnd` is 1 when a turn is open; `stats.pendingAttemptsAtEnd` counts assistant
    rows that never settled.
