# The harness reader contract

A worker on the floor runs an agent harness: Claude Code, Codex, dsh, pi, opencode, agy or grok. Each harness keeps
its own transcript in its own format. The chat page needs one shape for all of them. A **reader** is the piece that
bridges the two. There is one reader per harness, each in its own package under `packages/chat/`.

A reader does two jobs. It finds a worker's transcript. Then it decodes that transcript into the author's agent journal
contract (`JOURNAL_FORMAT`, defined in `journal-contract.ts`). The chat service never reads a harness format
itself. It reads journals, and turns them into cards.

## What a reader provides

A reader is an object that satisfies `HarnessReader` (in `reader.ts`). It has three fields and up to four methods.

- `harness` is the `HarnessId`, such as `'claude'` or `'pi'`.
- `source` names the format for people, such as `'claude-jsonl'`. The page header shows it, and it becomes the
  `source` of the `ConversationResponse`.
- `echoesClientId` says whether the harness writes a send id that the floor chose back into its transcript. Claude
  Code does not. When it is false, the send queue matches a sent prompt by its text instead.

The methods:

- `detect` takes a `WorkerProbe` and answers whether this reader handles that worker. A probe holds what the chat
  service knows of the worker's terminal: its `argv`, `cwd`, `pid`, its `labels`, and the `app` word the program
  reported in its terminal status. Detection should be cheap and should not read files.
- `locate` takes the same probe and returns a `TranscriptRef`, or `undefined` when it cannot tell yet. A ref names
  the `path`, the `sessionId` and, where it matters, the `configDir` and `cwd`. Locating is read-only.
- `decorateLaunch` is optional. The floor calls it before it starts a worker, with the `LaunchPlan` (`argv`, `env`,
  `cwd`). A reader may add what it needs to find the transcript later. The Claude reader adds a session id. It
  returns the new plan and, when it can, the ref. It must never make a launch fail.
- `createDecoder` returns a fresh `JournalDecoder`, or one resumed from a checkpoint.

## The decoder

A `JournalDecoder` turns the bytes of a transcript into journal changes. It has four methods.

- `feed` takes any slice of bytes. A record may be split across two calls. The output must not depend on where the
  splits fall.
- `finish` says the input has ended for now. A decoder flushes what it was holding.
- `checkpoint` returns the decoder's state as plain JSON. A decoder built from that state continues exactly where
  the first one stopped. The next byte to feed is the state's `consumedTo`.
- `stats` returns a `DecoderStats`: counts only, never message text. It counts records, bytes, malformed lines,
  record kinds (mapped, skipped, unknown) and events.

Each call returns a list of `JournalChange` values. There are four verbs: `replace`, `prepend`, `append` and
`settle-assistant`. Most decoders only `append`. A consumer applies the changes to a `JournalWindow`, which keeps
the entries in order and counts a `revision` per change.

Most transcripts are one JSON record per line. Those decoders extend `LineDecoder` from `decoder-base.ts`. It does
the framing, the contiguous `seq` numbers, the counts and the checkpoint.

## The journal events

Every event is a `JournalEvent` with a `type`, a `seq`, a `time`, a stable `id`, a `stream` and its `data`. The
types come from `JournalEventMap`:

- `turn/start` and `turn/end` open and close a turn. The `TurnOrigin` says who started it. The `TurnEndReason` says
  how it ended.
- `step/start` and `step/end` bracket one model call.
- `user/message` is a prompt, with its `placement` and `correlation`.
- `assistant/message` is an answer. Its `content` holds text, reasoning and tool-use blocks.
- `assistant/attempt` is a model call that left no message, such as an API error.
- `tool/call` and `tool/result` are a call and its answer, matched by `callId`.
- `tool/activity` is work a tool did outside the model's message.
- `subagent/link` points from a parent stream to a child stream.
- `compaction/start`, `compaction/end`, `compaction/prune` and `compaction/summary` record context compaction.
- `command/run` and `command/done` are commands the user ran without the model.
- `inbox/op` tracks the queue of prompts typed while the agent works.
- `context/inject` is context the harness added that nobody typed.
- `approval/asked` and `approval/decided` record a permission prompt.
- `plan/update` replaces a plan or todo list as a whole.
- `settings/change` is a setting that took effect, such as the model.
- `session/title`, `schedule/fire` and `notice` carry the rest.

A reader emits only what its transcript really records. It leaves the rest out.

## The rules

- **Read-only.** A reader never writes, appends to, truncates or renames anything in a harness store, and never
  edits a transcript. It opens files for reading only.
- **Fail closed.** On a format or version it does not know, a decoder stops. It emits a `notice` that says why and
  reads nothing more. It never guesses at a history it cannot rebuild. A record kind it does not know is counted
  as unknown in `stats`, so a corpus check can find it.
- **No screen scraping.** Chat reads transcripts, not screens. A reader never reads a terminal's screen to recover
  a conversation.
- **Status is not in the transcript.** Whether a worker is working, blocked or done comes from its OSC 7501
  terminal status, which hc reports. A reader does not infer status from a transcript.
- **Synthetic fixtures.** Tests use made-up text, or fixtures from a donor's own MIT test data. Real transcripts
  are never committed.
- **Provenance.** Code ported from a donor carries its header line and a `LINEAGE.md` row.

## From journal to cards

The page does not draw journal events. It draws cards. A card is a `ConversationTurn`: a `role`, a time, and a list
of `ConversationPart` values. The part kinds are text, thinking, tool, notice, compact, shell, image and skill.

`entriesToTurns` maps journal entries to turns in one pass. The `Projector` does the same incrementally. It applies
each `JournalChange` and reports how the turns changed. Both give the same turns for the same entries. A prompt
opens a user turn. Answers, reasoning and tool calls of one journal turn merge into one assistant turn. A tool
result fills in the output of its tool part. Notices, compactions and commands become their own parts. Settings
feed the `ConversationMetadata`.

The chat service pages the turns with `pageTurns`. It sends them to the page in a `ConversationResponse`, inside a
`ChatSnapshot`, and then as `ChatEvent` updates while the page follows the worker.
