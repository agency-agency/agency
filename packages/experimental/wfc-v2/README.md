# `@factory-floor/wfc-v2`: the vendored interpreter on a Cordis backend

Experimental (plan P4, WF-A, variant V2).

## Design
- The interpreter is `runWorkflow` from `@factory-floor/workflow`. It is imported and runs unchanged, so its
  identity rules (chain keys, cid, lanes, the measured resume rule) are the reference's by construction.
- Cordis supplies the interpreter's two seams, through a service `ctx.wfcV2` that injects `store` and
  `wfcV2Executor`:
  - **Backend.** Every admitted call goes through the `wfc-v2/agent-launch` waterfall and ends in
    `ctx.wfcV2Executor.launch(call)`. A listener may rewrite the call (a recipe, a model) and calls `next()`. This
    is the workflow-level form of the floor's `floor/worker-launch` seam.
  - **Journal.** Every line is written to the store's kv at `V2KV.journal(run, seq)` (`wfc-v2-journal:`), with seq zero-padded,
    then emitted as `wfc-v2/journal`. A run record goes to `V2KV.run(run)`. V2 owns these families: the
    `KV.workflow.*` families belong to the floor's Workflow Source.
- Resume (`resume: true`) reads the run's lines back from the kv and hands them to the interpreter as
  `resumeFrom`. A fresh floor on the same state dir therefore resumes a run by id (see the spec).
- `wfcV2Executor` stands for the floor's executor (hc terminals). Here its config names the harness's backend.

## Trade-offs
- Most fidelity for the least code: about 190 lines, and every measured interpreter behaviour comes for free.
- Cordis sits only at the edges. The interpreter's own semaphore and realm still schedule the calls, so a call is
  not a fiber and cannot be cancelled through Cordis disposal.
- One synchronous SQLite write per journal line, on the call's completion path. That is cheap at this scale; a
  large fan-out would want batching.
- The kv journal is the durable copy. `wfc-v2/journal` listeners (the harness's sink, a UI) are projections of it.
- Moving to "actual Cordis" this way changes nothing about scripts or journals. It is the lowest-risk migration
  step, but also the least native one.

Acceptance: `packages/experimental/wfc-harness/scripts/wfc-accept packages/experimental/wfc-v2`
