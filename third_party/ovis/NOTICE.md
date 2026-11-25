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

Later work packages append their rows to this table (C1 records and tool summaries, C4 status and alert policy,
C5 approvals, C6 send, and the ported Ovis spec suites of the fan-out).
