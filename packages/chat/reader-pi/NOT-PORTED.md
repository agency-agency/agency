# reader-pi: what Ovis does for pi that this decoder does not

The decoder ports Ovis's record rules (`piMessage`, `piResults`, `piNotice` and the pi branch of the omp/pi
transcript parser in `server/transcript-records.ts`, devswha/ovis@741a7f1d). Not ported:

- **The entry tree.** pi links entries by `id`/`parentId` and `/tree` moves the leaf without writing an entry
  (`server/pi-tree.ts`). Ovis rebuilds the live branch and pages only that. This decoder reads the file in order and
  emits a `notice` of kind `pi-branch-moved` (and counts `stats.extra.branchMoves`) where an entry's parent is not
  the entry before it. The turns of an abandoned branch therefore still appear.
- **Abandoned-turn counts** and pi's own summary of an abandoned branch (`piAbandonedTurns`).
- **Skill chips**: skill invocation prompts (`skillPromptMessage`, `skillInvocationPrompt`) are kept as plain text.
- **The omo, omp and gjc variants**: OmO asks, goal waits, task results and titles, `engine-turn-start`, omp's blob
  store for pictures.
- **Image bytes and media checks**: images become refs (`pi-prompt:<entry>:<n>`, `pi:<callId>:<n>`) with the
  declared media type; the bytes are not checked (`inlineImageType`) or served.
- **Binding**: `locate` returns `undefined`; Ovis finds the session file from herdr's agent report, the process
  environment (`PI_CODING_AGENT_DIR`, `PI_CODING_AGENT_SESSION_DIR`) and the session store.
- **Metadata**: the context window from pi's model catalogue; `provider`, `model` and `reasoning_effort` arrive as
  `settings/change` events and `usage` on `assistant/message`, for the projector to read.
- **The ask bridge** (pi's extension socket) and pi's questionnaires and dialogs.
