# reader-grok: what Ovis does for grok that this decoder does not

The decoder ports `projectUpdates` (`server/acp/updates.ts`) and the envelope check of `grokEvent`
(`server/grok.ts`), devswha/ovis@741a7f1d. Not ported:

- **Rewinds.** grok writes a `rewind_marker` when the user rewinds to an earlier prompt. Ovis gives up on the
  physical log there too (`UpdateUnavailable`) and reads grok's replay instead. This decoder fails closed: one
  `notice` of kind `grok-unreadable`, then nothing more (`stats.extra.failClosed`).
- **Tool output refs and whole-call fetch** (`grokToolOutput`, `GROK_TOOL_REF`): `tool/result` carries the text the
  update reported, untrimmed; the projector trims.
- **Later `rawInput` and title updates.** Ovis merges every field of later `tool_call_update` lines into the call; here
  the `tool/call` input is the one the `tool_call` line carried, and only a `completed` or `failed` update is read.
- **Edit diffs** (`diff` content blocks) and the legacy edit text, **tool pictures** and **image bytes**
  (`grokImage`): prompt images become `grok-image:<sha256>` refs; tool images are dropped.
- **Skill chips** (`grokPromptSkill`, `read_file` of a skill document) and the keeper-mode `plan` tool part
  (a `plan` update becomes `plan/update` instead).
- **Live activity** (`grokProjection().activity`: thinking, working, idle) and per-prompt paging.
- **Binding**: `locate` returns `undefined`; Ovis finds the log held open by the grok process (`grok-store.ts`).
- **A draft at a fail-closed point**: an answer or prompt still being assembled from chunks when the log turns
  unreadable is dropped, not emitted.
- **Compaction records** (`compaction_checkpoint`, `auto_compact_completed`): counted as unknown kinds, not mapped.
