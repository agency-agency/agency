# `@factory-floor/wfc-v3`: an event-sourced workflow service

Experimental (plan P4, WF-A, variant V3).

## Design
- `ctx.wfcV3` runs a script as a stream of events: `wfc-v3/started`, `node-admit`, `node-result`, `node-failed`,
  `done`. Each one is pushed onto the run's log and emitted on ctx synchronously. The run writes nothing else.
- The journal is a projection. `JournalProjection` is a plugin that listens to one run's events and appends
  `projectLine(e)` to a sink. Its listeners go away with its fiber.
- Resume is replay. `run(..., { replay })` folds the earlier events (`fold`: results, admit counts, failures) and
  applies the reference's longest-unchanged-prefix rule to that state.
- A Claude Code `journal.jsonl` becomes events through `eventsFromJournal`, the inverse of the projection. The
  harness's own resume therefore goes file, then events, then fold.
- Reused from `@factory-floor/workflow`, not copied: `compileInRealm` (the realm and its combinators),
  `extractMeta`, `chainKey`, the validators and `Semaphore`. The host is the reference bridge with journal appends
  replaced by `record(event)`.

## Trade-offs
- The event log is the source of truth, so any number of projections (journal, UI, metrics, the store's event log)
  can listen without touching the runner.
- Inverting the projection only works for the line types it knows. Extension fields (`cid`, `lane`, `tokens`) are
  not carried, so a journal round trip loses them.
- The log is in memory. A floor would persist it, for instance as `FloorEvent` rows in the store's event log, and
  then resume a run by id after a restart.
- Emit is synchronous, so a slow listener slows the run. That is also what keeps fixture b's completion order: no
  macrotask is added.
- No fibers per call: cancelling a run needs an abort signal of its own (V1 gets one from disposal).

Acceptance: `packages/experimental/wfc-harness/scripts/wfc-accept packages/experimental/wfc-v3`
