# Conventions

This page records the conventions every change to this repository follows: how the program runs, what a package may
export, which names are fixed, how lifted code is credited, and how a mistake is turned into a check. Sections marked as
measured were observed on this toolchain.

## Run mode (measured)

The floor runs TypeScript straight from source:

```
node --expose-internals --experimental-transform-types --disable-warning=ExperimentalWarning packages/cli/src/main.ts …
```

`bin/agency` is exactly that wrapper. There is no build step and no `dist/`.

Why transform-types and not Node 24's default type stripping: the lifted donor code uses constructor parameter
properties (`constructor(private readonly …)`, 74 sites in dsh-superagent-prototype 27e244b, superagent-baseline
spike), and strip-only mode refuses them. The vendored interpreter keeps them, so no second Substrate delta.

Measured on Node 24.18.0 with the pins below, in a throwaway workspace package (a Service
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
  checks `process.execArgv.includes('--expose-internals')` before it enables HMR. A systemd unit
  passes it in `ExecStart`.
- A row that fails to import has no fiber and logs nothing (strip-only run above). The launcher's
  audit reports every inactive or fiberless row, not only the required ones.
- Production from a `pnpm deploy` tree cannot run `.ts`: Node refuses type stripping under `node_modules`
 . A Nix package runs from a workspace tree in the store instead. Running from the checkout is fine, because workspace
  packages are symlinks that resolve outside `node_modules`.

## Toolchain and pins

- Where node and pnpm are not on PATH, run every node or pnpm command through `scripts/with-node`
  (`nix shell nixpkgs#nodejs_24 nixpkgs#pnpm`, node 24.18.0, pnpm 11.17.0). It sets
  `npm_config_manage_package_manager_versions=false` so pnpm never swaps itself.
- Versions live in the `catalog:` of `pnpm-workspace.yaml`, exact only. Packages name them as `"catalog:"`.
- `minimumReleaseAge: 1440` refuses versions younger than a day.

How the pins were chosen, checked on npm on 25 Nov 2026:

| Package | Pinned | Why |
|---|---|---|
| Cordis family: `cordis` 4.1.0, `-plugin-loader` 1.1.0, `-plugin-include` 1.1.0, `-plugin-group` 1.1.0, `-plugin-timer` 1.2.0, `-plugin-logger-console` 1.1.0, `-plugin-hmr` 1.1.0, `cosmokit` 1.9.0, `schemastery` 3.19.0 | as listed | the latest stable releases ([`cordis.md`](cordis.md)) |
| `js-yaml` | **4.3.2** | include 1.1.0's `entryListSchema` is a js-yaml 4 schema: js-yaml 5.5.0 throws `state.schema.lookupSequenceTag is not a function` on it (measured). 4.3.2 is the copy include itself resolves, so the tree holds one js-yaml, and it carries the 4.1.1 prototype-pollution fix that 4.1.0 lacks |
| `typescript`, `vitest` | 6.0.3, 4.1.8 | the donors' typecheck and test versions |
| `@types/node` | 26.1.0 | also forced by an override |
| `compression`, `ipaddr.js`, `negotiator` | 1.8.2, 2.5.0, 1.1.0 | the versions DSH `4b399c3`'s lockfile resolves for its web server |
| `@types/compression`, `@types/negotiator`, `@types/proper-lockfile`, `@types/js-yaml` | 1.8.1, 0.6.5, 4.1.4, 4.0.9 | DSH and donor pins |
| `ajv`, `zod`, `proper-lockfile`, `jsonc-parser`, `@modelcontextprotocol/sdk` | 8.20.0, 4.4.3, 4.1.2, 3.3.1, 1.32.2 | the donors' versions |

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
- Throwaway scripts that import packages must sit inside a package that has the deps.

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
- A failed start logs `start_failed` and rejects (throws); a plugin never calls `process.exit`. The launcher's audit then
  exits when the failed row is one its bundles require (`agency.bundle.required`) and warns when it is not, as for a
  Source row. The exit is 1, or 78 when the error carries the launcher's configuration-error mark
  (`Symbol.for('agency.configError')`, `CONFIG_ERROR` in `@factory-floor/boot`), as `FloorConfigError` does for a bad
  `floor.jsonc`; the unit does not restart on 78.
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
  `working`), at the latest after `executor.stopGraceSeconds` (default 5; 0 stops at once); A program
  that never reported a 7501 status is not killed if it exits inside that time. A person's closure, a retry, a cut and a
  superseded worker stop at once.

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
- The pins live in `LINEAGE.md`; `docs/donors/pins.md` describes each one. Taking a newer donor revision is a new pin
  and new rows, never a silent refresh.
- **The lineage rule.** Nothing is lifted without its lineage: the header, the row and the pin land in the same commit
  as the file, one commit per lift. Where two donors have the same utility, one implementation stays, and the row of
  the other says `dropped`. A lift from DeepSeek Harness is not proven until it typechecks and its specs pass here on
  the pinned stable Cordis ([`cordis.md`](cordis.md)).
- This repository is `agency`. The old repository, `agency-agency/factory-floor`, is named as a repository only in
  `LINEAGE.md` and `NOTICE`, where it is a donor. The word `factory-floor` that remains in the package scope
  `@factory-floor/*`, the unit name and two default paths (the Names table below) is a code name, not a reference.

## Names

| Thing | Value |
|---|---|
| Binary, manifest key | `agency`; `package.json` key `agency` (`MANIFEST_KEY` constant in `@factory-floor/boot`) |
| Profile home | `$AGENCY_FLOOR_HOME`, default `~/.local/state/agency-floor`; `profiles/<name>/{package.json,cordis.yml,cordis.patch.yml}` |
| State dir | config `stateDir`, default `~/.agency/state/master/factory-floor`; db `orchestrator.sqlite`; `briefs/`, `tokens/`, `mcp/`, `inbox/scheduled/` |
| Host config | `~/.config/agency/factory-floor/floor.jsonc` (owner, recipes, standing helpers, paths); it names this host's paths, so it never goes into a repository |
| Schema marker | `kv['schema'] = 'floor-1'` |
| Control socket | `$AGENCY_FLOOR_SOCKET`, default `$XDG_RUNTIME_DIR/agency-floor/<profile>.sock` (dir 0700, ≤ 107 bytes); beside it the worker-only `<name>.worker.sock` (`workerSocketPath`): a `hello` there must name a terminal and its launch token and prove a Ticket's worker (no person, no helper), and only the methods whose roles name `worker` answer; a profile name may not end in `.worker` |
| Web | `127.0.0.1:<webserver.port>`, default 3082, `defaultAuth` `anonymous` (loopback only); tests use port 0; the first live run uses 3082 if free, else 3182 |
| hc labels | `floor.id` (the store's master id), `floor.ticket`, `floor.assignment`, `floor.recipe`, `floor.worker`, `floor.role` (`worker`), `floor.agency` (the Ticket's agency id, `master` for the home folder's), `floor.run`, `floor.node` |
| hc terminal name | `fl-<execution name>-a<k>` when it fits 32; longer, `fl-<head>-<ticket id 8>-a<k>`; no usable execution name, `fl-<ticket id 12>-a<k>`; `[a-z0-9-_.]`, never id-shaped (`workerName`, `packages/floor/src/executor/names.ts`) |
| hc `caller` | `floor:<master id>` |
| Worker env | `AGENCY_FLOOR_SOCKET` (a Ticket's worker and a standing helper: the worker-only socket), `AGENCY_FLOOR_TOKEN_FILE` (and its twin `AGENCY_FLOOR_LAUNCH_FILE`, the same path under a name harness credential scrubs keep: dsh drops `/KEY\|TOKEN/i` names from its tools), `AGENCY_TICKET`, `AGENCY_ASSIGNMENT`, `AGENCY_WORKER`, `AGENCY_RECIPE` |
| kv families | `hc-binding:<assignment>`, `worker-binding:<name>` (standing workers) |
| Unit | `factory-floor.service` (declared outside this repository; `After=`/`Wants=` the herdr-core unit): runs `bin/agency-service`, which maps `FACTORY_FLOOR_{STATE_DIR,CONFIG_DIR,HOST,PORT,WORK_DIR}` onto the names below and execs `agency serve --profile floor`; exit 78 is a host config error, not restarted |
| Nix | `flake.nix`: `packages.default` (`agency`, `agency-service`, run from a workspace tree in the store with the run-mode flags) and `homeManagerModules.default` (`services.factory-floor`, the unit above); `nix/README.md`. Check that `/nix` has room (25 GB free) before a build |
| Service env | `AGENCY_FLOOR_STATE_DIR` (store `stateDir`), `AGENCY_FLOOR_CONFIG` (orchestrator `configPath`), `AGENCY_FLOOR_WEB_HOST`, `AGENCY_FLOOR_WEB_PORT` (webserver), `AGENCY_NODE`, `AGENCY_BIN`; read by the bundle rows (`!!js`), each falling back to the plugin's default |
| Chat exports | `AGENCY_CHAT_EXPORT_DIR`, default `<tmpdir>/agency-chat-<uid>`: reader-opencode keeps there (`opencode/<store hash>-<session>.ndjson`, 0600) the row export the chat follower tails; never inside a harness store |
| Default profile | `@agency/bundle-core`, then `@factory-floor/bundle-base`: the core's rows and the floor's, with the scheduled and intent Sources on (the intent one reads every agency the core finds unless a profile narrows it by id) and the GitHub Source disabled. `@factory-floor/bundle-chat` follows them, headless (the chat service and `agency chat ls|read`; its page row is off). `@factory-floor/bundle-web` (the panel) is listed by a profile that wants it. `agency --dump-config --profile <name>` prints the rows that compose; this page does not repeat them (counts and lists in prose drift) |

## Safety in tests

- Anything that starts an hc core, binds a socket under `/run/user`, or boots the service is an `rt` spec.
- Every `rt` spec calls `assertPrivateRuntime()` first and uses `isolatedHcEnv(root)`, with root under
  `/var/tmp/ff-hc-<pid>-<n>` and the environment cleared to `PATH` and the private XDG dirs.
- `FLOOR_TEST_HC_BIN` names the herdr-core 0.1.22 binary the tests start.
- Never touch the live runtime: no bare `hc`, no `herdr-core` command outside an `rt` spec's isolated
  environment, and no test socket under the real `/run/user/<uid>`.
- Never stop, start or restart a running herdr-core or floor, the user manager or sshd to repair a test, and never read a
  leftover core's environment file.
- Never write under `~/.agency`, `~/.dsh`, `~/.claude*`, or any harness's transcript store.
- Test ports are 0, never 3082.
- A command that starts a core or a floor runs inside `runtime-test`: a wrapper that gives it a private `/run/user` and its
  own PID and IPC namespaces. It is not in this repository (see the README).
- A spec that spawns `agency serve` over the default bundles boots the real floor: without `HOME`, `XDG_RUNTIME_DIR`,
  `HC_SOCKET`, `AGENCY_FLOOR_STATE_DIR` and `AGENCY_FLOOR_SOCKET` pointing into its own temp dir it would open
  `~/.agency/state/master/factory-floor` and follow the live core. Such a spec is an `rt` spec
  (`packages/service/test/composition.rt.spec.ts` is the pattern); a unit spec disables the domain rows with an overlay
  (`packages/boot/test/boot.spec.ts`, `isolated()`).

## Gates

- `./check`: `scripts/lineage-check`, the workspace typecheck (`tsc -p tsconfig.json`, one program over every
  package, `scripts/` and `tests/`), and every unit spec. `./check --quick`: the same with only the unit specs of the
  packages changed since `CHECK_BASE` (default: the merge base with `main`) and of their dependents.
- `./check-runtime`: `*.rt.spec.ts` and `tests/e2e`, inside `runtime-test` (`~/.local/bin/runtime-test`), one file at a time.
  `scripts/test/runtime-guard.rt.spec.ts` fails first when the runtime project runs outside the wrapper.
- `scripts/lineage-check`: a lineage header needs a `LINEAGE.md` row that names the same donor, pin and donor path.
  A `verbatim`, `near-verbatim` or `port` row needs its file, and that file needs a header unless it cannot carry a
  comment (JSON). Every donor pin must be in the pins table. It forbids files named `AGENTS.md` or `CLAUDE.md`,
  work markers, the retired `ctx.*` service names, and the multiplexer the floor does not use
  (verbatim copies under `docs/upstream/` are exempt from the string scan).

## Nix and the lock file

Whenever `pnpm-lock.yaml` changes, rebuild the nix dependency hash and update it in `nix/package.nix` (`fetchPnpmDeps`)
in the same commit. A fixed-output path that is already in the nix store is never fetched again, so a plain `nix build`
reuses the old output and hides a stale hash. Rebuild the dependencies on purpose, on a host with room:

```sh
df -h /nix     # at least 25 GB free
nix build --rebuild --no-link .#packages.x86_64-linux.default.pnpmDeps
```

A mismatch prints `hash mismatch in fixed-output derivation` with `specified:` and `got:`. Copy the `got:` value into
`nix/package.nix`. A change that touches `nix/` also builds `.#checks.x86_64-linux.boot` and `.module`.

## Rows, patches and retiring

Taken from DSH-AGINT's plugin conventions, as concepts.

- **One shape per kind.** A function plugin exports `name`, `inject`, `Config` and `apply(ctx, config)`; a service
  default-exports its Service class (see Code rules). `agency plugin new <name> --kind function|service` writes either
  shape with a spec that loads and disposes it. The row that mounts it lives in a bundle's `cordis.patch.yml`.
- **A service and its commands are two rows.** `./service` and `./commands` subpaths, as `@agency/agencies` does, so
  disabling a plugin's commands never disables its service.
- **Groups tidy; they do not isolate.** A `cordis:group` row exists only to switch a domain off with one row. Never put
  `isolate` on one: it hides the group's services from the parent and its siblings, and the rows that read them fail.
- **Two path rules.** A row named by a path (`./plugin.ts`) loads from beside the patch file that inserts it, and a
  package name resolves from the profile's `node_modules` (`anchorRowNames` in `packages/boot/src/profile.ts`). A path
  inside a row's `config` is not anchored: write it absolute, or build it with `!!js` (`agencyHomePath('storages')`).
- **Retire by leaving a trail.** A row that goes is kept as `disabled: true` or as a commented row with the date, the
  reason and the step that restores it. Code that goes is deleted: git keeps it.
- **Never patch upstream.** No `sed` on a file in `node_modules` or the nix store: `pnpm install` erases it without a
  word. A change goes through a profile's patch layer, through a plugin of ours, or to the upstream project. A patch
  that cannot be avoided is listed in [`cordis.md`](cordis.md) with a retire condition.
- **No counts or lists in prose** that a script could print. They drift: use the command (`agency commands ls`,
  `agency tree`, `agency --dump-config`) and say where to look.
- **Machine facts stay out of the repository.** Paths of one host, accounts and device names live in the host's own
  configuration, read from the environment (`AGENCY_FLOOR_HOME`, `AGENCY_FLOOR_CONFIG`), never in source or an example
  that is not marked HOST.

## Corrections

A mistake is not closed by a remark. It becomes one of two things, in the commit that fixes it:

- **a check**: a spec, a lint, a line in `./check` or a script that fails when the mistake is made again, shown failing on
  the code before the fix; or
- **a sentence** in this page, with the cause, when no check can catch it.

A finding that only says "be careful" is not a correction. The lock-file rule above is one: the stale hash went
unnoticed until a build reused a stored output, and the rule says how to see it.

## Unfinished items

An item that is not finished is closed with one of these words, and the word is the whole status. No other word, and no
"mostly":

| Word | Meaning |
|---|---|
| `done` | It was finished, with the command that showed it |
| `superseded` | Something else replaced it; say what |
| `stale` | It no longer applies; say why |
| `misfiled` | It belongs to another place; say where |
| `route elsewhere` | Someone else's to do; say whom |
| `upstream` | It is a defect or a wish in a project we do not own |
| `needs owner` | Only the owner of the repository can decide it |

A claim of `done` names the command that showed it. A command that did not run is written `not run`, never as passing.

## Landing

- One worktree per work package, under the temporary directory, never in the home directory:
  `git worktree add "${TMPDIR:-/tmp}/agency-wt/<id>" -b wp/<id> main`.
- `scripts/land wp/<id>` from any worktree: it refuses uncommitted changes in the branch's worktree, takes the land
  lock, merges onto `main` in `$AGENCY_LAND_DIR` (default `${TMPDIR:-/tmp}/agency-land`), runs
  `pnpm install --frozen-lockfile` and `./check --quick` there, then fast-forwards `main` in the main checkout (and
  reinstalls there when a manifest changed). On a conflict, `main` is unchanged: rebase in the worktree and rerun.
- Nobody edits files in the main checkout; it changes only through `scripts/land`.
- A temporary directory ages out. Push a branch at each stopping point, so a worktree never holds the only copy of the
  work.
