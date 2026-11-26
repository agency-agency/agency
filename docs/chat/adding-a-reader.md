# Adding a reader for a new harness

This page walks through adding a reader. Read the harness contract first (`harness-contract.md`, next to this
page). The pi and grok readers are small, complete examples. Copy their shape.

## 1. Create the package

Make a directory `packages/chat/reader-<harness>`. Copy the package template from `packages/chat/README.md`. That
means `package.json`, `tsconfig.json` and `vitest.config.ts`. Name the package `@factory-floor/chat-reader-<harness>`.
Depend on `@factory-floor/chat-model` with `workspace:*`. Add no other runtime dependency unless the format needs one.
Run `pnpm install` and commit the lockfile change with the package.

## 2. Study the store, then write fixtures

Find out how the harness stores a session. Is it one file per session? Is it one JSON record per line? Does it
rewrite old records, or only append? Does it have a version field? Write this down in the package README.

Then write fixtures. Use made-up text such as "list the files". Build each fixture in the test from small object
literals. A donor's own MIT test fixtures may be copied whole, with a row in `LINEAGE.md`. A real transcript is never
copied, quoted or committed, not even a redacted one, unless it went through the redactor and a person checked it.

## 3. Write the state type

The decoder's state extends `BaseState`. Add only what the decoder must remember between records: the current
turn number, whether a turn is open, the step number, the call ids still waiting for a result. Keep it plain JSON.
Use records and arrays, not maps or sets, because `checkpoint` is serialised with JSON.

Write a function that returns a fresh state. Start from `emptyStats` for the counts and `seq` 0.

## 4. Write the decoder

For a line-based store, extend `LineDecoder`. Implement three methods:

- `record` is called once per parsed JSON line. Blank and malformed lines never reach it.
- `timeOf` returns a record's time in Unix milliseconds, or `NaN`.
- `atEnd` runs at `finish`. Flush anything you were holding and set `turnsOpenAtEnd` in the stats.

Inside `record`, use the base class helpers:

- `kind` counts every record exactly once, as mapped, skipped or unknown. Count by record type, or by type and
  subtype.
- `emit` produces one journal event. Its `data` must match `JournalEventMap` for that type exactly. Give each event
  a stable `id` built from the record's own id or its line number. It must not change with how the bytes were split.
- `extra` counts anything else worth knowing, such as a rewrite or a branch move.
- `hold` and `release` delay events while a turn's origin is still unknown. Use them only when the format needs it.

Map each harness rule to events. A prompt opens a turn with `turn/start`, then `user/message`. An answer is
`assistant/message`, followed by one `tool/call` per call. A result is `tool/result` with the same `callId`. The
harness's own end marker closes the turn with `turn/end`. When a new prompt arrives while a turn is open, close it
with the reason `unterminated`.

If the format can become unreadable, fail closed. Emit one `notice` that says why, set a flag in the state, and skip
every later record.

## 5. Write the reader object

Export a `HarnessReader`. Set `harness`, `source` and `echoesClientId`. Write `detect` from the executable name in
`argv` and the `app` word of the terminal status. Write `locate` read-only, or return `undefined` until binding is
done. Add `decorateLaunch` only if the harness takes a flag that names its session. Make `createDecoder` resume from
a checkpoint when it is given one.

## 6. Mark ported code

If you port rules from a donor, the file starts with the header line
`// Derived from <owner>/<repo>@<pin> (<licence>), <donor path>`, and a second line that says how it changed. Add
the matching row to `LINEAGE.md`. For Ovis, also add a row to `third_party/ovis/NOTICE.md`. The lineage check in
`./check` fails a header without its row.

## 7. The test checklist

Write the specs in `test/*.spec.ts`. Every reader has these:

1. **One test per rule.** Each mapping rule gets its own case, with the exact events it should produce.
2. **Hidden things stay hidden.** A system prompt or a hidden record never appears in any event.
3. **Any byte split.** Feed the fixture whole, then in chunks of 1, 5 and 64 bytes. Apply every change to a
   `JournalWindow`. The durable events must be equal.
4. **Checkpoint resume.** For every line boundary, feed up to it and take the checkpoint through a JSON round trip.
   Build a new decoder from it and feed the rest from `consumedTo`. The events, `seq` included, must equal a
   one-shot run.
5. **Stats.** A malformed line is counted in `malformed`. An unknown record type is counted as unknown in `byKind`.
   Tool calls, results and orphan results are counted.
6. **Detect.** True for the harness binary and the status app. False for a plain shell such as fish.
7. **Fail closed**, when the format has a way to become unreadable.

Then write a corpus check script in `bin/`. It reads the newest N files of a real store, read-only. It prints only
counts: files, records, decode errors, and the names of unknown record types. It never prints message text and
writes nothing. Run it once by hand. Add each unknown type it finds to the decoder, or list it in the package's
`NOT-PORTED.md`.

## Done when

- `pnpm --filter <package> run typecheck` and `pnpm --filter <package> run test` pass.
- `./check --quick` passes: lineage, the workspace typecheck and the chat specs.
- `NOT-PORTED.md` lists what the donor does that your decoder does not.
- The corpus check reports no unknown types, or the receipt lists them.
