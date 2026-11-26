# Ovis material in factory-floor

Repository: https://github.com/devswha/ovis (MIT, Copyright (c) 2026 devswha; the full text is in `LICENSE` here).
Pinned commit: `741a7f1d2a49c1c2264dbf61c1cd19bbd381a8b7` (short `741a7f1d`), cloned 25 Nov 2026.

Orchestrator resolution 11 (25 Nov 2026): factory-floor takes Ovis's hc client, core model, approval hub, alert
policy and card model, and ports Ovis's transcript rules into Tom's own journal decoder contract instead of copying
Ovis's Claude reader cluster. It speaks hc directly; nothing of Ovis's Herdr v1 emulation is taken.

Rules for every ripped file (plan P3 §3.4, with the header spelling `scripts/lineage-check` parses):

- Its first line is `// Derived from devswha/ovis@741a7f1d (MIT), <path in Ovis>`, and when it was changed, the next
  line says how.
- It has a row in the repository's `LINEAGE.md` (Floor path, `devswha/ovis`, `741a7f1d`, the Ovis path, mode).
- It is listed in the table below, by the work package that ripped it.
- Messages, labels and seals it shows say `factory-floor`, never the donor's name.

| factory-floor file | Ovis path | Mode | WP | What was kept |
|---|---|---|---|---|
| `packages/chat/model/src/protocol.ts` | `shared/protocol.ts` | near-verbatim | C0 | `ConversationTurn`, `SkillActivity`, `ConversationPart` (without the OmO-only kinds `task_result` and `goal_wait`), `PaneContext`, `ConversationMetadata`, `ConversationResponse` (its `source` also takes a factory-floor reader's own name) |
| `packages/chat/send/src/text.ts` | `server/core/composer.ts` (and `withoutTrailingBreaks` from `shared/launch-rules.ts`) | port | C6 | `closeMention`, `closeBackslash` (claude and pi), `TYPED_LINE_MAX` 200, the typed submit limit 32768, and `pendingText`'s checks as `prepareText` (trailing breaks, CRLF, at most 20000 characters, no control bytes) |
| `packages/chat/send/src/queue.ts` | `docs/agent-commands.md` "The three contracts" | concept | C6 | the rules only: never retry an uncertain send, nothing typed after a disconnect, an outcome only on evidence tied to that send; the code is new |
| `packages/chat/approvals/bin/approval-relay.mjs` | `server/approvals/relay.ts` | port | C5 | the relay and the wire (seal, unseal, keyDigest, nonces, relayOptions, preloaded, relay), as plain Node ESM |
| `packages/chat/approvals/src/hub.ts` | `server/approvals/hub.ts` | port | C5 | ApprovalHub (launchArgs, hold, held, settle, shown, forget, stop; plus release), showable, heldBody, the limits |
| `packages/chat/approvals/src/claude.ts` | `server/approvals/claude.ts` | near-verbatim | C5 | claudeApprovals (launchArgs, toCard, turn, command, mode, toAnswer), CLAUDE_HOOK_MIN_VERSION, the matcher |
| `packages/chat/approvals/src/settings-file.ts` | `server/claude-settings-file.ts` | near-verbatim | C5 | settingsFile with its folder and entry identity checks |
| `packages/chat/approvals/src/version.ts` | `shared/agent-catalog.ts` | near-verbatim | C5 | parseVersion, meetsMinVersion |
| `packages/chat/approvals/test/hub.spec.ts` | `server/approvals/hub.test.ts` | port | C5 | the hub's channel cases |
| `packages/chat/approvals/test/claude.spec.ts` | `server/approvals/claude.test.ts` | port | C5 | the Claude adapter and relay cases that need no screen |
| `packages/chat/approvals/fixtures/*.jsonl` | `server/fixtures/claude-{hook-events,permission-mode-hooks,result-hooks}-2.1.330.jsonl` | verbatim | C5 | Ovis's recorded hook events |
| `packages/chat/status/src/words.ts` | `shared/attention.ts` | port | X1 | `agentGroup`, `AGENT_GROUPS` and chat's word set (no `waiting`) over hc-client's `knownStatus`, `rollupStatus`, `shownStatusOfWord`; replaces C4's `attention.ts` and `identity.ts` copies (resolution 14: hc-client's `attention.ts` and `agent-identity.ts` are the one home) |
| `packages/chat/status/src/worker.ts` | `server/herdr-core/snapshot.ts` | port | C4, X1, K2 | `shownStatusOf`, `reportedFacts` (as `toWorkerCard`), over hc-client's `onOtherMachine`, `agyPlanReview`, `agentStatusOf`, `foregroundOf` (X1) and its `CoreTerminal`, `terminalShown`, `terminalAgent` (K2) |
| `packages/chat/status/src/model.ts` | `server/herdr-core/core-model.ts` | port | C4, K2 | chat's view of hc-client's `core-model.ts` (K2): a change record per card, events before the first seed told one by one, find by name. The reducer (early events, other machines dropped, the turn decides done, kill vs exit) is hc-client's |
| `packages/chat/status/src/notify-policy.ts` | `shared/notify-policy.ts` | port | C4 | `shouldNotifyStatus`, `AlertPrefs`, `DEFAULT_ALERTS`, `parseAlerts`, `blockedAlertKind`, `alertKindAllowed`, `alertsAllow` |
| `packages/chat/status/src/alert-scheduler.ts` | `server/push.ts` | port | C4 | `DEFAULT_ALERT_TIMING` and the scheduling of `statusChanged`/`delayFor`/`callOff`/`forget`, as `AlertScheduler` |
| `packages/chat/status/test/attention.spec.ts` | `shared/attention.test.ts` | port | C4 | the shown-state table and roll-up cases |
| `packages/chat/status/test/model.spec.ts` | `server/herdr-core/core-model.test.ts` | port | C4 | the four core-model cases |
| `packages/chat/model/src/ask-questions.ts` | `shared/askQuestions.ts` | verbatim | C1 | `askedQuestions` and its types, which `toolSummary` reads question tools with |
| `packages/chat/model/src/tool-summary.ts` | `server/transcript-records.ts`, `server/tool-output.ts` | near-verbatim | C1 | `toolSummary` (with `record`, `label`); `trimOutput`, `WHOLE_OUTPUT_CHARS` and the whole-output goal tools |
| `packages/chat/model/src/records.ts` | `server/transcript-records.ts` | near-verbatim | C1 | `isContextClear` (its envelope test exported as `isClearEnvelope`), `hcNotes`, `withHcNotes` |
| `packages/chat/model/test/records.spec.ts` | `server/conversation.test.ts`, `server/conversation-history.test.ts`, `server/tool-output.test.ts` | port | C1 | the hc-note, `isContextClear` and `trimOutput` cases (bun:test to vitest), beside new cases |
| `packages/chat/reader-dsh/src/decoder.ts` | `server/dsh.ts` | port | C3 | `projectDsh`'s fail-closed rules (header, version 4, delegation, contiguous seq, unknown surface events, malformed rows and content, tool pairing), request/header metadata, compact checkpoints and a failed turn's recorded error, inside Tom's spike decoder |
| `packages/chat/reader-dsh/src/store.ts` | `server/dsh.ts` | port | C3 | `dshSessionsDirectory`, `isDshProcess`, `explicitResume`, `authorizeDshTranscript`, `resolveDshTranscript` (held `session.lock` over procfs), `completeDshFrames`, the bounded read (node:zlib per frame) |
| `packages/chat/reader-dsh/src/proc.ts` | `server/omp-process.ts` (+ `process-start.ts`) | port | C3 | `processStartTicks`, `processAlive`, the start time from `btime`; `jobProcessesBelow` (`server/foreground-job.ts`) is hc-client's since X1, re-exported |
| `packages/chat/reader-dsh/test/store.spec.ts` | `server/dsh.test.ts` | port | C3 | the store, lock and launcher specs, bun:test to vitest, with injected probes instead of spies |
| `packages/chat/reader-dsh/fixtures/*.jsonl` | `server/fixtures/dsh-*.jsonl` | verbatim | C3 | three recorded dsh logs (headless 0.2.1-rc.5, dsh-tui 0.17.0, dsh-tui 0.19.0 error) |
| `packages/chat/reader-codex/src/decoder.ts` | `server/codex.ts` | port | C3 | `createCodexTranscriptParser`'s rules inside Tom's spike decoder: context-only and image-envelope parts, question replies, plain `user_message`, analysis channel, recipients, memory citations, failed tool output, a failed turn's error, sub-agent turn ends and items |
| `packages/chat/reader-codex/src/rules.ts` | `server/codex.ts` | near-verbatim | C3 | `contextOnly`, `questionReply`, the image envelope test, `codexCallFailed`, `codexTurnEnd` |
| `packages/chat/reader-codex/src/citations.ts` | `server/codex.ts` | near-verbatim | C3 | `withoutMemoryCitations` |
| `packages/chat/reader-codex/src/binding.ts` | `server/codex.ts` | port | C3 | `ROLLOUT_NAME`, `rolloutThread`, `interactiveCodexRollout`, `rolloutInsideStore`, the header read, the open-descriptor scan, CODEX_HOME from the environment, `resumedThread` |
| `packages/chat/reader-codex/test/*.spec.ts` | `server/codex.test.ts` | port | C3 | the rollout record, citation, failure, turn-end and header-table specs, restated on the journal |
| `packages/chat/reader-codex/fixtures/*` | `server/fixtures/codex-rollout-headers.json`, `codex-usage-limit-0.167.0-rollout.jsonl` | verbatim | C3 | sanitized rollout headers and a recorded usage-limit rollout |
| `packages/chat/reader-claude/src/claude-rules.ts` | `server/claude-transcript.ts` | port | C2 | `claudeStopMark`, `isClaudeStopEntry`, the bash and local-command stream parsers, `stripTerminalControls`, `unwrapPastes`, the notice cap, `claudeTurnEnd`; a small task-notification parser in their style. Not taken: the card builder, senpi/omo, Code Mode, subagent tracking |
| `packages/chat/reader-claude/src/peer-rules.ts` | `server/transcript-records.ts` | port | C2 | the Claude branch of `isContextClear`, `claudePeerNotice`, `claudePeerId` (plain values, not card parts) |
| `packages/chat/reader-claude/src/metadata-rules.ts` | `server/conversation-metadata.ts` (and `CLAUDE_FAMILY`/`VERSION` from `server/start-screen.ts`) | port | C2 | `claudeCommandSetting`, `claudeSettings` (model, effort, permission mode) |
| `packages/chat/reader-claude/src/binding.ts` | `server/claude-store.ts` | port | C2 | `stringHash`, `claudeProjectDir`, the `sessions/<pid>.json` check against `/proc/<pid>/stat`, `readSmallFile` (Linux only) |
| `packages/chat/reader-claude/fixtures/claude-api-error-2.1.321.jsonl` | `server/fixtures/claude-api-error-2.1.321.jsonl` | verbatim | C2 | the whole fixture |
| `packages/chat/reader-claude/fixtures/claude-model-2.1.311.jsonl` | `server/fixtures/claude-model-2.1.311.jsonl` | verbatim | C2 | the whole fixture |
| `packages/chat/web/src/client/work-blocks.ts` | `src/lib/workBlocks.ts` (with `turnSkills` from `src/lib/skillActivity.ts` and the todo-tool names of `src/lib/todos.ts`) | near-verbatim | C8 | `splitTurn`, `turnSegments`, `runNames`, `answerItems`, `workStartsOpen`, `workBlockStartsOpen`, `workSummary`, `workFailed`, `formatWorkDuration`, `isLiveWorkTurn`, `endedOnAnswer`, `visibleWorkParts`, `isWaitingWorkTurn`; `t()` fills the English templates |
| `packages/chat/web/src/client/chat-rows.ts` | `src/lib/chatRows.ts` (with `conversationTurnAnchor` from `shared/conversation-search.ts`) | near-verbatim | C8 | the row slot keys (`createChatRowSlots`, insert, prepend, append, `growChatRowSlots`) and `insertedTurns` |
| `packages/chat/reader-pi/src/decoder.ts` | `server/transcript-records.ts` | port | Y1 | `piMessage`, `piResults`, `piNotice` and the pi rules of the omp/pi transcript parser |
| `packages/chat/reader-agy/src/decoder.ts` | `server/agy.ts` | port | Y3 | `parseAgyTranscript`'s step rules (DONE only, prompts, 1-to-1 GENERIC pairing, idle and wake), `agyEnvelope`, `agyUserText`, `agySettingsBlock`, `stepModel` and the display-name reconciliation of `agyReduce` |
| `packages/chat/reader-agy/test/decoder.spec.ts` | `server/agy.test.ts` (and the process-name case of `server/agy-store.test.ts`) | port | Y3 | the transcript, pairing and model cases with their synthetic steps |
| `packages/chat/reader-grok/src/decoder.ts` | `server/acp/updates.ts` | port | Y4 | `projectUpdates` rules, and `grokEvent` envelope check from `server/grok.ts` |
| `packages/chat/reader-grok/fixtures/native-tool.jsonl` | `server/fixtures/grok/native-tool.jsonl` | verbatim | Y4 | the whole fixture |
| `packages/chat/reader-grok/fixtures/native-replay.jsonl` | `server/fixtures/grok/native-replay.jsonl` | verbatim | Y4 | the whole fixture |
| `packages/chat/reader-opencode/src/decoder.ts` | `server/opencode.ts` | port | Y2 | `opencodeRecord` and `opencodeTurns` restated as journal events over an exported NDJSON row stream: prompt text and inline images, steps merged into one turn until `stop` or `idle`, tool calls with their outcomes (errors, non-zero exits, unwrapped subagent output, tool images), aborted and failed steps, shell, synthetic and compaction rows, `rowImages` (inline only) and `unwrap`; the row specs of `server/opencode.test.ts` restated in `test/decoder.spec.ts`. Not taken: the store, paging, metadata, blob images, task cards, skills, the service (`NOT-PORTED.md`) |
| `packages/chat/send/test/ovis-port-a/agent-input-send.spec.ts` | `server/core/agent-input-send.test.ts` | port | Y10 | the cases SendQueue and typedLineRoute can express over a fake hc; screen cases in NOT-PORTED.md |
| `packages/chat/send/test/ovis-port-a/input-line-send.spec.ts` | `server/core/input-line-send.test.ts` | port | Y10 | the cases SendQueue and typedLineRoute can express over a fake hc; screen cases in NOT-PORTED.md |
| `packages/chat/send/test/ovis-port-a/input-receipt.spec.ts` | `server/core/input-receipt.test.ts` | port | Y10 | the cases SendQueue and typedLineRoute can express over a fake hc; screen cases in NOT-PORTED.md |
| `packages/chat/send/test/ovis-port-a/chat-prompt-guard.spec.ts` | `server/core/chat-prompt-guard.test.ts` | port | Y10 | the cases SendQueue and typedLineRoute can express over a fake hc; screen cases in NOT-PORTED.md |
| `packages/chat/send/test/ovis-port-b/card-wait-send.spec.ts` | `server/core/card-wait-send.test.ts` | port | Y11 | the cases SendQueue can express over a fake hc; screen and data-route cases in NOT-PORTED.md |
| `packages/chat/send/test/ovis-port-b/claude-draft-send.spec.ts` | `server/core/claude-draft-send.test.ts` | port | Y11 | the cases SendQueue can express over a fake hc; screen and data-route cases in NOT-PORTED.md |
| `packages/chat/send/test/ovis-port-b/claude-rewind-send.spec.ts` | `server/core/claude-rewind-send.test.ts` | port | Y11 | the cases SendQueue can express over a fake hc; screen and data-route cases in NOT-PORTED.md |
| `packages/chat/send/test/ovis-port-b/codex-data-send.spec.ts` | `server/core/codex-data-send.test.ts` | port | Y11 | the cases SendQueue can express over a fake hc; screen and data-route cases in NOT-PORTED.md |
| `packages/chat/send/test/ovis-port-b/outcome-delivery.spec.ts` | `server/core/outcome-delivery.test.ts` | port | Y11 | the cases SendQueue can express over a fake hc; screen and data-route cases in NOT-PORTED.md |
| `packages/chat/status/test/ovis-port/attention.spec.ts` | `shared/attention.test.ts` | port | Y12 | the cases StatusModel, AlertScheduler and feedAlerts express from OSC 7501; transcript, hook and move cases in NOT-PORTED.md |
| `packages/chat/status/test/ovis-port/core-model.spec.ts` | `server/herdr-core/core-model.test.ts` | port | Y12 | the cases StatusModel, AlertScheduler and feedAlerts express from OSC 7501; transcript, hook and move cases in NOT-PORTED.md |
| `packages/chat/status/test/ovis-port/first-status-hub.spec.ts` | `server/core/first-status-hub.test.ts` | port | Y12 | the cases StatusModel, AlertScheduler and feedAlerts express from OSC 7501; transcript, hook and move cases in NOT-PORTED.md |
| `packages/chat/status/test/ovis-port/closed-pane-alert.spec.ts` | `server/core/closed-pane-alert.test.ts` | port | Y12 | the cases StatusModel, AlertScheduler and feedAlerts express from OSC 7501; transcript, hook and move cases in NOT-PORTED.md |
| `packages/chat/status/test/ovis-port/claude-status-hub.spec.ts` | `server/core/claude-status-hub.test.ts` | port | Y12 | the cases StatusModel, AlertScheduler and feedAlerts express from OSC 7501; transcript, hook and move cases in NOT-PORTED.md |
| `packages/chat/model/test/ovis-port/conversation-history.spec.ts` | `server/conversation-history.test.ts` | port | Y13 | the history, reset and metadata rules over journal entries (Projector, projectEntries, isContextClear); reader-format cases in NOT-PORTED.md |
| `packages/chat/model/test/ovis-port/conversation-metadata.spec.ts` | `server/conversation-metadata.test.ts` | port | Y13 | the history, reset and metadata rules over journal entries (Projector, projectEntries, isContextClear); reader-format cases in NOT-PORTED.md |
| `packages/chat/reader-claude/test/ovis-port-a/claude-turn-boundaries.spec.ts` | `server/claude-turn-boundaries.test.ts` | port | Y14 | the Claude rule cases over the decoder, claudeTurnEnd and claudeSettings, projected with chat-model; it.fails cases are in GAPS.md |
| `packages/chat/reader-claude/test/ovis-port-a/claude-context.spec.ts` | `server/claude-context.test.ts` | port | Y14 | the Claude rule cases over the decoder, claudeTurnEnd and claudeSettings, projected with chat-model; it.fails cases are in GAPS.md |
| `packages/chat/reader-claude/test/ovis-port-a/claude-api-error.spec.ts` | `server/claude-api-error.test.ts` | port | Y14 | the Claude rule cases over the decoder, claudeTurnEnd and claudeSettings, projected with chat-model; it.fails cases are in GAPS.md |
| `packages/chat/reader-claude/test/ovis-port-a/conversation-metadata.spec.ts` | `server/conversation-metadata.test.ts` | port | Y14 | the Claude rule cases over the decoder, claudeTurnEnd and claudeSettings, projected with chat-model; it.fails cases are in GAPS.md |
| `packages/chat/reader-claude/test/ovis-port-a/project.ts` | `src/lib/workBlocks.ts` | port | Y14 | splitTurn and isProse restated for the specs (chat-web holds the full port) |
| `packages/chat/reader-claude/test/ovis-port-b/incremental.ts` | `server/claude-incremental.test.ts` | port | Y15 | the incremental, hand-back and background-end cases over the decoder and chat-model's Projector; it.fails cases are in GAPS.md |
| `packages/chat/reader-claude/test/ovis-port-b/claude-incremental.spec.ts` | `server/claude-incremental.test.ts` | port | Y15 | the incremental, hand-back and background-end cases over the decoder and chat-model's Projector; it.fails cases are in GAPS.md |
| `packages/chat/reader-claude/test/ovis-port-b/claude-handback.spec.ts` | `server/claude-incremental.test.ts` | port | Y15 | the incremental, hand-back and background-end cases over the decoder and chat-model's Projector; it.fails cases are in GAPS.md |
| `packages/chat/reader-claude/test/ovis-port-b/claude-command-history.spec.ts` | `server/claude-command-history.test.ts` | port | Y15 | the incremental, hand-back and background-end cases over the decoder and chat-model's Projector; it.fails cases are in GAPS.md |
| `packages/chat/reader-codex/test/ovis-port/codex-records.spec.ts` | `server/codex.test.ts` | port | Y16 | the rollout parser cases over the decoder projected by chat-model, records written in both lanes; it.fails cases are in GAPS.md |
| `packages/chat/reader-codex/test/ovis-port/project.ts` | `src/lib/workBlocks.ts` | port | Y16 | splitTurn and isProse restated, with the donor's record builders and parseCodexTranscript as decoder plus projection |
| `packages/chat/invariants/test/samples-pi.ts` | `server/pi.test.ts` | port | Y17 | one synthetic pi conversation in pi's record shapes, for the reader invariants |
| `packages/chat/invariants/test/samples-opencode.ts` | `server/opencode.test.ts` | port | Y17 | synthetic opencode export rows, one set with an unknown row type, for the reader invariants |
| `packages/chat/approvals/test/ovis-port/claude-settings-file.spec.ts` | `server/claude-settings-file.test.ts` | port | Y18 | the settingsFile cases, bun spyOn(fs) as a partial vi.mock of node:fs; settingsFileArgs, claudeSettingsDir and agentStartArgs in NOT-PORTED.md |

Later work packages append their rows to this table (C1 records and tool summaries, C4 status and alert policy,
C5 approvals, C6 send, and the ported Ovis spec suites of the fan-out).
