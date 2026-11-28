# packages/chat: the floor's chat interface

Framework-free TypeScript packages, plus one Cordis plugin, that let the floor read, follow, prompt and approve an
agent worker's conversation at `/chat/<worker>` (plan P3, Track A). Every package here imports its shared types from
`@factory-floor/chat-model` (this directory's `model/`), seeded by C0.

## Package template (every chat package follows it)

The template is the F0 scaffold's convention (`docs/conventions.md`), adapted to the deeper `packages/chat/<dir>`
path. Copy `model/` as the example.

`package.json`:

```json
{
  "name": "@factory-floor/chat-<dir>",
  "version": "0.1.0",
  "private": true,
  "description": "<one sentence>",
  "license": "MIT",
  "type": "module",
  "exports": { ".": "./src/index.ts" },
  "scripts": { "test": "vitest run", "typecheck": "tsc -p tsconfig.json" },
  "dependencies": { "@factory-floor/chat-model": "workspace:*" },
  "devDependencies": { "@types/node": "catalog:", "typescript": "catalog:", "vitest": "catalog:" }
}
```

- The name is `@factory-floor/chat-<dir>`, except `service/`, which is `@factory-floor/chat` (table below).
- There is no build step and no `dist/`. `exports` points at `.ts` source, because the floor runs TypeScript
  directly (`node --experimental-transform-types`).
  - Add subpaths when browser code needs a node-free entry. `chat-model` exports `./api`, `./protocol`, `./reader`,
    `./hc-port`, `./journal-contract` and `./decoder-base`.
- Versions come from the root `catalog:` and are exact. Workspace packages are `workspace:*`.
- Add a runtime dependency only when the package needs one. `chat-model` has none.
- A Cordis plugin package (only `plugin/`) does three things:
  - names `@deepseek-ai/cordis` as a `peerDependency` plus a `devDependency`;
  - goes into `packages/cli`'s `dependencies`, because the Loader resolves row names there;
  - keeps to one export style per module. A module with both default and named exports drops `inject` (S3 trap).
    `FiberState` is a const enum: never import it as a value.

`tsconfig.json`:

```json
{ "extends": "../../../tsconfig.base.json", "include": ["src", "test", "scripts", "vitest.config.ts"] }
```

`vitest.config.ts`: copy `model/vitest.config.ts` unchanged.
- Without it, `pnpm --filter <name> run test` finds the root config upward. It then resolves that config's globs
  against the package dir and finds no specs.
- `./check` and `scripts/land` still run the same files through the root config's `unit` project.

Layout:

- `src/index.ts`: the public entry.
- `test/*.spec.ts`: unit specs.
  - The scaffold's convention is `*.spec.ts`. Where plan P3's acceptance lines say `test/*.test.ts`, read
    `test/*.spec.ts`.
  - Count specs with `cat test/*.spec.ts | grep -c -E '^\s*(it|test)[.a-zA-Z]*\('`.
- `test/*.rt.spec.ts`: anything that starts an hc core, binds a socket under `/run/user` or boots the service. It
  runs only through `./check-runtime`, or under `runtime-test` with a private core (`packages/chat/e2e/README.md` shows how).
- `fixtures/`: synthetic, or Ovis's MIT fixtures. Never real transcript text.

Code style (from `tsconfig.base.json`):
- Local imports use `.ts` specifiers.
- Type-only imports say `import type`, because `verbatimModuleSyntax` is on.
- `noUncheckedIndexedAccess` is on.
- Prefer `as const` objects to enums.

Checks for each package:

```
scripts/with-node pnpm --filter @factory-floor/chat-<dir> run typecheck
scripts/with-node pnpm --filter @factory-floor/chat-<dir> run test
./check --quick      # what scripts/land runs: lineage-check, the workspace typecheck, the changed packages' specs
```

The workspace now covers the chat packages:
- `pnpm-workspace.yaml` matches `packages/chat/*` and `packages/experimental/*`.
- The root `tsconfig.json` includes their `src`, `test` and `scripts`, so the workspace typecheck covers them too.
- `./check --quick` treats any change under `packages/chat/` as one target (`packages/chat/`) and runs every chat spec.

## Provenance headers (plan P3 §3.4)

| Source | First line of the file | Also |
|---|---|---|
| Ovis | `// Derived from devswha/ovis@741a7f1d (MIT), <path in Ovis>`. When the file was changed, the next line says how. | a `LINEAGE.md` row (`devswha/ovis`, `741a7f1d`, the Ovis path, mode `verbatim`, `near-verbatim` or `port`) and a row in `third_party/ovis/NOTICE.md` |
| the author's M4b decoder spike (`journal/2026/11/20/measure-m1-m4/artifacts/M4b-journal-dsh-codex`) | `// From the M4b journal spike (2026-11-20), agent-journal/0-proposal.2` | nothing else: `scripts/lineage-check` polices only `Derived from` headers |

- Write the header with no space before `@`. The plan's text has `devswha/ovis @741a7f1d`, which
  `scripts/lineage-check` rejects as a malformed header. A `Derived from` header without its `LINEAGE.md` row fails
  `./check`.
- Deny messages, labels and seals say `factory-floor`, never `Ovis`.

## Package map

| Dir | npm name | WP | Role |
|---|---|---|---|
| `model/` | `@factory-floor/chat-model` | C0, C1 | card model (`protocol.ts`), journal contract, reader, hc and API interfaces; C1 added the projection, projector, paging, records, tool summaries |
| `reader-claude/` | `@factory-floor/chat-reader-claude` | C2 | Claude Code JSONL decoder, binding, launch decoration |
| `reader-codex/` | `@factory-floor/chat-reader-codex` | C3 | Codex rollout decoder and binding |
| `reader-dsh/` | `@factory-floor/chat-reader-dsh` | C3 | dsh v4 session log decoder and binding |
| `status/` | `@factory-floor/chat-status` | C4 | status, turn, seen and alert policy from OSC 7501 |
| `approvals/` | `@factory-floor/chat-approvals` | C5 | approval hub, relay, Claude per-launch `--settings` PermissionRequest hook |
| `send/` | `@factory-floor/chat-send` | C6 | per-worker send queue over `terminal.send`, never a blind retry |
| `web/` | `@factory-floor/chat-web` | C8 | `/chat/<worker>` page, routes, SSE, `createChatHandler`, `mountChat` |
| `service/` | `@factory-floor/chat` | C7 | `ChatService` (implements `ChatApi`) and the `chat-dev` server (`127.0.0.1:3182`) |
| `plugin/` | `@factory-floor/chat-plugin` | C9 | the Cordis plugins `chat` (headless: `ctx.chat`, the hc adapter, the launch call-site), `chat-commands` (`agency chat ls\|read`) and `chat-web` (the page mount) |
| `e2e/` | `@factory-floor/chat-e2e` | C10, C11, C12 | fake-claude, package-level and page-level runs in the hc sandbox, the real-Claude proof |
| `reader-pi/` | `@factory-floor/chat-reader-pi` | Y1 | pi transcript decoder |
| `reader-opencode/` | `@factory-floor/chat-reader-opencode` | Y2 | opencode session decoder, and the binding to its SQLite store through a row export (I3) |
| `reader-agy/` | `@factory-floor/chat-reader-agy` | Y3 | agy transcript decoder |
| `reader-grok/` | `@factory-floor/chat-reader-grok` | Y4 | grok transcript decoder |
| `text/` | `@factory-floor/chat-text` | Y5 | conversation as plain terminal text |
| `redact/` | `@factory-floor/chat-redact` | Y9 | structure-preserving transcript redactor |
| `invariants/` | `@factory-floor/chat-invariants` | Y17 | chunking, resume and determinism over every reader fixture |
| `cli/` | `@factory-floor/chat-cli` | Y21 | `ls`, `show`, `send`, `url`, `seen` verbs over the chat HTTP API |

Experimental packages of this plan live in `packages/experimental/`:
- Y7's `workflow-cordis/` became the floor's workflow contract: it moved to `packages/workflow-engine/`, as
  `@factory-floor/workflow-engine` (WK).
- `interpreter-cordis/` is `@factory-floor/interpreter-cordis` (Y27).
- Plan P3 also placed hc-typegen there (Y6). The orchestrator dropped Y6: the floor track does it as F3.

## What `chat-model` holds (C0)

| File | What |
|---|---|
| `src/protocol.ts` | Ovis's card model: `ConversationTurn`, `ConversationPart` (text, thinking, skill, tool, image, compact, notice, shell), `ConversationMetadata`, `ConversationResponse` |
| `src/journal-contract.ts` | the author's journal contract `agent-journal/0-proposal.2`: events, `JournalChange` (replace, prepend, append, settle-assistant), `JournalWindow`, `paginate`, `JournalDecoder` |
| `src/decoder-base.ts` | the spike's `LineDecoder` (byte-split framing, seq, held drafts, checkpoints) and helpers (`textKey`, `asObj`, ...) |
| `src/reader.ts` | `HarnessReader`, `TranscriptRef`, `WorkerProbe`, `LaunchPlan`, `HarnessId` |
| `src/hc-port.ts` | `HcLike`, `HcTerminalLike`, `HcStatus`, `HcForeground`, `HcEventLike`, `HcEventDataMap`, `HcCallError` |
| `src/api.ts` | `ChatApi`, `WorkerCard`, `ChatSnapshot`, `ChatEvent`, `TurnChange`, `SendState`, `PendingSend`, `SendReceipt`, `ApprovalCard`, `Alert`, the shared limits |

`hc-port.ts` follows the herdr-core v0.1.22 schema, not the plan's draft. Its header lists the corrections:
- A terminal is `address` (`t7`), not `id`.
- There is no `finished` object: use `state`, `reason`, `exit_code`, `signal` and `finished_ms`.
- `name` and `pid` are nullable.
- `labels`, `argv`, `cwd` and `state` are always present.

Our own `WorkerCard.id` and `WorkerProbe.id` keep the name `id` and hold that address.

## What C1 added to `chat-model`

| File | What |
|---|---|
| `src/project.ts` | `entriesToTurns(entries)` and `projectEntries(entries)` (turns, anchors, metadata, title): the journal-to-card fold `foldEvent` plus `overlayLive` for live chunk rows. The mapping rules are at the top of the file |
| `src/projector.ts` | `Projector`: `apply(change)` / `applyAll(changes)` return `TurnChange[]`; `turns()`, `metadata()`, `title()`, `historyId()`, `page()`, `conversation(source)` |
| `src/paging.ts` | `pageTurns`, `encodeCursor` / `decodeCursor`, `clampPrompts`, `HistoryChangedError` (`code` `history_changed`, `status` 409), `isHistoryChanged` |
| `src/records.ts` | Ovis `hcNotes`, `withHcNotes`, `isContextClear`, plus `isClearEnvelope(text)` |
| `src/tool-summary.ts`, `src/ask-questions.ts` | Ovis `toolSummary`, `trimOutput`, `askedQuestions` |
| `src/limits.ts` | the projection's own bounds (`TOOL_INPUT_CHARS`, `EDIT_TEXT_CHARS`, `NOTICE_CHARS`, `SHELL_OUTPUT_CHARS`, `cut`) |
| `fixtures/projection/*.json` | hand-written journal changes with the cards they must give |

How a service uses it (C7):
- One `Projector` per followed transcript, `new Projector({ historyBase: '<dev>:<ino>' })`. Feed it every decoder
  output with `applyAll(decoder.feed(bytes))`; send each returned `TurnChange` as a `conversation` ChatEvent.
- A snapshot is `projector.conversation(reader.source, { before, limit })`. A stale or foreign `before` throws
  `HistoryChangedError`: answer 409. A page with `needsOlder` reached the first turn held while older bytes exist:
  decode them, `apply({ kind: 'prepend', entries }, hasMore)`, and page again.
- A `replace` TurnChange carries every turn held; a client may instead refetch the newest page.
- The history id changes on a journal `replace` and on a /clear, never on append, settle or prepend.
- A `notice` event may carry an additive `text` string. The projection shows it, or else shows a known kind or a
  warning-level notice as a label, and drops the rest.

## Rules that bind every chat package (plan P3 §4, short form)

- Readers open harness stores read-only.
  - Never write in `~/.claude*`, `~/.codex` or `~/.dsh`, or in a chat transcript.
  - Never install a hook in a global `settings.json`. The approval hook lives in a private per-launch
    `--settings` file.
- Never blind-retry a send. A timeout or a lost connection after the write is `uncertain`.
- Never `terminal.read` with `lines > 0` on an alternate screen. Chat reads transcripts, not screens.
- Anything that talks to an hc core runs inside `runtime-test` with a private core, never against a running one.
- No chat code binds port 3082. The dev port is 3182 on `127.0.0.1`.
