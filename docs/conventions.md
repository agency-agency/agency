# Conventions

Stub written by F0 (25 Nov 2026). Z5 extends it from plan P2 §2.3–2.4 and S3 §11 row 18. Keep the measured
sections below ("Run mode", "Toolchain and pins", "Packages and Cordis copies") unless a new measurement replaces
them, and say so when it does.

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
