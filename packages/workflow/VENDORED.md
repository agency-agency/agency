<!-- Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/workflow/README.md -->
<!-- Rewritten (agency F2): provenance now names the fork delta and tonight's changes; the contract summary is kept. -->
# `@factory-floor/workflow`: the vendored ultracode interpreter

This package is Substrate's workflow interpreter, carried as a library. It runs a Claude Code workflow script
(`export const meta = ...` and a body with top-level `await` and `return`) against a `Backend`, journals every
`agent()` call, and replays or resumes a run from that journal. The floor's workflow Source (`packages/floor`, F10)
is its one caller: it gives the interpreter a Backend that turns each `agent()` call into a workflow node Trigger.

The code is **not** a plain copy of Substrate. It carries the superagent's fork delta and the agency delta
below, and each changed file says so in its second line.

## Provenance

| | |
| --- | --- |
| Origin | Substrate, `packages/interpreter/src` (`agency-agency/substrate`, private, the author's own) |
| Origin commit | `6e6a72269ef7fa478f53c9b379bcff1c2561802a` (`6e6a722`) |
| Vendored into | `mecattaf/dsh-superagent-prototype` as `src/workflow`, 12 Nov 2026 (`5a1b900`) |
| Fork delta | `169ae87` (15 Nov 2026, "Route workflow nodes to exact configured cloud worker pairs") |
| Copied from | `dsh-superagent-prototype` `27e244b` (tag `floor-v2.7`), 26 Nov 2026, agency WP F2 |
| Local patch | `interpreter.ts`: one agentId per call, not per attempt (difference 9; agency WP N1, 26 Nov 2026). The same defect is in Substrate `6e6a722` and in the superagent copy; the upstream patch is `receipts/N1/upstream.patch` in the overnight journal, not yet sent |
| Source | `src/*.ts`, 10 files; Substrate has 2,376 lines, the superagent copy 2,378 |
| Tests | the superagent's `tests/workflow/*` (Substrate's `test/helpers.ts` and 10 of its 11 test files), here in `test/` |

## Every difference from Substrate `6e6a722`

From the superagent copy (measured by `diff -r` against Substrate, spike `superagent-baseline`, 25 Nov):

1. **Two comment lines.** `key.ts` line 4 and `journal.ts` line 165 named a directory in one machine's home and a
   profile folder there. They now say where the measurements came from without the path.
2. **The `pair` route (fork `169ae87`).** `AgentOpts.pair` (a configured provider-harness pair), and `"pair"` in
   `ROUTE_OPTS` (`key.ts`): it enters the call's content identity (`cid`), never its chained key.

Added here (agency F2, plan P2 §6 F2; the author's fixes from 21 Nov, lineage L1 §6.3):

3. **`recipe` is the route's name; `pair` is its alias.** `AgentOpts.recipe` is canonical, `pair` stays accepted so
   existing protocol scripts run unedited. `ROUTE_OPTS = ["runtime", "seat", "runsOn", "session", "pair", "recipe"]`:
   both feed the cid, neither feeds the chain key. `routeRecipe(opts)` (`backend.ts`) is how a Backend reads it:
   `recipe`, else `pair`, else undefined; `recipe` wins when a call names both.
4. **No `tokens` for an unmeasured call.** A call whose backend never reported an output-token count has
   `CallRecord.tokens === undefined`, and its journal lines (`result`, `failed`, and the lines a resume copies) and
   its record row carry no `tokens` field. Substrate wrote `tokens: 0`, which read as a measured zero. A count that is
   not a finite number of at least 0 counts as unmeasured. The run's `totalTokens` is still the sum of the measured
   counts (0 when none was measured); the per-call fields say which calls were measured.
5. **A `{"type":"resumed"}` journal line.** A run started with `resumeFrom` writes it first, where a fresh run writes
   `{"type":"launched"}` (Substrate wrote nothing for a resume). `parseJournal` decodes it (it no longer counts in
   `skippedLines`), and `splitRuns` opens a run at it, so a journal written here splits exactly at each resume, a
   fully cached resume included. The harness's two split signals stay for harness journals.
6. **The `maxAttempts` doc line.** It said attempts are spent on "schema mismatch or backend error". The code (and
   the harness, measured on 38 of 38 error rows) never retries a backend error: only a schema mismatch or an empty
   answer is retried. The `RunOptions.maxAttempts` and `AgentCall.attempt` comments now say that. Likewise the
   `journal.ts` comment on `tokens` said "input + output"; since successor review r2 it is output tokens only.
7. **A bounded validator cache.** `jsonschema.ts` kept one compiled validator per distinct schema text in a
   module-level `Map` with no bound, alive across runs and Source remounts. It is now an `LruMap` of at most
   `VALIDATOR_CACHE_CAP` (64) entries; an evicted schema is compiled again on its next use (a few ms).
8. **Lineage headers.** Every file starts with a `Derived from ...` line (`LINEAGE.md`), and a changed file with a
   second line naming the change.

A local patch (agency N1), a fix to a defect Substrate `6e6a722` also has:

9. **One agentId per call.** The attempt loop minted a new agentId on every attempt but wrote the `started` line on
   attempt 1 only, so a call retried after a schema mismatch or an empty answer ended on a `result` or `failed` line
   (and a record row) naming its last attempt's id, not its start's. Claude Code pairs every terminal line with its
   start (successor review r4: 653 of 653 measured lines), and the interpreter's own comment says the id stays the
   one minted for the call. The id is now minted once, before the first attempt; every attempt's `agent_started`
   event carries it with its own `attempt`. Keys, cids, results and resume were never affected. Found by the
   wfc-harness fixture `f-schema` (I4); pinned in `test/floor-delta.spec.ts`. Until Substrate takes the patch, a
   journal written here and one written by Substrate differ only in the agentId of a retried call's terminal line.
   The mint is the first statement inside the call's `try` (FXK), so a host `newAgentId` that throws releases the
   concurrency slot and writes a `failed` line, as before the patch; `receipts/N1/upstream.patch` predates this and
   mints above the `try`.

Changed here, without Effect (agency, 27 Nov 2026; the owner: "no more effects, prefer cordis itself"):

10. **No Effect library.** Substrate decodes the `meta` literal and each journal line with Effect `Schema`. Here
    `decodeMeta` (`meta.ts`) and `decodeEvent` (`journal.ts`) check the same shapes by hand. They accept and refuse
    the same literals and lines, drop a field the shape does not name, and skip and count an unknown or malformed
    line as before. Two things differ: a refused meta's message names the wrong field in its own words after the
    same `meta does not have the required shape` prefix, and `WorkflowMeta` and `JournalEvent` are types, no longer
    schema values. `test/journal-compat.spec.ts` reads a journal the Effect decoder wrote and compares the result
    with what that decoder parsed from it.
11. **No default fan-out.** Substrate bounds a run that names no `concurrency` at `min(16, cpus - 2)` calls in flight
    (`defaultConcurrency`, gone). Here such a run has no bound: on the floor each call is a Ticket and a worker, and
    no number limits how many workers run. A run's explicit `concurrency` (the CLI's `--concurrency`) still bounds it.

### What that means for journals shared with the superagent or the harness

- A call with no route has the cid Substrate gives it, and a call with `pair` the cid the superagent gives it, so
  those journals resume here by content identity. A call with `recipe` has a cid neither of them computes.
- Under `cacheIdentity: "content"`, a lookup whose cid is not in the journal falls back to the chained key (Substrate
  behaviour, kept). So moving a node to another recipe keeps its cached result in either mode; the cid matters when
  one prompt runs on two recipes and their order changes (`test/floor-delta.spec.ts`).
- The harness's reader drops `resumed` lines. The superagent's `parseJournal` at `27e244b` counts each one in
  `skippedLines`. Both already treat `tokens` as optional, so an absent field reads as "no tokens", not as an error.

## Tests

- `test/*.spec.ts` except the four below: the superagent's `tests/workflow/*.spec.ts` with import paths rewritten
  (`../../src/workflow/` to `../src/`). Two cases changed, in `semantics.spec.ts`: a fully cached resume now
  journals exactly one `resumed` line, where it journaled nothing; and the case for `defaultConcurrency` is now a
  run that names no `concurrency` and has all 40 of its calls in flight at once (difference 11).
- `test/floor-delta.spec.ts`: the cases for differences 3 to 7.
- `test/journal-compat.spec.ts`: difference 10. `test/fixtures/journal-before-effect-removal.jsonl` was written, and
  `.parsed.json` beside it parsed, by the code before it; the spec also resumes a run from that journal with no call
  dispatched, and pins which lines and meta literals are skipped or refused.
- `test/hold-compat.spec.ts` (S1): a run's hold lives on the floor's run record, not in the journal. The spec pins the
  line that relies on: `test/fixtures/journal-with-hold-lines.jsonl`, the journal of `journal-compat` with a `held` and an
  `unheld` line added, reads as that journal plus two skipped lines, and a run resumes from it with no call dispatched.
- `test/zero-dispatch.spec.ts`: the superagent's `tests/workflow-zero-dispatch.spec.ts`. Its first case ran the
  fixture through the superagent's workflow Source on a real Store; here a scripted backend answers the three nodes,
  and the replay is the same. The Source-level case belongs with the Source (F10). The second case stays opt-in on
  `REPLAY_JOURNAL`.
- `test/fixtures/fixture-3.workflow.js`: the three-node fixture script.
- `fidelity.spec.ts` reads recorded runs only from the directory `NAIVE_PROJECTS` names. Without it, the tests against
  recorded runs are skipped; its synthetic tests always run.

Not vendored: Substrate's `conformance.test.ts` (28 tests against private recorded runs on one machine),
`bin/naive-run.mjs` (a `tsx` loader for `cli.ts`; `main(argv)` is the same entry), Substrate's package, tsconfig and
vitest files (the workspace's own configuration runs this code with TypeScript 6.0.3 and vitest 4.1.8), and the
superagent's `src/workflow/README.md` (this file replaces it). `cli.ts` is kept because `successor-r2`, `-r3`, `-r5`
and `floor-delta` call `main`; `index.ts` does not export it.

## The contract it keeps

A summary of Substrate's README at `6e6a722`; the code comments are the full text.

- **The realm.** A script runs in a fresh `node:vm` context (`sandbox.ts`). It sees its own ECMAScript intrinsics
  and the workflow builtins (`agent`, `parallel`, `pipeline`, `phase`, `log`, `budget`, `workflow`, `args`), and
  nothing else: no `process`, `require`, `fetch`, timers or host objects. Values cross the boundary as JSON. This
  isolates globals. It is not a security boundary: workflow scripts are the operator's own code.
- **Resume-safe time.** `Date.now()`, `Date()`, an argless `new Date()`, `Math.random()` and an argless
  `Intl.DateTimeFormat().format()` throw, because each would make a resumed run diverge from its journal. Intl and
  the Date local-time methods answer in UTC.
- **Nothing is fabricated.** A replay that reaches a call its journal did not record reports `diverged`, not
  `completed`. A failed call is journalled with its error. A recorded result is checked against the call's schema
  again, and a mismatch becomes null. A throwing `parallel` thunk or `pipeline` stage becomes null for that item only.
  An unmeasured call carries no token count (difference 4).
- **Retry.** `maxAttempts` (default 3) covers a schema mismatch, `no structured output` and `no text output`, with
  `previousErrors` fed back. A backend error or a `skipped` outcome ends the call at once.
- **Caps.** `workflow()` nests 1 level (`MAX_NESTING`). A `parallel` or `pipeline` call takes at most 4096 items
  (`ITEMS_PER_CALL_CAP`). A run makes at most 1000 `agent()` calls (`LIFETIME_AGENT_CAP`), with no bound on how many
  are in flight unless it names a `concurrency` (difference 11). A budget counts output tokens and is a ceiling: a
  call that would pass it is refused at invocation and again at admission.
- **Resume identity.** `cacheIdentity: "chain"`, the default, is the harness's chained key, answered only along the
  longest prefix of calls that did not change. `cacheIdentity: "content"` (`c1:<sha256>#<occurrence>`, `key.ts`)
  looks every call up on its own, so an early failure does not discard later cached work. `resumeFrom` takes a `LoadedJournal` from `parseJournal`.
  `resumeFailures: "replay"` answers a journaled terminal failure as the same null unless `retryableFailure` says a
  new start can cure it.
- **`workflow()` resolution.** `resolveWorkflow` is the caller's choice. By default a bare name is looked up as
  `<name>.js` in the calling script's directory, then in `.claude/workflows/` under the working directory. A path
  ending in `.js` resolves against the calling script's directory.

## Checking it against the origin

With a checkout of Substrate (`agency-agency/substrate`, private):

```sh
for f in backend cli index interpreter journal jsonschema key meta replay sandbox; do
  git -C <substrate checkout> show 6e6a722:packages/interpreter/src/$f.ts | diff - src/$f.ts
done
```

Every hunk must be one of the differences above (difference 9 is a local patch: drop it once Substrate has the fix). To update, copy from a newer Substrate commit, make the same
differences, and change the commits above and in `LINEAGE.md`. Do not pull Substrate's unmerged interpreter branches
(`cp/parity-tally`, `cp/reverify-interp`, `hf/parity-tally`) without reading them first.

## Costs of carrying it

- **Dependencies.** One: `ajv` `8.20.0`, an exact pin in the workspace catalog.
- **Run mode.** The code keeps Substrate's constructor parameter properties, so it runs only under
  `--experimental-transform-types` (or after a build), never under Node's default type stripping.
- **The Cordis-native workflow format** is later work (the owner, resolution 12). This package stays the ultracode dialect,
  with its cid and resume identity as they are here.
