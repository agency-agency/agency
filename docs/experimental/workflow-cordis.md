# The workflow format on actual Cordis: the wfc spike verdict

**Since (WK, 26 Nov).** Steps 1 and 2 of section 4 are on the floor: Y7's engine moved to `packages/workflow-engine`
(`@factory-floor/workflow-engine`), the floor's Workflow Source is its provider under the Source's own `wf-` ids, and each
run has a fiber whose disposal cancels it. `RunOptions.signal` was not taken. See `docs/conventions.md` (`workflowEngine`).
The rest of this page is the verdict as WJ wrote it; its `workflow-cordis` paths name the package before the move.

**Since (I4, 26 Nov).** The yardstick has the four fixtures section 2 says it lacked. Section 6 scores every runner on
them and the production path beside the variants. Sections 1 to 5 are unchanged.

**Since (N1, 26 Nov).** Note 1 of section 6 is fixed: `packages/workflow` mints one agentId per call (VENDORED.md
difference 9). The reference and the production path score 9/9, the production path in the floor's fixed modes 8/9
(d, note 2), V2 and Y7 6/9 (f passes now). Section 6 keeps I4's scores as measured.

Experimental. Plan P4, WP WJ (the judge), 26 Nov 2026. This page scores every variant of the overnight spike, says
what each one proves, and recommends a direction for moving the workflow format "to actual Cordis". The direction
keeps the vendored interpreter's cid and resume identity. Nothing here changes `packages/workflow`.

**The short answer.** Keep `runWorkflow` as the identity kernel. Let Cordis own the edges: a typed event seam (Y7's
`WorkflowEngine`), a per-run fiber for cancellation, and the floor's existing launch and store seams. The spike does
not support dissolving the interpreter into Cordis nodes. The variants that tried it all pass the fixtures, but each
one carries its own copy of the identity rules, and the first probe outside the fixtures shows those copies already
drifting (section 2).

## 1. Scores

Every runner was scored with `packages/experimental/wfc-harness/scripts/wfc-accept <dir> --json`, run once each:
- the reference and V1 to V5 on `main` `d3280b4`;
- copy B's V1 on its branch;
- Y7 through `wfc-y7` on `wp/WJ`.

The fixtures are the five synthetic scripts of W0. Each run is checked on four counts:
- **result:** exact;
- **journal:** a multiset of type, key, label, phase and result;
- **calls:** a multiset;
- **resume:** fixture d, both its own resume and one taken across from the golden journal.

| Runner | Package | Written by | src / test lines | Score |
|---|---|---|---|---|
| reference | `packages/workflow` (vendored interpreter) | Substrate lineage | 2480 (all of `src`) | **5/5** |
| V1 nodes as plugins | `wfc-v1` | WFA foreman (Opus); zen and agy out of quota | 409 / 54 | **5/5** |
| V1, copy B's alternative | `wp/WFA-V1` `ed52ede` (not landed) | WFA's duplicate copy | (same design, other `nodes.ts`) | **5/5** |
| V2 Cordis backend | `wfc-v2` | WFA (copy B, reviewed) | 202 / 87 | **5/5** |
| V3 event-sourced | `wfc-v3` | WFA (copy B, reviewed) | 436 / 86 | **5/5** |
| V4 typed DSL | `wfc-v4` | agy draft (619 lines, cut off by a 429), finished by Opus | 618 / 190 | **5/5** |
| V5 patch layer | `wfc-v5` | WFB foreman (Opus), by hand | 514 / 165 | **5/5** |
| Y7 engine seam | `workflow-cordis` (P3, agy) through `wfc-y7` (this WP) | agy; adapter by the judge | 393 + 211 / 409 + 117 | **5/5** |
| Y27 interpreter-cordis | none | void: CHECKIN-1 ruled wfc-v2 is that spike | – | – |
| V6 agy's own design | none | not run: agy out of quota (429, resets in about 166 h) | – | – |

Every fixture passed for every runner. The yardstick cannot rank them, so the ranking below comes from reading each
design and from one probe outside the fixtures.

Y7 defines a seam and has no interpreter of its own, so it has no runner. `wfc-y7` supplies one: it plugs `runWorkflow`,
unchanged, into Y7's engine as its `WorkflowProvider`. That makes it the cheapest form of the recommended direction,
and it is described in section 3.

## 2. What the yardstick sees, and what it cannot see

The five fixtures pin down several things:
- keys computed at invocation;
- completion-order keys in a pipeline with no barrier (fixture b);
- the longest-unchanged-prefix resume rule;
- nested `workflow()` calls sharing the parent's chain;
- phases.

Fixture b also held under Cordis scheduling. `plugin`, `serial`, `emit`, `dispose` and Loader `create`/`update` add no
`setImmediate` turns (measured by WFA and WFB). That closes W0's open item.

The fake backend always answers within the schema and never hangs, so the harness is blind to these:

| Blind spot | Why it matters | Measured or read |
|---|---|---|
| A schema'd answer that violates its schema | The interpreter validates it and retries, up to 3 attempts | **Measured** (probe below) |
| `cacheIdentity: "content"` and `resumeFailures: "replay"` | These are the modes the floor's Workflow Source runs with (`packages/floor/src/sources/workflow-runs.ts`) | Read: only V2 and Y7 have them, because they run the interpreter |
| Budget, `maxAgents`, `maxItems`, model policy | Production limits | Read: only V2 and Y7 have them |
| `cid`, `lane`, `tokens` on journal lines | Left out of the comparison on purpose (W0 deviation 4) | Read: V3's journal round trip drops them |
| A `node:vm` realm for the script | The script must not see host globals | Read: V4 and V5 evaluate with `AsyncFunction` in the host realm |
| Cancellation | Not a fixture; covered only by each variant's own specs | Specs: V1, V5 and `wfc-y7` |

**The schema probe.** In fixture a, the first answer to `review-cli` is bent to `score: 9` (the schema says
`maximum: 5`) and given an extra key. Every other answer is the fake backend's own. The probe ran once; its script
and output are in the journal receipts (`WJ/schema-probe.*`):

| Runner | Backend dispatches | `total` in the result | Behaviour |
|---|---|---|---|
| reference, V1, V2, V3, Y7 | 5 | 7 (the golden) | rejects the bent answer and retries once |
| V4, V5 | 4 | 15 | the out-of-schema object reaches the script unvalidated, and is never retried |

All seven runners score 5/5, but only five of them behave like the interpreter here. That is the cost of a second
copy of the host rules, and it shows up on the first probe outside the fixtures.

## 3. What each variant proves

**V2, the Cordis backend** (`ctx.wfcV2`). `runWorkflow` runs unchanged. Two things are routed through Cordis:
- the Backend is a `wfc-v2/agent-launch` waterfall into an executor service;
- the journal is rows in the real store's kv, and a fresh floor resumes a run from the kv alone.

Proves: the interpreter can sit inside a Cordis service with zero identity risk, and every mode and limit comes for
free. Cost: Cordis is only at the edges, and a call is not a fiber.

The floor already stands on this rung. Its Workflow Source (`source-workflow`, lifted from superagent `27e244b`) is a
Cordis plugin that calls `runWorkflow` with these pieces:
- a `TicketBackend`: a call becomes a Trigger, then a Ticket, then an hc worker;
- a `KvJournal` in the store;
- `cacheIdentity: "content"` and `resumeFailures: "replay"`;
- a per-run `AbortController`.

V2 re-proves that shape in isolation. Its one new piece, a workflow-level launch waterfall, would duplicate the
floor's `floor/worker-launch` seam, and resolution 17 says there is one launch seam.

**Y7 plus `wfc-y7`, the engine seam with the interpreter as its provider.** P3's `WorkflowEngine` is a typed Cordis
contract:
- six `workflow/*` events, with exactly one `workflow/end` per run;
- one provider per context, tied to the provider's ctx;
- `cancel`, which synthesises an `agent-end` for each open agent;
- an `AbortSignal`;
- disposing the engine cancels its open runs.

`wfc-y7` registers `runWorkflow` as that provider in about 140 lines, and it settles four of the points Y7's
FINDINGS.md had only inferred:
- **Run id:** the interpreter runs under the engine's `request.id`.
- **Events:** the interpreter's existing `EventSink` maps onto `workflow/*`, one `agent-start` and one `agent-end` per
  logical call. A resume hit emits nothing.
- **Resume input:** it stays inside the provider, and the request is not widened.
- **Cancellation:** it works without touching the interpreter. `cancel()` aborts at the Backend, every open call
  answers `aborted: <reason>`, the engine reports `cancelled`, and a resume runs the aborted calls again (spec).

Proves: the event seam that V3 and V4 build by re-implementing the host can be had over the unchanged interpreter.
Cost: cancellation is cooperative. The script's remaining plain code still runs, on nulls.

**V1, nodes as plugins.** Every `agent()` call is an `AgentNode` fiber, under a `GroupNode` per combinator lane, under
a per-run `RunNode`. Disposing the run fiber cancels the run, and a resume re-runs the calls that were in flight.

V1 also measured a Cordis fact: disposing a fiber whose async `apply` is still pending waits for that apply. So a
node's `apply` must start its work and cancel in its effect cleanup.

Proves: Cordis disposal gives real, structural cancellation, and `workflow.abort` can be `fiber.dispose()`. A fiber
tree also makes a natural trace of a run. Cost: V1 reuses the interpreter's realm, combinators, `chainKey` and
validators, but re-implements the host bridge (keys, resume, attempts, journal lines). It covers only the chain
identity mode.

**V3, event-sourced.** `ctx.wfcV3` emits run and node events. The journal is a projection plugin, resume is
`fold(replayed events)`, and `eventsFromJournal` inverts the projection.

Proves: an event stream is enough to drive both the journal and the resume, and a Claude Code journal can be replayed
as events. Cost: the source of truth is inverted. Identity lives in the journal (keys, `cid`), and a projection
round trip drops the extension fields. V3 also re-implements the host bridge.

**V4, a typed DSL by declaration merging.** Steps are Cordis events: `wfc/agent` is a `serial` request, and the
notifications are `emit`s. A `WfcSteps` catalogue with `FromSchema` gives authoring-time types for workflows written
in TS.

Proves: step types at zero runtime cost, and a request/notify event split where executor, journal and tracing are
separate plugins. Cost:
- Claude Code's scripts are JS and gain nothing from the types.
- A run has no fiber, so there is no cancellation.
- There is no vm realm.
- There is no schema validation or retry (measured above).

**V5, a run as a patch layer.** A run is a Cordis Loader entry tree, with one `cordis:wfc-step` row per call. The tree
is also written to `workflow.yml` in the include dialect, and `reload()` re-mounts only the edited rows that are
still pending.

Proves: a run can be inspected as data, and patching a stuck pending step is a first-class operation that keeps the
journal valid. Disposal cancels. WFB also measured that a builtin row must be named `cordis:<key>`, or it silently gets
no fiber. Cost:
- Plain-JS control flow cannot be compiled ahead into a tree, so rows appear only as the script reaches them.
- An edited step keeps its original key.
- Each settle costs one Loader update and one rewrite of the file.
- There is no vm realm and no schema validation.

### Capability matrix (from reading, except the schema row)

| | ref | V1 | V2 | V3 | V4 | V5 | Y7+wfc-y7 |
|---|---|---|---|---|---|---|---|
| Interpreter used | itself | realm + helpers, own host | unchanged | realm + helpers, own host | own evaluator | own evaluator | unchanged |
| vm realm | yes | yes | yes | yes | no | no | yes |
| Schema validate and retry (measured) | yes | yes | yes | yes | **no** | **no** | yes |
| Content identity, replay of failures | yes | no | yes | no | no | no | yes |
| Budget, caps, model policy | yes | no | yes | no | no | no | yes |
| Cancel through Cordis | – | fiber dispose | no | no | no | context dispose | engine `cancel` (Backend abort) |
| Typed event seam on ctx | – | no | journal and launch only | yes | yes | no | yes (`workflow/*`) |
| Durable journal | caller's | caller's | store kv | in memory | caller's | caller's plus `workflow.yml` | provider's |
| Hot patch of a pending step | – | no | no | no | no | yes | no |
| Authoring-time types | – | no | no | no | yes | no | no |

## 4. Recommendation: the interpreter is the kernel, and Cordis owns the edges

Cid and resume identity come from `packages/workflow`:
- `key.ts` (`chainKey`, `contentId`);
- the interpreter's resume rules (the chain prefix, content lookup, replay of failures).

Every step below keeps `runWorkflow` as the evaluator, so identity is kept by construction. The gate for each step
is the same: `wfc-accept` 5/5, plus the floor's `test/sources/workflow-source.spec.ts`. The harness's cross-resume
check already shows that V2 and Y7 accept the reference's own journal bytes.

**Step 0 (on `main`).** The floor's Workflow Source runs `runWorkflow` inside a Cordis plugin, with the store journal
and the Ticket backend. Nothing to do.

**Step 1: the event seam.** Adopt Y7's `WorkflowEngine` as the floor's workflow contract, and register the Source's
`runWorkflow` call as its provider in the `wfc-y7` shape: `events: engineSink(...)`, with the resume input kept inside
the Source. The interpreter's options stay exactly as they are today: content identity, replay, KvJournal, attempts,
`maxAgents`. Listeners (the web UI, a trace view, `events.watch`) then hang off `workflow/*` and never touch the run.

Needed:
- Y7 accepts a caller-supplied run id. The floor mints its own `wf_` ids and treats a repeated start as
  "already-started", whereas Y7 mints a UUID.
- `workflowEngine` gets the note in `docs/conventions.md` that P2 §2.3 requires for a new Context service name.

**Step 2: cancellation as disposal.** Give each run a fiber, as V1's `RunNode` does. Its effect cleanup aborts the
run's existing `AbortController`, so `workflow.abort` becomes `fiber.dispose()`, and disposing the floor cancels its
runs the Cordis way.

The one additive interpreter change on the whole path is optional: `RunOptions.signal`, forwarded to the existing
`AgentCall.signal` and to the semaphore (Y7 FINDINGS item 5). It touches no key and no cid. Without it, the
Backend-level abort that `wfc-y7` measured is enough.

**Step 3: one launch seam.** Per-call rewrites (recipe, model, session flags) stay on the floor's `floor/worker-launch`
waterfall and in the Trigger's meta. Do not add V2's workflow-level `agent-launch` waterfall, because resolution 17
allows one launch seam.

**Later, each only if wanted:**
- **V5's patch, as an operator verb.** Something like `workflow.patch {run, node, prompt}`. It writes a supersede
  `failed` line and re-runs one pending node through the same journal. It needs no Loader tree. V5's own trade-off
  applies: the edited step keeps its key.
- **V4's typed catalogue,** if workflows start being written in TS. It sits on top of step 1's events and costs
  nothing at runtime.
- **V1's per-call fibers,** if a fiber trace is wanted for the UI. This needs an interpreter hook at admission. Do not
  take it by re-implementing the host.

**Not recommended as the production path:**
- re-implementing the host bridge (V1, V3, V4, V5 style);
- event-sourcing the journal (V3).

Each copy of the host re-derives the resume and identity rules. The schema probe shows the copies drifting on the
first case outside the fixtures. None of them supports the content identity and failure replay the floor runs with
today.

## 5. Open for the owner

1. **What "actual Cordis" means.** This page reads it as the edges: events, fibers and seams around an unchanged
   kernel. If the intent is to dissolve the interpreter into Cordis nodes (the V1/V5 direction), the spike shows it
   works on the fixtures. It also shows the cost: a second copy of the identity rules, which must then be kept equal
   to the interpreter's.
2. **Y7's four questions.** `wfc-y7` answered them by choice. Confirm or overturn each:
   - one `agent-start` per logical call, not per attempt;
   - `terminal` and `assignment` empty until the executor binds them (should `agent-start` wait for the Ticket?);
   - the provider trusts the interpreter's own parse of `meta`;
   - the resume input stays inside the provider.
3. **Run ids.** The engine mints UUIDs, while the floor uses `wf_` ids with idempotent starts. Which one wins in step 1?
4. **`RunOptions.signal`.** It is the only `packages/workflow` change on the path. It is additive and keeps identity.
   Is it allowed, or should cancellation stay at the Backend?
5. **The harness's blind spots.** Should the yardstick grow fixtures for a schema mismatch, a content-identity resume
   with out-of-order completion, a budget, and a cancellation, before any re-implementing variant is taken further?
   Each of these is cheap to add to `wfc-harness`.
6. **V6.** It was never run. It needs an outside model's own design, and agy's quota resets in about 166 h. Is it
   still worth running then?
7. **Leftovers to remove** (the repo is local only, so nothing is pushed):
   - the branches `wp/WFA-V1`, `wp/WFA-V2` and `wp/WFA-V3`, copy B's work. Do not land them: they conflict add/add
     with `main`.
   - the worktrees `/tmp/ff-overnight/wt/WFA-V{1,2,3}`. `WFA-V2` is stuck mid-rebase.

## Not verified

- **Light verification.** No separate verifier ran (the light-verification rule). Each score and the probe ran once.
- **Fake backend only.** No variant ran against the floor's real executor, hc, a real model, or Claude Code's own
  Workflow tool.
- **The matrix is read, not run.** Every row except the schema row comes from reading the code. The content-identity
  and budget rows were not exercised against V1, V3, V4 or V5.
- **Step 1 is untested in the floor.** It was proved in isolation by `wfc-y7`. It was not tried inside the floor's
  Workflow Source.

## 6. The four missing fixtures, scored (I4, 26 Nov 2026, 04:10 CET)

**The short answer.** On the four new fixtures, only the runners that run the interpreter with its modes wired get
through: the reference and the production path, 8/9 each. Their one miss is a defect in the interpreter itself, which
the new schema fixture found.

The re-implementing variants score 5 or 6 of 9:
- none has content identity or a budget (V1, V3: no; V4, V5: not even a `budget` global);
- V4 and V5 still skip validation.

V1 and V3 pass the schema fixture outright, because their own host bridge keeps one agentId per call. No shipped
variant runner cancels through the harness's signal.

So the matrix rows of section 3 that were "read, not run" are now run, and they hold. This section answers §5 question 5,
and question 4 on the evidence (below).

### The fixtures

All four live in `packages/experimental/wfc-harness`. They form an extended set that runs with `--extended` or `--all`.
The default stays the core five, byte for byte, so every variant spec and every score in section 1 is unchanged.

| Fixture | What the fake backend does | Modes asked for | Pins down |
|---|---|---|---|
| `f-schema` | breaks the schema once for `review-lexer` (score 9 of at most 5, an extra key) and on every attempt for `review-linker` | defaults | validate and retry: 7 dispatches; lexer heals on attempt 2; linker is null after 3 attempts; one `started` line per call |
| `g-content` | runs b's out-of-order pipeline; `draft-locks` fails once with a curable refusal, `polish-comets` once with a verdict; two runs | `cacheIdentity: "content"`, `resumeFailures: "replay"` (the floor's) | four cache hits whose chained key moved are found by cid; the verdict is answered as the same null; the refusal runs again. Run 2 dispatches exactly 2 calls |
| `h-budget` | answers with 10 output tokens each; the script reads `budget` and stops at 0, then tries one call and a fan-out | `budgetTotal: 40` | `budget.total/spent/remaining`; a refusal at invocation (no journal line; null inside `parallel`) |
| `i-cancel` | answers `step-s3` 40 turns after dispatch; the harness aborts `req.signal` 4 turns after `step-s2` answers; run 2 resumes | defaults | no dispatch after the abort; every answered call's result kept; status `cancelled`; the resume runs `step-s3` and `join` only |

New in the contract (`src/types.ts`):
- `req.modes` and `req.signal`;
- the outcome status `cancelled`.

New in the scorer:
- for g, a content-resume check: nothing completed is dispatched again, the verdict is replayed, the refusal is retried,
  and the run resumes across from the golden journal;
- for i, a `cancel` column.

Run 1 of i is checked only on the cancel properties. What a cancelled script still writes is left to each runner:
the reference aborts at the Backend, and the production path parks.

### The production path

`packages/experimental/wfc-y7/test/floor-runner.ts` runs `@factory-floor/workflow-engine` as the floor runs it:
- the package itself, unchanged;
- the provider registered under its Context, using `engineSink`;
- a `RunFiber` per run whose disposal cancels it. The harness's signal disposes the fiber, as `workflow.abort` does;
- a cancel that parks, as the Source's does (`packages/floor/src/sources/workflow-runs.ts`): calls in flight never
  answer, later calls are never sent, the journal takes no line after the abort, and the engine settles `cancelled` at
  once.

The harness supplies the rest: the fake backend in place of the `TicketBackend`, its journal sink in place of
`KvJournal`, and the fixture's modes. `WFC_FLOOR_MODES=1` runs every fixture in the Source's fixed modes.

The Source's own class is not driven: it needs the Store, Triggers and Tickets.

### Scores

`wfc-accept <dir> --all --timeout 20` ran once per runner on `wp/I4` (main `c4d2257` plus this WP). The production rows
used `--runner packages/experimental/wfc-y7/test/floor-runner.ts`. Receipts are in the journal folder:
`receipts/I4/wfc-accept-*.txt`.

| Runner | a to e | f-schema | g-content | h-budget | i-cancel | Score |
|---|---|---|---|---|---|---|
| reference (`packages/workflow`) | 5/5 | journal FAIL ¹ | PASS | PASS | PASS | **8/9** |
| **production path** (`workflow-engine`, floor Source shape) | 5/5 | journal FAIL ¹ | PASS | PASS | PASS (by fiber disposal) | **8/9** |
| production path, floor's fixed modes | 4/5 (d ²) | journal FAIL ¹ | PASS | PASS | PASS | **7/9** |
| V1 nodes as plugins (and copy B's `wp/WFA-V1`, the same) | 5/5 | **PASS** | FAIL | FAIL | FAIL ³ | 6/9 |
| V2 Cordis backend | 5/5 | journal FAIL ¹ | FAIL ⁴ | FAIL ⁴ | FAIL ³ | 5/9 |
| V3 event-sourced | 5/5 | **PASS** | FAIL | FAIL | FAIL ³ | 6/9 |
| V4 typed DSL | 5/5 | FAIL (no validation: 4 calls, not 7) | FAIL | FAIL (`budget is not defined`) | FAIL ³ | 5/9 |
| V5 patch layer | 5/5 | FAIL (no validation: 4 calls, not 7) | FAIL | FAIL (`budget is not defined`) | FAIL ³ | 5/9 |
| Y7 + `wfc-y7` | 5/5 | journal FAIL ¹ | FAIL ⁴ | FAIL ⁴ | FAIL ³ | 5/9 |

Not run: V6, which still does not exist (agy quota), and Y27, which is void.

Notes to the table:
1. **A defect in the vendored interpreter.** The new fixture found it on its first run:
   - the attempt loop (`packages/workflow/src/interpreter.ts`) mints an agentId per attempt but writes `started` on
     attempt 1 only;
   - so a retried call's `result` or `failed` line carries the last attempt's id (`wfc-a5`), not its start's (`wfc-a2`);
   - Claude Code pairs them on every terminal line (653 of 653 measured).

   Every runner on the interpreter inherits it. Result, calls and resume are unaffected, because keys carry identity.
   The fix is to mint the agentId once per call. It was not made: `packages/workflow` stays byte-identical tonight. It
   is pinned as an `it.fails` in `wfc-harness/test/extended.spec.ts`.
2. In the floor's modes, `resumeFailures: "replay"` answers d's journaled verdict failure (`work-w3`) as the same null
   on resume, where Claude Code runs it again (`complete: false`). This is the floor's chosen rule (C3-5), not a bug.
   But a script written for Claude Code's resume behaves differently on the floor.
3. **The runner ignores `req.signal`.** It did not exist when the variants were written, so run 1 runs to its end
   (`join` is dispatched after the abort). This scores the runners as shipped, not V1's and V5's own disposal, which
   their specs cover. The resume half of i passes for every variant.
4. **The runner passes no modes.** V2 and `wfc-y7` run the interpreter, which has content identity and a budget, but
   their adapters predate `req.modes`. The production row is the same interpreter with the modes wired. So this is
   wiring, not capability.

In V1 and V3 (and V4 and V5) the failures on g and h are capability:
- run 2 of g dispatches 7 calls instead of 2, because the chained keys moved and the prefix rule re-runs everything
  after them;
- h ignores the ceiling: V1's and V3's hosts answer `budgetTotal: () => null`, and V4 and V5 have no `budget` at all.

### What the scores settle in §5

- **Question 5 (should the yardstick grow these four fixtures before a re-implementing variant goes further): settled.**
  They exist, and they separate the runners: 8/9 for the interpreter path against 5-6/9 for every re-implementation.
  - A re-implementing variant now has a measured bar: the production path's 8/9.
  - Content identity and the budget are the two capabilities none of them has.
- **Question 4 (`RunOptions.signal`): settled on the evidence for cancellation.** The production path passes i with
  cancellation at the Backend plus fiber disposal, and `packages/workflow` unchanged: nothing dispatched after the
  abort, nothing answered lost, and the resume completes. Nothing measured needs the signal option. Allowing it is
  still the owner's call.
- **Question 1 (edges or dissolve): not settled.** It is a question of intent. The new scores remove the argument that
  "every variant passes": on nine fixtures, the dissolving variants lose exactly the identity and limit rules that the
  kernel gives for free.
- Questions 2, 3, 6 and 7 are untouched.

### New for the owner

1. **The interpreter's agentId per attempt** (note 1). This is a one-line `packages/workflow` change, the first on the
   path besides `RunOptions.signal`. Say yes or no.
2. **The floor has no token budget.** The engine's start request has no budget field, and the Source passes no
   `budgetTotal`. Only `max_agents` (`maxAgents`) limits a floor run. The production row passes h only because the
   adapter passes the budget.
   *Since (L2):* the start request has `budgetTotal`, the Source takes `budget` (`agency workflow start --budget`) and
   passes it through, and the production row's adapter now sends it on the request (still 8/9). It is still not reached
   on the floor: node Tickets report no output tokens to the interpreter.
   *Since (N4, branch `wp/N4`):* it is reached. The workflow Source charges a node the tokens its workers' transcripts
   report, through the `floor/worker-usage` Cordis event that the chat plugin answers. It reads them once the workers
   ended: at the report's instant an at-once read of a haiku transcript (as `ChatService.usage` reads it) charges 334
   of the turn's 404 output tokens; the closing response is not written yet. (The live tail reader, which does not
   settle the open response, reads 236 there.) Corrected by FXK; it said 236 for the charging path.
   The budget is checked between calls only: see `docs/concepts.md` §7 item 6 for what it does not bound.
   `tests/e2e/workflow-budget.sh` refuses node two on a private floor, with fake workers and with one real haiku worker
   (280 tokens charged, budget 100).
3. **Park versus abort.** These were read, not measured by a fixture.
   - The floor's cancel parks: the script stops at its next `agent()`, and its journal leaves the in-flight call as an
     open start.
   - The Backend abort in the reference and `wfc-y7` runs the script to its end on nulls, and journals
     `failed: aborted` lines.
   - Under `chain` resume, a `failed` line ends the unchanged prefix and an open start does not. So a cancel in the
     middle of a fan-out re-runs more calls after an abort than after a park.
   - In i the in-flight call is the last one invoked, so the two agree there. The floor resumes by content, so it is
     not affected.

### Not verified (I4)

- **One run each.** Every score ran once, and there was no separate verifier (light verification).
- **The fake backend only.** The production path is the engine in the Source's shape, not the Source class with its
  Store and Ticket backend. That class is covered by `packages/floor/test/sources/workflow-engine.spec.ts` (WK).
- **Not exercised:** the agent cap (`maxAgents`, the floor's one limit), and a budget refusal at admission (a call that
  queued behind the concurrency gate).
- **Not measured:** the park/abort difference under `chain` (point 3 above).
