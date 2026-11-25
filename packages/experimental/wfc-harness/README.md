# `@factory-floor/wfc-harness`: the yardstick for Cordis-native workflow variants

Experimental (plan P4 W0). Every workflow variant (`packages/experimental/wfc-<v>`) is scored by the same five
fixtures, against golden runs of the vendored interpreter `@factory-floor/workflow`. Nothing here changes that
interpreter: it is driven as a library.

```
packages/experimental/wfc-harness/scripts/wfc-accept packages/workflow          # the reference: 5/5
packages/experimental/wfc-harness/scripts/wfc-accept packages/experimental/wfc-v1
packages/experimental/wfc-harness/scripts/wfc-accept <dir> --fixture d-resume --json --timeout 10
packages/experimental/wfc-harness/scripts/wfc-accept --write-golden              # regenerate fixtures/golden/
scripts/with-node pnpm -s vitest run packages/experimental/wfc-harness           # the harness's own specs
```

Exit 0 when every fixture passes, 1 when one fails, 2 on a usage error or when no runner is found. `<dir>` is taken
relative to the current directory, else to the repo root.

## What a variant provides

A module exporting `runner` (or a default export) that implements `VariantRunner` (`src/types.ts`):

```ts
import type { VariantRunner } from "@factory-floor/wfc-harness";
export const runner: VariantRunner = {
  name: "wfc-v1 nodes-as-plugins",
  async run(req) {
    // req.script, req.scriptPath, req.args          the fixture (Claude Code Workflow dialect)
    // req.backend.run({ prompt, opts })              the fake agent backend: answers { text } | { object } | { error }
    // req.resolveWorkflow(ref)                       a nested workflow('ref', args) call's child source
    // req.journal.append(line)                       write journal.jsonl lines here, in order
    // req.resumeFrom                                 set on a resume: the journal text so far; append to the same sink
    return { status: "completed", result };          // the script's return value
  },
};
```

The CLI finds it through `"wfc": { "runner": "./src/runner.ts" }` in the variant's `package.json`, else
`<dir>/src/wfc-runner.ts`, else `--runner <module>`. `packages/workflow` itself uses the built-in
`referenceRunner` (`src/reference.ts`).

The dialect: `export const meta = { name, description, phases }` (a pure literal), a body with top-level `await` and
`return`, and the globals `agent(prompt, { label, phase, schema, model })`, `parallel(thunks)`,
`pipeline(items, ...stages)` (stage `(prev, item, index)`), `phase(title)`, `log(message)`, `args`,
`workflow(ref, args)` (one level). A failed agent call (`{ error }` from the backend) returns `null` to the script and
writes a `failed` line; it is not retried. A schema'd call returns the object.

## The fixtures (`fixtures/`, synthetic)

| id | shape | what it pins down |
|---|---|---|
| `a-fanout` | `parallel` of 4, schema'd verdicts, a tally in code | fan-out, schema results, invocation-order keys |
| `b-pipeline` | `pipeline` of 3 items through 3 stages, no barrier | later stages are invoked in completion order, so their chained keys depend on it |
| `c-dedup` | barrier of 4 finders, dedup in plain code, second fan-out | canned overlapping findings (8 found, 4 unique) |
| `d-resume` | plan, 3 work items (the backend fails `work-w3` once), merge; run twice | the second run resumes from the first's journal |
| `e-nested` | brief, `workflow('e-child')` one level down, report | a child shares the parent's key chain; the child's own phases |

No fixture runs more than 4 calls at once: run with a concurrency of at least 4.

## The fake backend (`src/fake-backend.ts`)

An answer depends on the call's label and prompt only, never on index, key, timing or attempt: canned by label when
the fixture gives one, else a seeded value that satisfies the schema, else `"[[label]] answer <hash>"`. Failures are
injected by label and consumed (`{ times: 1 }`). Each call waits a fixed number of event-loop turns (per label;
fixture b sets them so every order-dependent invocation is at least two turns from the next). Every call is recorded
in dispatch order with its run. No usage is reported, so a journal carries no `tokens`.

## The journal (`src/journal.ts`)

An independent reader and validator for Claude Code's `journal.jsonl` (`launched`, `started {key, agentId, label?,
phase?}`, `result {key, agentId, result}`, `failed {key, agentId}`, plus the floor's `resumed`; extension fields are
allowed). Rules: the first line is `launched` and there is exactly one; a terminal line closes an open start of its
key, with the same agentId. Also `chainKey` (the v2 hash chain over invocations) and `resumeDecisions`, the resume
rule: a call whose key has a result is skipped, along the longest unchanged prefix (Claude Code 2.1.280, measured in
`packages/workflow`); a miss on a call that was in flight does not end the prefix. In fixture d the failed call is the
last of its fan-out, so this equals "skip every key that has a result".

## The score (`src/accept.ts`)

Per fixture: **result** (status and return value equal the golden exactly), **journal** (validates, and each run's
lines equal the golden run's as a multiset of type, key, label, phase and result; agentId, `cid`, `lane`, `tokens`,
`error` and line order are ignored), **calls** (the same backend calls, by label and prompt, per run), and for d
**resume**: on the variant's own run-1 journal, the calls the rule serves are not dispatched or journaled again and
the failed call gets its result; and resumed from the golden run-1 journal (the reference's bytes), the variant gives
the golden run-2 result, lines and calls. A fixture passes when all its checks do. Logs are kept, not scored.
