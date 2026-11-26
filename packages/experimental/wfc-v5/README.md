# `@factory-floor/wfc-v5`: a workflow run as a Cordis patch layer

Experimental (plan P4, WF-B variant V5). It runs Claude Code Workflow scripts. Each run is a Cordis Loader entry
tree, and each row of that tree is one step. Nothing in `packages/workflow` changes: only `extractMeta` and the v2
`chainKey` are imported from it.

## Design

1. `openRun()` boots one root `Context` per run. The context holds three things:
   - the Loader (`@deepseek-ai/cordis-plugin-loader`), whose `baseUrl` is the run's directory;
   - the step plugin, registered as the builtin `wfc-step`;
   - the run service `ctx.wfcRun`, a `Service` that injects `loader`.
2. The script stays plain JS. `parallel` and `pipeline` are ordinary combinators (`src/script.ts`). Each `agent()`
   call reaches `ctx.wfcRun` synchronously. The run then does three things:
   - it keys the call on the v2 chain, in invocation order;
   - it decides the call against the resume journal (a hit falls on the longest unchanged prefix, and a call that was
     in flight does not end that prefix);
   - it inserts a row `s<n>` named `cordis:wfc-step`, whose config carries key, script, label, phase, prompt, opts and
     state.
3. A row's fiber is the step (`src/step.ts`):
   - When the fiber applies, a settled row answers from its config. A pending row writes `started` and dispatches
     the backend.
   - When the fiber is disposed, the attempt is abandoned and any late answer is dropped.
4. When a step settles, the run does four things:
   - it writes `result` or `failed` to the journal;
   - it settles the script's `agent()` promise;
   - it writes the answer back into the row with `loader.update`, which re-applies the row as answered;
   - it rewrites `<runDir>/workflow.yml`, in the dialect `cordis-plugin-include` reads (`entryListSchema`).
5. `ctx.wfcRun.reload()` diffs `workflow.yml` into the Loader:
   - An edited row that is still pending has its in-flight attempt closed with a `failed` ("superseded") line. It is
     then mounted again with the edited config, on the same key and slot.
   - Unchanged rows keep their fibers.
   - Edits to rows that have settled are refused and reported in `ignored`.
6. A resume is the same tree built again: hit rows are mounted as settled (`cached: true`), with no dispatch and no
   journal line.

## Trade-offs

Good at:
- **The run is inspectable as data.** `workflow.yml` and `ctx.loader.entries()` hold the same rows: every step, with
  its prompt, its state and its answer.
- **Patching is a first-class operation.** A stuck or badly worded pending step can be edited in the file and
  re-run. Nothing else re-runs. The journal records the supersede, and stays valid by the harness validator.
- **Cordis does the lifecycle.** Steps are fibers, so a run is cancelled by disposing its context: no further journal
  line, every row disposed (spec).
- **Timing is undisturbed.** Builtin rows mount and re-apply within microtasks, measured as zero `setImmediate`
  turns, so fixture b's completion-order keys hold.

Bad at:
- **The file is an output, not the source.** Plain-JS control flow (loops, the dedup in fixture c) cannot be compiled
  ahead into a static tree, so rows appear only as the script reaches them.
  - Editing a row that has not been invoked yet has nothing to attach to.
  - Adding a row by hand is refused.
- **An edited step keeps its original key.** On a later resume, the original script's call is served the edited
  step's answer. That is the point of a patch, but it means the journal no longer equals what the script alone would
  produce.
- **Each settle costs one Loader update and one rewrite of the file.** That is fine for tens of steps. At hundreds,
  the writes should be batched.
- **Rows are mounted directly with `loader.create`, not through an Include of `workflow.yml`.**
  - Why: an Include refresh per new row would put a file write and a re-read on the path between an answer and the
    next invocation.
  - The cost: the file cannot yet be mounted as a `--patch` layer of a floor profile. `reload()` is the explicit
    bridge between the file and the Loader.
- **There is no file watcher.** `reload()` is called by the host (for example on SIGHUP, as the floor launcher
  recomposes).

## Score

```
packages/experimental/wfc-harness/scripts/wfc-accept packages/experimental/wfc-v5
fixture     result  journal  calls  resume  verdict
a-fanout    ok      ok       ok     -       PASS
b-pipeline  ok      ok       ok     -       PASS
c-dedup     ok      ok       ok     -       PASS
d-resume    ok      ok       ok     ok      PASS
e-nested    ok      ok       ok     -       PASS
score 5/5
```

The specs are `test/accept.spec.ts` and `test/patch-layer.spec.ts`. The second covers four things:
- the tree's shape after fixture a, which equals the Loader's rows;
- a hot reload of a pending step: only that row re-applies, the backend sees the edited prompt, the stale answer is
  dropped, and the journal stays valid;
- a refused edit of a row that has settled;
- cancellation by disposal.

Written by the WF-B foreman (Opus) by hand: the Antigravity worker planned for it hit its quota before starting.
