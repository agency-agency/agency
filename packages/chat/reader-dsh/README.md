# @factory-floor/chat-reader-dsh

The dsh session log v4 reader (plan P3 C3). It finds the session log of a worker's dsh
(`~/.dsh/sessions/--<project>--/<session>/session.v4.jsonl`, or under `DSH_HOME`) and decodes it into the agent
journal contract (`@factory-floor/chat-model`). `dshReader` is the `HarnessReader` that `ChatService` registers.

## Exports

| Export | What |
|---|---|
| `dshReader` | The reader: `harness: 'dsh'`, `source: 'dsh-v4'` |
| `locateDsh(probe)`, `DshLocate` | Where a worker's log is: `bound`, `not-started`, or `unavailable` with a reason for the page header and the log |
| `dshCandidates(probe)` | The dsh processes of a terminal: hc's foreground process, then those below it in its job (dsh-tui shims) |
| `dshDecoderFor(ref, checkpoint?)` | A decoder for one bound log. A header naming another session is refused. |
| `DshLogDecoder`, `DshDecoderState`, `DshUnavailable` | The decoder: feed, finish, checkpoint, resume |
| `resolveDshTranscript`, `findDshSession`, `dshSessionsDirectory`, `authorizeDshTranscript`, `isDshProcess`, `readDshLog`, `DshNotStarted`, `DshTranscriptUnavailable` | The store half: the store root, the launcher match, the lock binding, zstd frames, the read |
| `KNOWN_DSH` | The 63 event types of DSH 0.2.2-rc.3, so the decoder can tell a known but unmapped type from an unknown one |

## Rules

- **Read-only.** Nothing here writes in a dsh store. The procfs probes never write, signal or spawn.
- **Locate order.** First the binding labels (`floor.chat.session`, and `floor.chat.config` when the store root is
  not the process's own). Then the session lock the dsh process holds open. It never guesses from modification
  times.
- **Fail closed.** The decoder checks the header, the version, delegation, seq contiguity, surface, content and tool
  pairing. A log that breaks one is reported unavailable instead of decoded wrong.
- **No client id echo.** dsh echoes a client id only for prompts sent through its own RPC, and the floor types into
  the TUI.
- Linux only: the binding reads `/proc`.
- Not yet run under hc on the floor. The format facts came from 44 closed DSH 0.2.x logs.

## Tests

```sh
scripts/with-node pnpm --filter @factory-floor/chat-reader-dsh run test
```

## Provenance

The decoder's skeleton is the author's M4b journal spike (`dsh-decoder.ts`, 20 Nov 2026), and `known.ts` is copied from it.
Ovis's fail-closed rules and its binding half come from `devswha/ovis@741a7f1d` (MIT): `server/dsh.ts` and
`server/omp-process.ts`. The foreground-job walk is `@factory-floor/hc-client`'s, re-exported with its `sameGroup`
option.
