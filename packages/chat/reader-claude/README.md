# @factory-floor/chat-reader-claude

The Claude Code reader (plan P3 C2). It finds a worker's Claude transcript, decodes the JSONL into the agent journal
contract (`@factory-floor/chat-model`), and decorates a floor launch so the transcript path is known before Claude
writes its first byte. `claudeReader` is the `HarnessReader` that `ChatService` registers.

## Exports

| Export | What |
|---|---|
| `claudeReader`, `createClaudeReader(opts)` | The reader: `harness: 'claude'`, `source: 'claude-jsonl'`. It detects a worker by the OSC 7501 `app` `claude-code`, or by a `claude` argv0. |
| `CLAUDE_APP`, `CLAUDE_SOURCE`, `claudeStream` | The 7501 app word, the source name, and the journal stream id of a session (or of a subagent file) |
| `ClaudeJsonlDecoder`, `ClaudeDecoderState`, `durableEvents` | The decoder: feed, finish, checkpoint, byte-offset resume, Turn and Step bounds. The open response is held as live rows until it settles. |
| `locateClaude`, `findTranscript`, `claudeProjectDir`, `transcriptPath`, `readSessionFile` | The binding: where a worker's transcript is |
| `decorateClaudeLaunch`, `isClaudeArgv`, `namesSession` | Launch decoration: `--session-id <uuid>` right after `claude` |
| `claude-rules.ts`, `peer-rules.ts`, `metadata-rules.ts` | Ovis's record rules: the stop mark, bash and local-command envelopes, terminal control stripping, pastes, notices, task notifications, turn ends, `/clear`, peer notices, settings and permission mode |

## Rules

- **Read-only.** Nothing here writes, creates or renames a file in a Claude store (`~/.claude` or
  `CLAUDE_CONFIG_DIR`).
- **Locate order.** First the binding labels the floor wrote at launch (`floor.chat.session`, `floor.chat.config`).
  Then the session file of hc's foreground pid (`sessions/<pid>.json`, checked against `/proc/<pid>/stat`), with
  that process's own `CLAUDE_CONFIG_DIR`, else `~/.claude`. A labelled session whose file does not exist yet still
  answers its expected path, since Claude creates the file at the first prompt.
- **Launch.** `--session-id` is added only when argv0 is `claude` and no session option is present. `namesSession`
  counts `--session-id`, `--resume`, `-r`, `--continue` and `-c`. Decoration never throws: a launch must not fail
  because chat could not decorate it.
- Linux only: the binding reads `/proc`.

## Tests

```sh
scripts/with-node pnpm --filter @factory-floor/chat-reader-claude run test
```

`test/golden/` holds decoded fixtures. `test/ovis-port-a/` and `test/ovis-port-b/` port Ovis's cases, with their gaps
listed in each `GAPS.md`.

## Provenance

The decoder's skeleton is the author's M4b journal spike (`claude-decoder.ts`, 20 Nov 2026). Ovis's rules were ported into
it from `devswha/ovis@741a7f1d` (MIT): `server/claude-transcript.ts`, `server/transcript-records.ts`,
`server/conversation-metadata.ts`, `server/claude-store.ts`. Each file's header and `LINEAGE.md` say what changed.
