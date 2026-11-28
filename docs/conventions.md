# Conventions

This page records the conventions every change to this repository follows: how the floor runs, what a package may
export, which names are fixed, and how lifted code is credited. Sections marked as measured were observed on this
toolchain; the rest restate the plan and the binding resolutions.

## Run mode (measured by F0)

The floor runs TypeScript straight from source:

```
node --expose-internals --experimental-transform-types --disable-warning=ExperimentalWarning packages/cli/src/main.ts …
```

`bin/agency` is exactly that wrapper. There is no build step and no `dist/`. The `tsc` emit fallback of plan P2 §8 is
not needed.

Why transform-types and not Node 24's default type stripping: the lifted donor code uses constructor parameter
properties (`constructor(private readonly …)`, 74 sites in dsh-superagent-prototype 27e244b, superagent-baseline
spike), and strip-only mode refuses them. The vendored interpreter keeps them, so no second Substrate delta.

Measured on Node 24.18.0 with the pins below, in a throwaway workspace package `@factory-floor/zz-probe` (a Service
class with `constructor(ctx, public readonly config)` and a helper class with `private readonly` parameter
properties, plus a function plugin that injects it), loaded by `@deepseek-ai/cordis-plugin-loader` 1.1.0 from a
temp profile (`package.json`, `cordis.yml`, `node_modules` linked to `packages/cli/node_modules`):

| Run | Result |
|---|---|
| bare `cordis/bin.js`, strip-only | both rows fail to import, **nothing is printed, exit 0**. The error, seen only by importing directly: `ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX TypeScript parameter property is not supported in strip-only mode` |
| bare `cordis/bin.js`, transform-types | `PROBE service up greeting=hello paramprop=probe#1 constructed`, `PROBE consumer apply consumer:code-v1 ledger=probe#2 consumer` |
| DSH-style boot (one root Include `cordis:include` with a patch layer, `!!js` config), internals + transform-types + an enabled hmr row | `internals=true`, every row active (`include:2 logger:2 timer:2 hmr:2 probe:2 consumer:2`), `!!js` evaluated (`greeting=from-env`) |
| the same, then an edit of the consumer module | `hmr reload plugin at …/consumer.ts`, cleanup with `code-v1`, re-apply with `code-v2`, the service untouched, all rows still active |
| the same, then SIGTERM with `ctx.fiber.dispose()` | consumer cleanup, `PROBE service teardown count=3`, exit 0 |
| vitest 4.1.8 importing the service and plugging it into a `Context` | 1 passed |
| transform-types without `--disable-warning` | `ExperimentalWarning: Transform Types is an experimental feature` on stderr, hence the flag |

Consequences for every builder:
- Write `.ts` relative specifiers. `verbatimModuleSyntax` is on: type-only imports must say `import type`.
- `erasableSyntaxOnly` is off (parameter properties and enums typecheck), but prefer `as const` objects to enums in
  new code.
- `--expose-internals` is a literal argv flag with this spelling. Node refuses it in `NODE_OPTIONS`, and the Loader
  checks `process.execArgv.includes('--expose-internals')` before it enables HMR (cordis-node24 G6). A systemd unit
  passes it in `ExecStart`.
- A row that fails to import has no fiber and logs nothing (strip-only run above, cordis-node24 G4). The launcher's
  audit (F4) must report every inactive or fiberless row, not only the required ones.
- Production from a `pnpm deploy` tree cannot run `.ts`: Node refuses type stripping under `node_modules`
  (cordis-node24 G12). A Nix package (F30) must emit JS first. Running from the checkout is fine, because workspace
  packages are symlinks that resolve outside `node_modules`.

## Toolchain and pins

- Node and pnpm are not on PATH on the NAS or strix. Run every node or pnpm command through `scripts/with-node`
  (`nix shell nixpkgs#nodejs_24 nixpkgs#pnpm`, node 24.18.0, pnpm 11.17.0). It sets
  `npm_config_manage_package_manager_versions=false` so pnpm never swaps itself (cordis-node24 G14).
- Versions live in the `catalog:` of `pnpm-workspace.yaml`, exact only. Packages name them as `"catalog:"`.
- `minimumReleaseAge: 1440` refuses versions younger than a day.

How the F0 pins were reconciled (plan P2 F0 against the cordis-node24 spike, checked on npm 25 Nov):

| Package | Plan | Spike | Pinned | Why |
|---|---|---|---|---|
| Cordis family: `cordis` 4.1.0, `-plugin-loader` 1.1.0, `-plugin-include` 1.1.0, `-plugin-group` 1.1.0, `-plugin-timer` 1.2.0, `-plugin-logger-console` 1.1.0, `-plugin-hmr` 1.1.0, `cosmokit` 1.9.0, `schemastery` 3.19.0 | same | same | same | agree |
| `js-yaml` | 5.5.0 | 4.1.0 | **4.3.2** | include 1.1.0's `entryListSchema` is a js-yaml 4 schema: js-yaml 5.5.0 throws `state.schema.lookupSequenceTag is not a function` on it (measured). 4.3.2 is the copy include itself resolves, so the tree holds one js-yaml, and it carries the 4.1.1 prototype-pollution fix that 4.1.0 lacks |
| `typescript` | 6.0.3 | 7.0.2 | 6.0.3 | plan pin exists on npm; it is the donor's typecheck version |
| `vitest` | 4.1.8 | (communications: 4.1.11) | 4.1.8 | plan pin exists; donor version |
| `@types/node` | unpinned | 26.1.0 | 26.1.0 | spike and communications pin, also forced by an override |
| `compression`, `ipaddr.js`, `negotiator` | unpinned | n/a | 1.8.2, 2.5.0, 1.1.0 | the versions DSH 4b399c3's lockfile resolves for `dsh-host-webserver` |
| `@types/compression`, `@types/negotiator`, `@types/proper-lockfile`, `@types/js-yaml` | n/a | n/a | 1.8.1, 0.6.5, 4.1.4, 4.0.9 | DSH and donor pins |
| `effect`, `ajv`, `zod`, `proper-lockfile`, `jsonc-parser`, `@modelcontextprotocol/sdk` | 4.0.0-rc.112, 8.20.0, 4.4.3, 4.1.2, 3.3.1, 1.32.2 | n/a | same | plan pins exist on npm. Never upgrade the `effect` rc |

## Packages and Cordis copies

- A workspace package is `@factory-floor/<dir>` with `"exports": {".": "./src/index.ts"}` (more subpaths as
  needed). Bundles (`bundle-base`, `bundle-web`) and `service` hold no code: their manifest and files are the
  package.
- A plugin package names `@deepseek-ai/cordis` (and `-plugin-timer` when it injects `timer`) as a
  `peerDependency` plus a `devDependency`. `boot` and `cli` depend on the Cordis family directly.
- The profile's `node_modules` is a link to `packages/cli/node_modules`, and the Loader resolves every row's
  `name` from there. So `cli` lists every package a row can name: the Cordis plugins, the bundles, and the floor's
  plugin packages. Add a new plugin package to `cli`'s dependencies too.
- Measured after `pnpm install`: one physical `@deepseek-ai/cordis@4.1.0` (resolved with its optional include and
  loader peers) for `boot`, `cli` and every plugin package, and one copy of each Cordis plugin. Keep it that way. Two
  copies of cordis would mean two `Context` classes. Check with `ls node_modules/.pnpm | grep '^@deepseek-ai+cordis@'`.
- Throwaway scripts that import packages must sit inside a package that has the deps (cordis-node24 G13).

## Code rules

- Write ESM TypeScript and `.ts` local specifiers. The floor runs from source with
  `node --expose-internals --experimental-transform-types`; there is no build step.
- A workspace package is `@factory-floor/<dir>` and exports `{".": "./src/index.ts"}`, with more subpaths when
  needed.
- Third-party versions come from the `catalog:` in `pnpm-workspace.yaml` as exact pins only.
- A service package default-exports its Service class. A function plugin named-exports `name`, `inject`, `Config`
  and `apply`, and has no default export. Never mix the forms: the Loader drops `inject`.
- Every entry row has a stable `id`.
- Every registration is a `ctx.effect` with a disposer.
- Read an optional service with `ctx.get`, not through the property proxy.
- Never import `FiberState`; it is a const enum and is absent at runtime.
- A failed start logs `start_failed` and exits 1, through `startOrExit` as in the communications pattern.
- A deployment-varying value is a `Config` field or a `floor.jsonc` key, never a literal.
- Add no work markers and no vestigial code.
- The services on `Context` are `store`, `hc`, `orchestrator`, `control`, `webServer` and `chat` (the chat plugin,
  `@factory-floor/chat-plugin`, in `@factory-floor/bundle-chat`). A new one needs a note
  in this page.
- `workflowEngine` (WK) is the floor's workflow contract: Y7's `WorkflowEngine` service from
  `@factory-floor/workflow-engine` (row name `@factory-floor/workflow-engine/service`). It emits the six `workflow/*`
  events, exactly one `workflow/end` per run, and holds one provider at a time. The workflow Source
  (`source-workflow`) injects it and registers itself as its provider while it lives; its runs start on the engine
  under the Source's own `wf-` ids, and a repeated start of an open run returns that run. Listeners (the web UI, a trace
  view, `events.watch`) hang off `workflow/*` and never touch a run. Each run has a Cordis fiber under the Source's;
  disposing it cancels the run, so `workflow.abort` disposes the run's fiber, and disposing the Source or the floor parks
  every run, which resumes from its journal at the next start. The interpreter (`packages/workflow`) is unchanged: cid and
  resume identity stay its own.
- A worker whose own report (`ready`, `dropped`) ended its Ticket is stopped once that turn ends (its 7501 status leaves
  `working`), at the latest after `executor.stopGraceSeconds` (default 5; 0 stops at once); its slot stays held. A
  program that never reported a 7501 status is not killed if it exits inside that time (I1). A person's closure, a
  retry, a cut and a superseded worker stop at once (F25, G1).

## Vocabulary

- The domain terms are Source, Trigger, Thread, Eval, Policy, Ticket, Assignment, and the worker's `orchestrator_*` tools.
- An agent terminal is a worker.
- A station is a fleet device only; never use it for a terminal.
- There is no brain: no agent gates admission, rules do. A standing worker is a helper and decides nothing.

## Plugin conventions (from DeepSeek Harness)

Restated from deepseek-ai/deepseek-harness@4b399c3 `AGENTS.md` (section Conventions) and `packages/AGENTS.md`
(MIT), limited to the rules this repository follows.

- Plugin exports have two forms. A service package default-exports its service class; a function plugin
  named-exports `name`, `inject`, `Config` and `apply` and has no default export. Mixing them makes the Loader
  drop the function plugin's `inject`.
- Read an optional service with `ctx.get(name)`. Reserve `ctx.<name>` for declared injections.
- Registrations are effects. Every contribution goes through `ctx.effect()` or `ctx.on()`, and a registry's
  `register()` returns the disposer.
- Typed events use declaration merging and merge-extensible maps. Event JSDoc needs `@mode` and a payload
  `@param`.
- A waterfall listener must call `next()` to delegate; returning without it short-circuits the chain.
- Switch on discriminant tags. A closed union ends in `assertNever`.
- No hardcoded tunables. Deployment-varying choices are validated `Config` fields; protocol constants, external
  specifications and security invariants stay fixed.
- Misconfiguration fails loud: at load when self-contained, otherwise at the earliest resolvable point. Never
  silently skip a missing referent.
- Trust TypeScript at typed same-process boundaries. Validate at parser, config, wire, durable and process
  boundaries.
- An empty `catch` names the error and why, and its `try` holds one statement.
- Keep comments local. Do not restate code or explain distant behavior without local need.
- A product-visible plugin needs a REAL-composition test booted through the Loader. Registry contributions prove
  disposal by disposing the fiber and observing the removal.
- Specs run concurrently and own their ports, paths and child processes through teardown.
- Apply bounds to the complete result. Publish state only at its commit point. Give shared state an owner; use no
  module-level singleton.

The agency core (`packages/agency`, see its `README.md`) adds these Context services:
- `commands`: the command table (`@agency/commands`);
- `commandsSocket`: that table served on the core socket (`@agency/commands-socket`);
- `agencies`: the agencies on this machine, read-only (`@agency/agencies/service`);
- `storage`: the storage hub (`@agency/storage`), and `storageDomain`, typed tables over it
  (`@agency/storage-domain`);
- `cmdlineArgs`, `appExit`, `appReady`: the launch services of a one-shot mode (`@agency/cmdline`, optional,
  read with `ctx.get`).

Their names are taken: a floor plugin injects them and does not provide its own under the same name.

## Lineage

- A lifted or ported file starts, in its first five lines, with
  `// Derived from <owner>/<repo>@<pin> (<licence>), <donor path>`. When the file changed, a second line says how.
- A Markdown file uses an HTML comment in the same place: `<!-- Derived from ... -->`.
- `LINEAGE.md` has one row per lifted file or concept. The modes are `verbatim`, `near-verbatim`, `port`,
  `concept`, `pending` and `dropped`.
- `scripts/lineage-check` enforces both directions: a header needs a row, and a file row needs its file and
  header.
- The pins live in `LINEAGE.md`; `docs/donors/pins.md` describes each one.

## Names

| Thing | Value |
|---|---|
| Binary, manifest key | `agency`; `package.json` key `agency` (`MANIFEST_KEY` constant in `@factory-floor/boot`) |
| Profile home | `$AGENCY_FLOOR_HOME`, default `~/.local/state/agency-floor`; `profiles/<name>/{package.json,cordis.yml,cordis.patch.yml}` |
| State dir | config `stateDir`, default `~/.agency/state/master/factory-floor`; db `orchestrator.sqlite`; `briefs/`, `tokens/`, `mcp/`, `inbox/scheduled/` |
| Host config | `~/.config/agency/factory-floor/floor.jsonc` (recipes, standing helpers, paths); never in dotfiles |
| Schema marker | `kv['schema'] = 'floor-1'` |
| Control socket | `$AGENCY_FLOOR_SOCKET`, default `$XDG_RUNTIME_DIR/agency-floor/<profile>.sock` (dir 0700, ≤ 107 bytes); beside it the worker-only `<name>.worker.sock` (`workerSocketPath`, R22): a `hello` there must name a terminal and its launch token and prove a Ticket's worker (no person, no helper), and only the methods whose roles name `worker` answer; a profile name may not end in `.worker` |
| Web | `127.0.0.1:<webserver.port>`, default 3082, `defaultAuth` `anonymous` (loopback only); tests use port 0; the first live run uses 3082 if free, else 3182 |
| hc labels | `floor.id` (the store's master id), `floor.ticket`, `floor.assignment`, `floor.recipe`, `floor.worker`, `floor.role` (`worker`), `floor.run`, `floor.node` |
| hc terminal name | `fl-<execution name>-a<k>` when it fits 32; longer, `fl-<head>-<ticket id 8>-a<k>`; no usable execution name, `fl-<ticket id 12>-a<k>`; `[a-z0-9-_.]`, never id-shaped (`workerName`, `packages/floor/src/executor/names.ts`) |
| hc `caller` | `floor:<master id>` |
| Worker env | `AGENCY_FLOOR_SOCKET` (a Ticket's worker and a standing helper: the worker-only socket), `AGENCY_FLOOR_TOKEN_FILE` (and its twin `AGENCY_FLOOR_LAUNCH_FILE`, the same path under a name harness credential scrubs keep: dsh drops `/KEY\|TOKEN/i` names from its tools, H1), `AGENCY_TICKET`, `AGENCY_ASSIGNMENT`, `AGENCY_WORKER`, `AGENCY_RECIPE` |
| kv families | `hc-binding:<assignment>`, `worker-binding:<name>` (standing workers) |
| Unit | `factory-floor.service` (dotfiles `home/factory-floor.nix`, `After=`/`Wants=hc-core.service`): runs `bin/agency-service`, which maps `FACTORY_FLOOR_{STATE_DIR,CONFIG_DIR,HOST,PORT,WORK_DIR}` onto the names below and execs `agency serve --profile floor`; exit 78 is a host config error, not restarted |
| Nix | `flake.nix`: `packages.default` (`agency`, `agency-service`, run from a workspace tree in the store with the run-mode flags) and `homeManagerModules.default` (`services.factory-floor`, the unit above); `nix/README.md`. Builds go to strix only |
| Service env | `AGENCY_FLOOR_STATE_DIR` (store `stateDir`), `AGENCY_FLOOR_CONFIG` (orchestrator `configPath`), `AGENCY_FLOOR_WEB_HOST`, `AGENCY_FLOOR_WEB_PORT` (webserver), `AGENCY_NODE`, `AGENCY_BIN`; read by the bundle rows (`!!js`), each falling back to the plugin's default |
| Chat exports | `AGENCY_CHAT_EXPORT_DIR`, default `<tmpdir>/agency-chat-<uid>`: reader-opencode keeps there (`opencode/<store hash>-<session>.ndjson`, 0600) the row export the chat follower tails; never inside a harness store (I3) |
| Default profile | `@agency/bundle-core` (`logger timer commands commands-socket storage storage-json agencies agencies-commands inventory`; required `commands commands-socket`), then `@factory-floor/bundle-base` (`store hc orchestrator control standing source-direct workflow-engine source-workflow`, `source-scheduled` and `source-intent` on, the intent one reading every agency the core finds unless a profile narrows it by id, `source-github` disabled; required `commands commands-socket store hc orchestrator control`). `@factory-floor/bundle-web` (`webserver web`; required `webserver`) is listed by a profile that serves the panel |

## Safety in tests

- Anything that starts an hc core, binds a socket under `/run/user`, or boots the service is an `rt` spec.
- Every `rt` spec calls `assertPrivateRuntime()` first and uses `isolatedHcEnv(root)`, with root under
  `/var/tmp/ff-hc-<pid>-<n>` and the environment cleared to `PATH` and the private XDG dirs.
- The fleet binary for tests is `FLOOR_TEST_HC_BIN=/etc/profiles/per-user/tom/bin/herdr-core`.
- Never touch the live runtime: no bare `hc`, no `herdr-core` command outside an `rt` spec's isolated
  environment, and no test socket under the real `/run/user/1000`.
- Never stop, start or restart `herdr.service`, `hc-serve-*`, `dshd@floor`, `user@1000` or sshd, and never read a
  leftover core's environment file.
- Never write under `~/.agency`, `~/.dsh`, `~/.claude*`, or `~/notes/journal/**/chats`.
- Test ports are 0, never 3082.
- A spec that spawns `agency serve` over the default bundles boots the real floor: without `HOME`, `XDG_RUNTIME_DIR`,
  `HC_SOCKET`, `AGENCY_FLOOR_STATE_DIR` and `AGENCY_FLOOR_SOCKET` pointing into its own temp dir it would open
  `~/.agency/state/master/factory-floor` and follow the live core. Such a spec is an `rt` spec
  (`packages/service/test/composition.rt.spec.ts` is the pattern); a unit spec disables the domain rows with an overlay
  (`packages/boot/test/boot.spec.ts`, `isolated()`).

## Gates

- `./check`: `scripts/lineage-check`, the workspace typecheck (`tsc -p tsconfig.json`, one program over every
  package, `scripts/` and `tests/`), and every unit spec. `./check --quick`: the same with only the unit specs of the
  packages changed since `CHECK_BASE` (default: the merge base with `main`) and of their dependents.
- `./check-runtime`: `*.rt.spec.ts` and `tests/e2e`, inside `~/.local/bin/runtime-test`, one file at a time.
  `scripts/test/runtime-guard.rt.spec.ts` fails first when the runtime project runs outside the wrapper.
- `scripts/lineage-check`: a lineage header needs a `LINEAGE.md` row that names the same donor, pin and donor path.
  A `verbatim`, `near-verbatim` or `port` row needs its file, and that file needs a header unless it cannot carry a
  comment (JSON). Every donor pin must be in the pins table. It forbids files named `AGENTS.md` or `CLAUDE.md`,
  work markers, the retired `ctx.*` service names of plan P2 §2.3, and the multiplexer the floor does not use
  (verbatim copies under `docs/upstream/` are exempt from the string scan).
- Lineage header format, in the first five lines of the file:
  `// Derived from <owner>/<repo>@<pin> (<licence>), <donor path>`, and when changed, a second line saying how.

## Landing

- One worktree per WP: `git -C ~/mecattaf/factory-floor worktree add /tmp/ff-overnight/wt/<id> -b wp/<id> main`.
- `scripts/land wp/<id>` from any worktree: it refuses uncommitted changes in the branch's worktree, takes the land
  lock, merges onto `main` in `/tmp/ff-overnight/land`, runs `pnpm install --frozen-lockfile` and
  `./check --quick` there, then fast-forwards `main` in the main checkout (and reinstalls there when a manifest
  changed). On a conflict, `main` is unchanged: rebase in the worktree and rerun.
- Nobody edits files in `~/mecattaf/factory-floor`; it changes only through `scripts/land`.
