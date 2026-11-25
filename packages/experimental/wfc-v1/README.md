# `@factory-floor/wfc-v1`: nodes as plugins

Experimental (plan P4, WF-A, variant V1). A Claude Code Workflow script runs as a tree of Cordis fibers.

## Design

- A run is a fiber of `RunNode`, plugged under the caller's ctx (or a fresh root). `start(script, options)` returns
  `{ fiber, done }`; `run()` awaits `done`.
- The realm, the meta parser, the chain key, the journal reader and the schema checks are imported from
  `@factory-floor/workflow` (`compileInRealm`, `extractMeta`, `chainKey`, `parseJournal`, `compileValidator`). The realm
  keeps `parallel()` and `pipeline()`, and tags each call made inside one with its lane (`/1:2`).
- Every lane prefix becomes a `GroupNode` fiber, created on its first call, under the group of the enclosing prefix. A
  nested `workflow()` child gets a `GroupNode` (`workflow:<ref>#<n>`) under the run, with its own lane map.
- Every `agent()` call that is not a resume hit is an `AgentNode` fiber under its group. Its `apply` is synchronous:
  it starts the call, and its `ctx.effect` cleanup is the cancellation. (Measured: disposing a fiber whose async
  `apply` is pending waits for it, so an apply that awaited the backend would make the run uncancellable.)
- Disposing the run fiber disposes the tree (reverse effects). Pending calls reject, later backend answers are
  dropped, and the outcome is `failed` with `Error: wfc-v1: run disposed`.
- Keys, resume (the longest unchanged prefix) and journal lines are the reference interpreter's. A call's value goes
  back to the script before its fiber is disposed, so no macrotask is added (fixture b keeps its keys).

## Trade-offs

- The combinators stay in the realm, so the group fibers are derived from lanes and do not come from the combinators.
  A call made after an `await` inside a thunk has no lane and lands on its script's fiber.
- One fiber per call costs a plugin record, an effect and about one microtask per node. That is fine at workflow
  scale (at most 1000 calls), but it is not free.
- A cancelled call leaves a `started` line with no terminal line. Resume treats it as in flight and runs it again
  without breaking the prefix (shown in the spec).
- Group fibers live until the run ends, so they are not reclaimed when an item finishes.
- No budget, maxItems or maxAgents limits, and no model policy: only what the five fixtures exercise.

Acceptance: `packages/experimental/wfc-harness/scripts/wfc-accept packages/experimental/wfc-v1` (5/5).
