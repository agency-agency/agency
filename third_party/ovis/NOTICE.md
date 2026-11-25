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
| `packages/chat/status/src/attention.ts` | `shared/attention.ts` | port | C4 | `SEEN_LABEL`, `seenTurnOf`, `knownStatus`, `rollupStatus`, `shownStatusOfWord`, `agentGroup` (no `waiting`) |
| `packages/chat/status/src/identity.ts` | `server/agent-identity.ts` | port | C4 | `reportedAgent`, `processAgent`, `agentOf` (Ovis `paneAgent`), POSIX only, a table of chat's harnesses in place of the agent catalog |
| `packages/chat/status/src/worker.ts` | `server/herdr-core/snapshot.ts` | port | C4 | `onOtherMachine`, `agyPlanReview`, `agentStatusOf`, `shownStatusOf`, `reportedFacts` (as `toWorkerCard`), `foregroundOf` |
| `packages/chat/status/src/model.ts` | `server/herdr-core/core-model.ts` | port | C4 | the reducer: early events, other machines dropped, the turn decides done, kill vs exit; layout and sessions dropped |
| `packages/chat/status/src/notify-policy.ts` | `shared/notify-policy.ts` | port | C4 | `shouldNotifyStatus`, `AlertPrefs`, `DEFAULT_ALERTS`, `parseAlerts`, `blockedAlertKind`, `alertKindAllowed`, `alertsAllow` |
| `packages/chat/status/src/alert-scheduler.ts` | `server/push.ts` | port | C4 | `DEFAULT_ALERT_TIMING` and the scheduling of `statusChanged`/`delayFor`/`callOff`/`forget`, as `AlertScheduler` |
| `packages/chat/status/test/attention.spec.ts` | `shared/attention.test.ts` | port | C4 | the shown-state table and roll-up cases |
| `packages/chat/status/test/model.spec.ts` | `server/herdr-core/core-model.test.ts` | port | C4 | the four core-model cases |
| `packages/chat/model/src/ask-questions.ts` | `shared/askQuestions.ts` | verbatim | C1 | `askedQuestions` and its types, which `toolSummary` reads question tools with |
| `packages/chat/model/src/tool-summary.ts` | `server/transcript-records.ts`, `server/tool-output.ts` | near-verbatim | C1 | `toolSummary` (with `record`, `label`); `trimOutput`, `WHOLE_OUTPUT_CHARS` and the whole-output goal tools |
| `packages/chat/model/src/records.ts` | `server/transcript-records.ts` | near-verbatim | C1 | `isContextClear` (its envelope test exported as `isClearEnvelope`), `hcNotes`, `withHcNotes` |
| `packages/chat/model/test/records.spec.ts` | `server/conversation.test.ts`, `server/conversation-history.test.ts`, `server/tool-output.test.ts` | port | C1 | the hc-note, `isContextClear` and `trimOutput` cases (bun:test to vitest), beside new cases |

Later work packages append their rows to this table (C1 records and tool summaries, C4 status and alert policy,
C5 approvals, C6 send, and the ported Ovis spec suites of the fan-out).
