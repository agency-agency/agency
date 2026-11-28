# @factory-floor/chat-model

The shapes every chat package shares (plan P3 C0 and C1). It holds the card model the page renders, the author's agent
journal contract that every reader decodes into, the interfaces of a reader, of hc and of the chat API, and the pure
projection from journal to cards. It has no Cordis import and does no I/O. Everything here is plain data or a pure
function.

Browser code imports the node-free subpaths (`./api`, `./protocol`, `./reader`, `./hc-port`, `./labels`). The index
also re-exports `decoder-base`, which uses `node:crypto` and `Buffer`.

## Exports

| Module | What |
|---|---|
| `api.ts` | `WorkerCard`, `ShownStatus`, `ChatSnapshot`, `ChatEvent`, `WorkersEvent`, `SendState`, `PendingSend`, `SendReceipt`, `ApprovalCard`, `Alert`, the `ChatApi` that `ChatService` implements, `CHAT_MESSAGE_MAX` and the shared limits |
| `protocol.ts` | Ovis's conversation card types: `ConversationTurn`, `ConversationPart`, `ConversationResponse`, `ConversationMetadata` |
| `journal-contract.ts` | The normalised journal: `JournalEvent`, `JournalEntry`, `JournalChange`, `JournalDecoder`, `paginate` |
| `decoder-base.ts` | Plumbing shared by the decoders: line framing, `textKey`, contiguous seqs, checkpoints |
| `reader.ts` | `HarnessReader` (`detect`, `locate`, `decorateLaunch`, `createDecoder`), `TranscriptRef`, `WorkerProbe`, `LaunchPlan`, `HarnessId` |
| `hc-port.ts` | `HcLike`, the only view of hc chat code needs (`call`, `subscribe`), and the terminal and event shapes |
| `labels.ts` | `CHAT_LABELS`: `floor.chat.harness`, `floor.chat.session`, `floor.chat.config` |
| `project.ts`, `projector.ts` | `entriesToTurns`, `foldEvent`, and the incremental `Projector` (journal changes in, `TurnChange`s out) |
| `paging.ts` | Turn pages and cursors; `HistoryChangedError` for a cursor the history no longer knows (HTTP 409) |
| `records.ts`, `tool-summary.ts`, `ask-questions.ts`, `limits.ts` | `/clear` detection, hc notes, tool summaries, asked questions, the projection's size bounds |

## Rules

- The projector's invariant: after any sequence of changes, its `turns()` equals `entriesToTurns` over the whole
  window. `test/projector.spec.ts` checks it over seeded random change streams and re-chunkings.
- Every shape in `api.ts` crosses HTTP as JSON. `test/contract.spec.ts` round-trips a `ChatSnapshot`.
- A projection copies bounded text only (`limits.ts`), so one huge record cannot make a card or an SSE frame huge.

## Tests

```sh
scripts/with-node pnpm --filter @factory-floor/chat-model run test
```

## Provenance

- `protocol.ts`, `records.ts`, `tool-summary.ts` and `ask-questions.ts` derive from Ovis `devswha/ovis@741a7f1d`
  (MIT): `shared/protocol.ts`, `server/transcript-records.ts`, `server/tool-output.ts`, `shared/askQuestions.ts`.
- `journal-contract.ts` and `decoder-base.ts` come from the author's M4b journal spike (20 Nov 2026).
- `test/ovis-port/` ports Ovis's cases. Each file's header and its `LINEAGE.md` row name the donor.
