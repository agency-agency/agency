---
description: "The floor's workflow contract: the workflowEngine Cordis service, its six workflow/* events, one provider at a time, and the sink that maps the vendored interpreter's run events onto them."
kind: "package-reference"
---

# @factory-floor/workflow-engine

The `workflowEngine` service: one place every workflow run starts and every observer watches. It runs nothing itself. A provider runs the script; the engine names the run, counts its agents, emits its `workflow/*` events, and settles it exactly once. On the floor the provider is the workflow Source (`source-workflow`), which runs the vendored interpreter (`@factory-floor/workflow`) over node Tickets.

## Service (`@factory-floor/workflow-engine/service`)

`engine.ts` default-exports `WorkflowEngine`; a profile's row names `@factory-floor/workflow-engine/service`, and the service is `ctx.workflowEngine`. The package root also exports it by name, with the types and the interpreter mapping below.

| Member | What it does |
| --- | --- |
| `registerProvider(provider, ownerCtx?)` | Makes `provider` the one that runs scripts. A second registration while one is held throws. Returns the disposer; with `ownerCtx` the registration is that context's effect and goes with it. |
| `start(request)` | Starts a run and returns it at once. `request.id` names it (the Source passes its own `wf-` id), else a UUID does. A start naming a run that is still open and unsettled returns that run and starts nothing; one naming a settled open run starts a new run under the id. With no provider the run settles `error`, `NO_PROVIDER`. |
| `runs()` | The runs not yet disposed, settled or not. |

The engine's own disposal cancels every open run and waits for each to settle, so nothing a provider journals outlives the service. `WorkflowError` (`code`, `fatal`) is the typed failure: `start` throws one (`INVALID_ARGUMENT`) for an empty run id, and a provider that throws one from `start` settles its run with that code in place of `RUN_FAILED`.

A run (`WorkflowRun`) has `id`, `meta`, `result`, `cancel(reason?)` and `dispose()`. `result` never rejects: a provider that throws or rejects settles it `error`, `RUN_FAILED`; a cancel, an aborted `request.signal` or the engine's own disposal settles it `cancelled`, whatever the provider answers afterwards. `dispose()` lets the engine forget the run, cancels it first when it has not settled, and returns a promise that settles once the run has, so the holder calls it on every path (awaiting it is the donor's "wait for cleanup").

## Events

`workflow/start`, `workflow/phase`, `workflow/log`, `workflow/agent-start`, `workflow/agent-end`, `workflow/end`, each with the run's `{ id, meta }`. One `workflow/end` follows each `workflow/start`, when `result` settles. A run that ends other than `completed` gets a `cancelled` agent-end for every agent still open, before its end. Each listener's throw or rejection is logged and contained: a listener never fails a run or starves another.

A provider emits through the `emit` the engine hands it. The engine drops a provider's own `workflow/start` and `workflow/end`, and everything after the run settled.

## The interpreter seen through the engine (`engineSink`, `engineMeta`)

A provider that runs `runWorkflow` passes `engineSink(info, emit)` as the run's `events`. The sink only observes, so keys, cids and the journal stay the interpreter's own:

- one `agent-start` per logical `agent()` call, at its first attempt, and one `agent-end` when it settles: `ok` for a value, `failed` for a null or a failure;
- a call a resume answers from the journal, a replayed failure and a budget refusal start no agent and emit neither;
- `phase` and `log` pass through; `run_start` and `run_end` are dropped, nested runs' included;
- `terminal` and `assignment` are empty: the interpreter does not know them.

`engineMeta(script)` is the engine's meta from the interpreter's own parse of the script's `export const meta`; it throws as the interpreter would.

## What the engine does not do

It holds no queue and bounds nothing: how many of a run's nodes work at once is the floor's admission, by rule, not the engine's. `maxTotalAgents` and `budgetTotal` on a start request are the dialect's per-run lifetime budgets, handed to the provider unchanged. It schedules nothing and keeps nothing across a restart: the Source keeps each run's script, arguments and journal in the floor's Store and starts its unfinished runs again when it starts.

## Known Limitations and Deferred Work

- `request.parent` (`{ ticket?, assignment? }`) is carried and never read: the floor's runs start from a person's request, not from a worker's turn.
- The floor's provider reads a run's agent budget (`maxTotalAgents`) and token budget (`budgetTotal`) from the start request, which the Source fills from the run's record when it drives it; its arguments and recipe it reads from that record.
- Disposal waits without a bound for each provider to settle a cancelled run; a provider that never settles holds the disposal.

The Y7 spike's findings that led to this shape are in `docs/experimental/workflow-cordis.md` and in this package's git history (`FINDINGS.md`).
