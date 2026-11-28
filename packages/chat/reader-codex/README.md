# @factory-floor/chat-reader-codex

The Codex rollout reader (plan P3 C3). It finds the rollout file of a worker's Codex
(`~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`, or under `CODEX_HOME`) and decodes it into the agent journal contract
(`@factory-floor/chat-model`). `codexReader` is the `HarnessReader` that `ChatService` registers.

## Exports

| Export | What |
|---|---|
| `codexReader` | The reader: `harness: 'codex'`, `source: 'codex-rollout'`. It detects a worker by the OSC 7501 `app` `codex`, or by a Codex process argv. |
| `codexDecoderFor(ref, checkpoint?)` | A decoder for one bound rollout, its stream id naming the thread |
| `CodexRolloutDecoder`, `CodexDecoderState`, `promptBlocks` | The decoder: feed, finish, checkpoint, resume |
| `locateCodex`, `CodexLocate`, `openRollouts`, `rolloutsSince`, `findRolloutByThread`, `readRolloutHeader`, `codexHomeOf`, `isCodexProcess`, `resumedThread` | The binding |
| `contextOnly`, `questionReply`, `imageEnvelope`, `codexCallFailed`, `codexTurnEnd` | Ovis's pure rollout rules |
| `withoutMemoryCitations` | Strips Codex's `<oai-mem-citation>` metadata from answers |

## Rules

- **Read-only.** Nothing here writes in a Codex store.
- **Locate order.** First the binding label (a thread fixed earlier). Then the one interactive rollout held open in
  the terminal's Codex process tree. Then the thread a `codex resume <thread>` names. Else the only rollout of the
  worker's folder whose header time is at or after that Codex's start. Two candidates, or none yet, bind nothing.
  The service stores the thread in the label, so the match is fixed at first sight.
- **Measured on codex 0.169.0 (26 Nov).** The TUI holds no rollout itself. Its child `codex app-server
  --managed-daemon` holds the rollout and `thread-writer-locks/<thread>.lock`. That daemon serves every TUI of its
  `CODEX_HOME`, so it may hold several rollouts, and the header rule picks among them.
- **No client id echo.** A prompt typed through `terminal.send` carries no client id, so send evidence is matched by
  text.
- Not yet run under hc on the floor: the measurements above came from a TUI outside it.

## Tests

```sh
scripts/with-node pnpm --filter @factory-floor/chat-reader-codex run test
```

`test/ovis-port/` ports Ovis's rollout cases.

## Provenance

The decoder's skeleton is the author's M4b journal spike (`codex-decoder.ts`, 20 Nov 2026). Ovis's rollout rules were ported
into it from `devswha/ovis@741a7f1d` (MIT), `server/codex.ts`. Each file's header and `LINEAGE.md` say what changed.
