# `@factory-floor/wfc-v4`: a typed workflow DSL by declaration merging

Experimental (plan P4 WF-B, variant V4). It runs Claude Code Workflow scripts on Cordis, with every step typed by
TypeScript declaration merging. The plain-JS fixtures run untyped on the same runtime.

## Design

- `WfcV4` is a Cordis `Service`, provided as `ctx.wfc`. `ctx.wfc.run(source, options)` runs a plain-JS script
  (meta cut by `extractMeta`, body compiled as an async function). `ctx.wfc.runTyped(defineWorkflow(meta, fn))` runs
  a workflow authored in TypeScript.
- Step traffic is Cordis events, declared into `@deepseek-ai/cordis`'s `Events` interface:
  - **Request.** `wfc/agent(call) → outcome` goes out with `ctx.serial`. The backend is whatever listener answers it
    (the harness backend in `runOnCordis`; a floor executor in a real host).
  - **Notifications.** `wfc/launched`, `wfc/resumed`, `wfc/started`, `wfc/result`, `wfc/failed`, `wfc/phase`,
    `wfc/log` and `wfc/done` go out with `ctx.emit`.
- The journal is one function plugin, `wfc-journal`: it listens to the notifications and appends `journal.jsonl`
  lines. Any other plugin can observe the same events, and its listeners die with its fiber.
- Keys are computed synchronously at `agent()` invocation (`chainKey` from `@factory-floor/workflow`), in script
  order, over one chain shared with a nested `workflow()` child.
- Resume follows the longest-unchanged-prefix rule. A hit emits no event, so it writes no line.
- **Typing.** `interface WfcSteps {}` is the step catalogue that authors augment (`declare module` on this package,
  or on `./src/types.ts` from inside it):
  - `FromSchema<S>` maps a JSON-schema literal declared `as const` to its TS type.
  - `dsl.step(label, prompt, opts)` returns `Promise<FromSchema<schema> | null>`.
  - An undeclared label is a type error, and so is a schema step called without its declared schema. So the schema
    the backend validates and the type the author sees are one value.
- `runOnCordis(req, start)` builds a fresh root per run (the backend listener, `WfcV4`, `wfc-journal`) and disposes
  it afterwards.

## Trade-offs

- Good:
  - Authoring safety at zero runtime cost: the types vanish, and plain-JS scripts are untouched.
  - The event seam is the Cordis-native place for a floor to hang its executor, tracing and journal (each one a
    plugin with its own lifecycle). `test/typed.spec.ts` shows that a TypeScript rewrite of fixture a gives the
    golden journal.
- Bad:
  - The typing helps only scripts written in TS. Claude Code's own Workflow scripts are JS and gain nothing.
  - `FromSchema` covers the JSON-schema subset the fixtures use (object, array, enum, const, the scalars, anyOf and
    oneOf). There is no `$ref`, `allOf` or `patternProperties`.
  - The catalogue is global per TS program, so two workflows cannot give one label different schemas.
  - The interpreter itself is still a plain async-function evaluator inside the service. A run has no fiber of its
    own, so disposing `ctx.wfc` stops the events but does not abort in-flight steps.
  - Scripts run with host globals (no `node:vm` realm, unlike the vendored interpreter).

## Score

`packages/experimental/wfc-harness/scripts/wfc-accept packages/experimental/wfc-v4`: **5/5**, on 26 Nov 2026.

Provenance:
- The first draft of `src/` (619 lines) came from an Antigravity worker (`agy`, gemini-4-hydrogen-high), between
  00:37 and 00:39 CET. Its source files were written at 00:39:39 to 00:39:41, and then the run ended on a 429
  quota error.
- A Zen worker (DeepSeek Flash) started later, at 00:42. It was cancelled at 00:52 along with every other Zen job,
  and its receipt records no tool events.
- Opus did the rest: it fixed one type error, added `StepArgs`, `runOnCordis`, the specs and this README, and
  reviewed the whole package.
