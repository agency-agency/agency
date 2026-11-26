# `@factory-floor/wfc-y7`: Y7's engine seam, scored

Experimental (plan P4, WJ). This is not a new variant. It is the adapter the judge needed to score P3's Y7 spike
(`@factory-floor/workflow-engine` since WK, the `WorkflowEngine` service) on `wfc-harness`. Y7 defines the seam and has no
interpreter of its own, so this package plugs the vendored interpreter into it, unchanged, as its `WorkflowProvider`.

## Design

- `interpreterProvider({ backend, journal, resumeFrom, run, finished })` is a `WorkflowProvider`. Its `start()` calls
  `runWorkflow` from `@factory-floor/workflow` with the engine's `request.id` as the run id.
- `engineSink` (in `@factory-floor/workflow-engine` since WK) maps the interpreter's `EventSink` onto Y7's events:
  - `phase` becomes `workflow/phase`, and `log` becomes `workflow/log`;
  - the first `agent_started` of a call becomes `workflow/agent-start` (one per logical call, not per attempt);
  - `agent_done` becomes `workflow/agent-end`, with outcome `ok` or `failed`;
  - a resume hit, a replayed failure or a budget refusal starts no agent and emits neither;
  - `run_start`/`run_end` are dropped, because the engine owns `workflow/start` and `workflow/end`.
- The resume input stays inside the provider (`resumeFrom(request)`), as the floor's Workflow Source keeps it in the
  store. `WorkflowStartRequest` is not widened.
- `cancel()` aborts at the Backend, since the interpreter takes no signal. Every call in flight or still to come
  answers `{ error: "aborted: <reason>" }`, the script ends on nulls, and the engine reports `cancelled`. The journal
  closes each open start with a `failed` line, which `retryableFailure` retries on a resume.
- `terminal` and `assignment` are empty: the interpreter does not know them, and the floor's executor binds them.

## The production path (I4)

`test/floor-runner.ts` is a second runner over the same engine, in the floor Workflow Source's shape rather than Y7's:
the provider registered under its Context, a `RunFiber` per run whose disposal cancels it (`req.signal` disposes it), and
a cancel that parks (no answer and no journal line after the abort; the engine settles `cancelled` at once).
`WFC_FLOOR_MODES=1` runs every fixture in the Source's fixed content/replay modes. Score it with
`wfc-accept packages/experimental/wfc-y7 --runner packages/experimental/wfc-y7/test/floor-runner.ts --all`.

## Trade-offs

- Identity (chain keys, cid, lanes, both resume modes) is the interpreter's by construction, as in V2.
- The event seam is Y7's, a typed Cordis contract that a UI, a tracer or the journal can listen to without touching
  the run. It is the shape V3 and V4 reach by re-implementing the host; here it costs about 140 lines (`src/provider.ts`).
- Cancellation is cooperative at the Backend. The script still runs to its end (on nulls), so a cancelled run spends
  no more agents but does execute its remaining plain code.
- One provider per engine (Y7's rule). Per-run inputs (the journal, the resume text) arrive through callbacks keyed by
  the request, not through the request itself.

Acceptance: `packages/experimental/wfc-harness/scripts/wfc-accept packages/experimental/wfc-y7` (5/5), and
`scripts/with-node pnpm -s vitest run packages/experimental/wfc-y7` (4 specs: the score, the event mapping, a failure
and a resume, cancellation and a resume).
