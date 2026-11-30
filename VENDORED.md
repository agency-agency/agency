# Lifted from DeepSeek Harness

<!-- Shape: deepseek-ai/deepseek-harness@841f76d3 vendor/README.md (manifest, modification log, sync procedure). -->

agency's boot, profiles, plugin manager, hot reload, inventory, store client, settings and launcher, and the Cordis set they run on, are lifted from [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (dsh) at `841f76d3c51966375ebed9b25512ebce4ac02079` (28 Nov 2026, release `dsh-0.2.3-alpha.3`). Each lifted file keeps dsh's relative path and file name, so a dsh diff applies to it as it stands.

The branch `upstream/dsh` holds the lifted files byte for byte at the pin and nothing else; nobody edits a file on it. The work branch gets them by merge. A lifted file on the work branch may differ from dsh in two ways only: the name table (B1), applied literal for literal, and a recorded edit, one entry below naming the file, the lines, and the maintainer's ruling that dsh's way is contrary to. No entry, no edit. `scripts/lineage-check` proves it on every `./check`: it runs the name table backwards over every lifted file, diffs the result against `upstream/dsh`, and accepts a difference only where the "Recorded lines" table below names it.

Cordis is lifted from dsh's own `vendor/` folder, as dsh builds it, and is not taken from npm: the npm build of `@deepseek-ai/cordis` exports no runtime value for the `const enum` `FiberState`, which every file that compares a fiber's state reads. DeepSeek's MIT text for the lifted files is in [`licenses/deepseek-harness.txt`](licenses/deepseek-harness.txt), Shigma's for Cordis in [`licenses/cordis.txt`](licenses/cordis.txt).

## Manifest

The agency name is the name table's result (B1). `scripts/lineage-check` reads every table below whose first column is "Path": every file on `upstream/dsh` must be under one of their rows, and every row must name a file there.

### Whole packages

| Path | dsh package name | agency name | Pin |
|---|---|---|---|
| `apps/cli/` (launcher; see below for the files taken) | `@deepseek-ai/dsh` | `@agency-agency/agency` | `841f76d3` |
| `packages/boot/app-boot/` | `@deepseek-ai/dsh-app-boot` | `@agency-agency/app-boot` | `841f76d3` |
| `packages/boot/cmdline/` | `@deepseek-ai/dsh-cmdline` | `@agency-agency/cmdline` | `841f76d3` |
| `packages/boot/config-editor/` | `@deepseek-ai/dsh-config-editor` | `@agency-agency/config-editor` | `841f76d3` |
| `packages/boot/hmr/` | `@deepseek-ai/dsh-hmr` | `@agency-agency/hmr` | `841f76d3` |
| `packages/boot/plugin-manager/` (minus the files left out below) | `@deepseek-ai/dsh-plugin-manager` | `@agency-agency/plugin-manager` | `841f76d3` |
| `packages/boot/plugin-market/` (minus `src/tools.ts` and `tests/tools.spec.ts`, left out below) | `@deepseek-ai/dsh-plugin-market` | `@agency-agency/plugin-market` | `841f76d3` |
| `packages/bundle/base/` | `@deepseek-ai/dsh-base` | `@agency-agency/base` | `841f76d3` |
| `packages/credentials/authorization/` | `@deepseek-ai/dsh-authorization` | `@agency-agency/authorization` | `841f76d3` |
| `packages/credentials/credentials/` | `@deepseek-ai/dsh-credentials` | `@agency-agency/credentials` | `841f76d3` |
| `packages/credentials/credentials-local/` | `@deepseek-ai/dsh-credentials-local` | `@agency-agency/credentials-local` | `841f76d3` |
| `packages/experimental/plugin-market-bundle/` (minus `docs/` and the READMEs, left out below) | `@deepseek-ai/dsh-experimental-plugin-market-bundle` | `@agency-agency/experimental-plugin-market-bundle` | `841f76d3` |
| `packages/host/plugin-inventory/` | `@deepseek-ai/dsh-host-plugin-inventory` | `@agency-agency/host-plugin-inventory` | `841f76d3` |
| `packages/settings/settings/` | `@deepseek-ai/dsh-settings` | `@agency-agency/settings` | `841f76d3` |
| `packages/subprocess/subprocess/` | `@deepseek-ai/dsh-subprocess` | `@agency-agency/subprocess` | `841f76d3` |
| `packages/typert/protocol/` | `@deepseek-ai/dsh-typert-protocol` | `@agency-agency/typert-protocol` | `841f76d3` |
| `packages/util/atomic-write/` | `@deepseek-ai/dsh-atomic-write` | `@agency-agency/atomic-write` | `841f76d3` |
| `packages/util/brand/` | `@deepseek-ai/dsh-brand` | `@agency-agency/brand` | `841f76d3` |
| `packages/util/error/` | `@deepseek-ai/dsh-error` | `@agency-agency/error` | `841f76d3` |
| `packages/util/home-paths/` | `@deepseek-ai/dsh-home-paths` | `@agency-agency/home-paths` | `841f76d3` |
| `packages/util/http-proxy/` (the launcher imports it) | `@deepseek-ai/dsh-http-proxy` | `@agency-agency/http-proxy` | `841f76d3` |
| `packages/util/launch-environment/` | `@deepseek-ai/dsh-launch-environment` | `@agency-agency/launch-environment` | `841f76d3` |
| `packages/util/native-command/` | `@deepseek-ai/dsh-native-command` | `@agency-agency/native-command` | `841f76d3` |
| `packages/util/official-bundles/` | `@deepseek-ai/dsh-official-bundles` | `@agency-agency/official-bundles` | `841f76d3` |
| `packages/util/package-manifest/` | `@deepseek-ai/dsh-package-manifest` | `@agency-agency/package-manifest` | `841f76d3` |
| `packages/util/plugin-detail/` | `@deepseek-ai/dsh-plugin-detail` | `@agency-agency/plugin-detail` | `841f76d3` |
| `packages/util/plugin-market-index/` | `@deepseek-ai/dsh-plugin-market-index` | `@agency-agency/plugin-market-index` | `841f76d3` |
| `packages/util/timeout/` | `@deepseek-ai/dsh-timeout` | `@agency-agency/timeout` | `841f76d3` |
| `packages/util/values/` | `@deepseek-ai/dsh-util-values` | `@agency-agency/util-values` | `841f76d3` |

A whole package is everything dsh tracks under its directory: `src/`, `tests/`, `README.md` with its `README.zh.md` and `README.i18n.yaml`, `locale/`, `package.json`, `tsconfig.json` and any `tsdown.config.ts` or `LICENSE` of its own.

From `apps/cli/` agency takes `src/` whole, `package.json`, `tsconfig.json`, `tsdown.config.ts`, the READMEs and `reference/` (the launcher's behaviour reference), and these tests: `args.spec.ts`, `plugin.spec.ts`, `process-shutdown.spec.ts`, `profile-hmr.spec.ts`, `profile-initialization.spec.ts` with `fixtures/initialize-profile-from-default.ts`, `resolved-profile-boot.spec.ts`, `startup-diagnostics.spec.ts`, `telemetry-switch.spec.ts`, `plugin-compatibility.expected.e2e.ts`, and `dump-config-schema.expected.e2e.ts` with `expected/dump-config-schema.json`. Each imports only lifted packages, Cordis, Node and npm libraries.

### Cordis, from dsh's vendor/

Workspace packages under their own names, as dsh has them; the name table does not rename them. The versions are dsh's own (`vendor/<name>/package.json` at the pin). `vendor/README.md` is dsh's log of its changes to upstream Cordis. Not lifted: `vendor/hmr`, `http`, `im`, `element`, `fetch-file` (nothing here imports them), and `vendor/AGENTS.md`, `vendor/CLAUDE.md`.

| Path | Package name | Version | Pin |
|---|---|---|---|
| `vendor/README.md` | (dsh's Cordis log) | | `841f76d3` |
| `vendor/cordis/` | `@deepseek-ai/cordis` | 4.2.0-alpha.2 | `841f76d3` |
| `vendor/loader/` | `@deepseek-ai/cordis-plugin-loader` | 1.2.0-alpha.2 | `841f76d3` |
| `vendor/include/` | `@deepseek-ai/cordis-plugin-include` | 1.2.0-alpha.2 | `841f76d3` |
| `vendor/group/` | `@deepseek-ai/cordis-plugin-group` | 1.2.0-alpha.2 | `841f76d3` |
| `vendor/logger-console/` | `@deepseek-ai/cordis-plugin-logger-console` | 1.2.0-alpha.2 | `841f76d3` |
| `vendor/timer/` | `@deepseek-ai/cordis-plugin-timer` | 1.3.0-alpha.2 | `841f76d3` |
| `vendor/schemastery/` | `@deepseek-ai/schemastery` | 3.20.0-alpha.2 | `841f76d3` |
| `vendor/cosmokit/` | `@deepseek-ai/cosmokit` | 1.10.0-alpha.2 | `841f76d3` |

### Single files

| Path | dsh package name | agency name | Pin |
|---|---|---|---|
| `packages/sdk/protocol/src/transport.ts` | `@deepseek-ai/dsh-sdk-protocol` | `@agency-agency/sdk-protocol` (the rest of the package is stand-in S1) | `841f76d3` |
| `packages/sdk/protocol/tests/transport.spec.ts` | `@deepseek-ai/dsh-sdk-protocol` | `@agency-agency/sdk-protocol` | `841f76d3` |

### Repository root

| Path | dsh role | Pin |
|---|---|---|
| `LICENSE` | dsh's root licence (MIT, DeepSeek); on the work branch it is agency's, see B2 | `841f76d3` |
| `vitest.shared.ts` | worker arguments and the decorator transform shared by the Vitest configs | `841f76d3` |
| `vitest.expected.config.ts` | the `test:expected` suite (`*.expected.e2e.ts`) | `841f76d3` |
| `scripts/test-proxy-environment.ts` | the Vitest setup file that clears ambient proxy settings | `841f76d3` |
| `scripts/test-proxy-environment.spec.ts` | its spec | `841f76d3` |
| `scripts/parallelism.ts` | the default worker budget the Vitest config uses | `841f76d3` |
| `scripts/parallelism.spec.ts` | its spec | `841f76d3` |
| `scripts/workspace-package-globs.ts` | the workspace globs the tsdown config uses | `841f76d3` |
| `scripts/workspace-package-globs.spec.ts` | its spec | `841f76d3` |

### Left out

Not on `upstream/dsh`, because each one is agent runtime, the web surface, or dsh product data:

- `packages/boot/plugin-manager/src/plugin-reference.ts` and `src/grammar.ts`, with `tests/plugin-reference.spec.ts` and `tests/grammar.spec.ts`: plugin mentions fed to the model on `agent/pre-step`; `plugin-reference.ts` imports dsh-agent types and `createUserMessage` from `@deepseek-ai/dsh-llm` at runtime. agency carries no agent runtime.
- `packages/boot/plugin-manager/src/tools.ts` with `tests/tools.spec.ts` and `locale/tools/*.json` (the tool's own plugin title): the model-facing plugin tool (dsh-tools, sandbox, user approval). Agent runtime.
- `packages/boot/plugin-manager/src/bundle-detail.ts` with `tests/bundle-detail.spec.ts`, `src/catalog.ts`, and `src/official-install-target.ts` with `tests/official-install-target.spec.ts`: the web detail page and dsh's official catalog. Web surface and dsh product data.
- `packages/boot/plugin-market/src/tools.ts` and `tests/tools.spec.ts`: the `plugin_market` agent tool (imports dsh-tools, system-prompt, the tool testkit). Agent runtime.
- `packages/experimental/plugin-market-bundle/docs/` and its READMEs: they describe the bundle's Discover page in dsh's web client.
- From `apps/cli/`: `composition.md` (a generated graph of dsh's base composition), `config/examples/` (agent configuration examples), `tests/profiles/` (the suites of dsh's shipped profiles), the agent, web, desktop and real-API end-to-end suites, `built-bin.e2e.ts` (it drives the LLM mock server and ACP) with `expected/launcher-help.txt`, `profile-mcp.spec.ts` and `memory-mcp-configs.spec.ts` (dsh's MCP composition), `windows-shell.spec.ts` (imports the agent preset registry), `lazy-search-startup.compat.spec.ts` and `source-launch.compat.spec.ts` (dsh's web and headless profiles), and the fixtures only those suites use.

Packages considered and not lifted, each with the import or manifest entry that disqualifies it (the import closure of a lifted package is inside the lift set or npm, and holds no agent, llm, web, gateway or sandbox import):

- `@deepseek-ai/dsh-client-connection` (`packages/client/connection`): imports `dsh-host-webserver`, `dsh-session`, `dsh-llm`, `dsh-attachment`, `dsh-scope`, `dsh-client-config`. Its two type-only importers are cut (P9, P15).
- `@deepseek-ai/dsh-sdk-protocol` (`packages/sdk/protocol`): `src/types.ts` imports `dsh-llm`, `dsh-session`, `dsh-commands`, `dsh-subagent`, `dsh-user-questions`. Only `src/transport.ts` and its spec are taken (above); the package around them is stand-in S1.
- `@deepseek-ai/dsh-typert-registry`, `-typert-loader`, `-typert-generator`: no lifted file imports them. The registry's closure is clean (typert-protocol only); the loader needs app-boot and the registry; the generator needs `dsh-tools` and the Cordis host runner.
- `@deepseek-ai/dsh-agent-default-model`, `dsh-agent-preset-registry`, `dsh-system-prompt`, `dsh-agent`, `dsh-llm`, `dsh-session`: agent runtime. Their lifted importers are cut (P4, P10, P14) or take a test-side copy (P22).

`settings` is lifted whole (DECISIONS: the store's `setIndexes` and the plugin manager's configuration go through it, and its row is in the base profile as dsh has it). Its manifest names `dsh-session` and its test fixture imports `dsh-agent-default-model`; both are recorded edits (P22).

## Workspace files

These are agency's own, written for the build around the lift. Each names its donor in its first lines; none is a lifted file.

| File | Donor | What differs from the donor |
|---|---|---|
| `package.json` | dsh `package.json` | Name `@agency-agency/root` (dsh's `@deepseek-ai/dsh-root` through the name table). Workspaces `vendor/*`, `packages/*/*`, `apps/*`. Only the build and test scripts and root devDependencies the lifted set uses, at dsh's ranges; `pnpm` is a devDependency as in dsh, pinned equal to `packageManager`. `packageManager` `pnpm@11.17.0` and `engines.node` `^24.22.2 \|\| >=26.13.1` instead of dsh's `pnpm@11.28.5` and `^24.22.3 \|\| >=26.13.1`: they are the pnpm and Node this build is verified with. |
| `pnpm-workspace.yaml` | dsh `pnpm-workspace.yaml` | The globs `vendor/*`, `packages/*/*`, `apps/*`; dsh's `undici` overrides and its two `link:vendor/...` overrides, `peerDependencyRules` and the two `allowBuilds` rows the lifted set meets. No `'-'` override is left: P20 and the cuts removed every manifest entry that named a dsh package agency does not have. |
| `tsconfig.base.json` | dsh `tsconfig.base.json` | Same compilerOptions; `paths` keeps dsh's own lines, in dsh's order and through the name table, whose target exists here (the lifted packages, `vendor/`, the stand-in), then one line in the same form for each of agency's own packages (`packages/agency/*`). |
| `tsconfig.json`, `tsconfig.host.json` | dsh `tsconfig.json`, `tsconfig.host.json` | No Client aggregate; the Host aggregate's include globs and references cover the lifted packages, the stand-in, `vendor/` and agency's own packages (`packages/agency/*`). |
| `tsdown.config.ts` | dsh `tsdown.config.ts` | Host face only (`vendor/*` and `packages/*/*` with the launcher); no Typert decorator plugin; no desktop host. |
| `vitest.config.ts` | dsh `vitest.config.ts` | Same plugins, budget, setup and project split for the lifted tiers, and `--expose-internals` for the workers (B4); no coverage gate, platform exclusion lists or aliases for packages not lifted. |
| `scripts/with-node`, `check`, `check-runtime` | `agency-agency/agency@0c1631b` (`nov-spike`) | Adapted to this workspace (see each file). `check` runs `scripts/lineage-check` and `scripts/check-boundary` before the typecheck. |
| `scripts/names/forward.pl`, `scripts/names/reverse.pl` | none (dsh has no name table) | B1 as substitutions, forward and backward. |
| `scripts/lineage-check` | the B1 proof, and the shape of `nov-spike` `scripts/lib/lineage-check.ts` | Proves the lineage rule above. It also fails when a file of a package directory that holds no lifted file (agency's own code) has no `Donor:` or `Donors:` line in its first 5 lines (the prototype gate's window), and in a lifted `tsconfig.json` that carries a recorded edit besides B3 it credits the hunks B3 alone makes. |
| `scripts/check-boundary` | none (dsh has no such boundary) | Fails when any workspace package names, imports or mounts an agent, model, tool, sandbox, web, gateway connection or agent-protocol package, or an agent or model SDK. |
| `scripts/apply-b3`, `scripts/b3.mjs` | none | Re-applies B3 after a roll-in; `lineage-check` uses the same rule. dsh has no script that drops references. |
| `scripts/check-private` | none | The smallest grep for the public-repository rule; no donor has a scan. |
| `LICENSE`, `NOTICE`, `licenses/` | `nov-spike` `LICENSE` and `NOTICE`; dsh `LICENSE`; dsh `vendor/cordis/LICENSE` | See B2. |

### agency's own packages

`packages/agency/*` holds no lifted file. Each file names its donors in its first lines (RULES "No invention"; `scripts/lineage-check` enforces it), so this table names only the main ones.

| Package | Main donors |
|---|---|
| `rpc` | dsh's socket rules (`packages/experimental/cua-macos`) and `withFileLock`; the prototype's `packages/agency/rpc` (`0c1631b`, and `15f5481` for the `$XDG_RUNTIME_DIR/agency-core/` folder) |
| `commands` | the prototype's `packages/agency/commands` |
| `commands-socket` | dsh's `packages/sdk/server` (the endpoint plugin) and `JsonRpcLineTransport`; the prototype's `packages/agency/commands-socket` |
| `cli` | the prototype's `packages/agency/cli`; dsh's `JsonRpcLineTransport`; tailscale's CLI for the sentences and exit codes |
| `inventory` | the prototype's `packages/agency/inventory`; dsh's `readPluginInventory` |
| `plugin-commands` | dsh's plugin-manager and plugin-market tool names and parameters |
| `store-verbs` | dsh's `plugin_market` tool (`packages/boot/plugin-market/src/tools.ts`): its action names, parameters and page defaults, over the market's `listIndexes`, `search` and `entry` |
| `account` | `cordis-accounts@8072e55` `packages/host-plugin` |
| `bundle` | dsh's `packages/bundle/base` and `packages/experimental/plugin-market-bundle`: agency's own rows (`commands`, `commands-socket`, off without a profile in dsh's `!!js` form, `inventory`, `plugin-commands`, `store-verbs`, `cordis-accounts`) as a bundle the default template names (P5; the store verbs' row is switched on and is not among the protected rows) |

## Local modifications

Keep this log exhaustive: every divergence of a lifted file from dsh at the pin must be listed. Entries are grouped by kind, and each kind numbers its own entries:

- **Build (B)**: changes re-applied mechanically after every roll-in.
- **Upstream (U)**: a dsh change merged after the pin and applied here ahead of the next roll-in; each names the dsh commit.
- **Patch (P)**: a change agency owns, made only where dsh's way is contrary to what agency is for, citing the maintainer's ruling.
- **Stand-in (S)**: a package at dsh's own path, under its renamed name, that holds only the exports agency needs, copied from dsh, for an import that no lifted package can satisfy (DECISIONS "Satisfying an import", rule 2). Its files are new files; each names its donor in its first lines.

IDs are stable: remove an entry when its divergence no longer exists, never renumber or reuse an ID, and give a new entry the next number of its kind. Each entry names its files and line ranges at the pin, and states when it retires. The "Recorded lines" table at the end of this section is the same record in the form `scripts/lineage-check` reads.

### Build

- **B1 · The name table**: applied literal for literal to every lifted file, as `scripts/names/forward.pl`; `scripts/names/reverse.pl` is its inverse. No constant or indirection is introduced for names.

  | dsh | agency |
  |---|---|
  | `@deepseek-ai/dsh-<x>` (a lifted package) | `@agency-agency/<x>` |
  | `@deepseek-ai/dsh` (the CLI package) | `@agency-agency/agency` |
  | manifest key `dsh` in `package.json` | `agency` |
  | `engines.dsh` | `engines.agency` |
  | bin name and `'dsh'` passed as the app name | `agency` |
  | `DSH_HOME` | `AGENCY_HOME` |
  | home `~/.dsh` | `~/.agency/core` |
  | env prefix `DSH_` | `AGENCY_` |
  | lowercase env prefix `dsh_` | `agency_` |
  | `dshHomePath`, `dshPath` and like identifiers | `agencyHomePath`, `agencyPath` |
  | `dsh-profile-`, `.dsh-module-fallback`, `dsh plugin …` in messages | the same with `agency` |
  | `--dsh-version` (DECISIONS "Names" 2) | `--agency-version` |
  | the peer prefix `'@deepseek-ai/dsh-'` and its fixtures (DECISIONS "Names" 3) | `'@agency-agency/'` |
  | `HarnessError` | stays as dsh wrote it |

  `@deepseek-ai/cordis`, `@deepseek-ai/cordis-plugin-*`, `@deepseek-ai/cosmokit` and `@deepseek-ai/schemastery` keep their names. The lifted packages the table renames are app-boot, atomic-write, base, brand, cmdline, error, hmr, home-paths, host-plugin-inventory, http-proxy, launch-environment, official-bundles, package-manifest, plugin-manager, plugin-market-index, plugin-market, plugin-detail, util-values, credentials-local, credentials, authorization, experimental-plugin-market-bundle, timeout, subprocess, typert-protocol, native-command, config-editor, settings and sdk-protocol.

  Sites at the pin, counted as substitutions. First set (279 paths, 165 files changed, and `tsconfig.base.json`): 331 lifted-package specifiers (some written as the path pair `'@deepseek-ai', 'dsh-<x>'`), 65 `@deepseek-ai/dsh` (the CLI package), 222 documentation keys `deepseek-ai-dsh-<x>` in `README.i18n.yaml`, 198 `DSH_` environment names, 43 home paths `.dsh`, 151 manifest-key reads and writes (`.dsh`, `?.dsh`, `engines.dsh`, `package.json.dsh`), 661 bare `dsh` words (the key in object literals and JSON, the bin name and app-name literals, `dsh plugin …` and `dsh:` message text, prose naming the command), 40 `dsh-profile-` / `dsh-profile/`, 18 `.dsh-module-fallback`, 13 message lines after `\n`, 91 `dsh`-prefixed identifiers. Second set (185 files, and the 17 first-set files that name one of its packages; 126 files): 273 lifted-package specifiers, 176 documentation keys, 119 `DSH_` names, 8 home paths, 7 manifest-key reads, 43 bare words, 7 identifiers. The flag and the peer prefix: 25 flag sites (`apps/cli/src/plugin.ts`, `packages/boot/app-boot/src/profile-compatibility.ts`, the tests that pass it, the `plugin-manager` READMEs), the prefix at `packages/boot/app-boot/src/plugin-compatibility.ts:69` with its comment `:78` and the two `app-boot` README lines, and 12 fixtures in `packages/boot/app-boot/tests/plugin-compatibility.spec.ts` and `tests/compatibility-preflight.spec.ts` (`@deepseek-ai/dsh-session`, `-tools`, `-test` become `@agency-agency/session`, `/tools`, `/test`; the look-alike `@deepseek-ai/dshx` becomes `@agency-agencyx`). Third set (settings, sdk-protocol and the lowercase prefix): in `packages/settings/settings/` 23 specifiers, 10 documentation keys, 2 bare words and 1 peer-prefix site (`tests/profile-composition.ts:22`, which strips the package prefix from a row name); in older files the `settings` specifier at `apps/cli/package.json:169`, `packages/boot/plugin-market/package.json` (2), `src/index.ts:26`, `tests/configuration.spec.ts:9`, `packages/bundle/base/cordis.patch.yml:110` and `package.json:98`, the `sdk-protocol` `@module` at `packages/sdk/protocol/src/transport.ts:6`; the lowercase prefix at `packages/subprocess/subprocess/src/index.ts:63,65` and `tests/service.spec.ts:83,90,97` (the scrub matches the renamed `AGENCY_` prefix case-insensitively, so dsh's lowercase probe must follow it); one site in `vendor/`, the command name in prose at `vendor/README.md:62`. No other table name occurs in `vendor/`.

  Left as dsh wrote it, because the table has no row for it: `HarnessError`; identifiers that contain `Dsh` (`getDshRuntimeVersion`, `resolveDshHome`, `defaultDshHome`, `parseDshArgs`, the `Dsh…` types) and the constants `DSH_ENV_PREFIX`, `DSH_HOME_DIR_NAME`, `DSH_HOME_ENV`, `DEFAULT_DSH_HOME_DISPLAY`, `DSH_LAUNCH_ENVIRONMENT_KEY` (their values follow the table: `DSH_HOME_DIR_NAME = '.agency/core'`, `DSH_HOME_ENV = 'AGENCY_HOME'`, `DSH_ENV_PREFIX = 'AGENCY_'`); the word `DSH` in prose; `@deepseek-ai/dsh-<x>` for a package that is not lifted; `@deepseek-ai/dsh-core` as a resolution fixture's package name in `packages/boot/app-boot/tests/profile-resolution.spec.ts`; the `@deepseek-ai/dsh-` prefix named in prose in `packages/util/home-paths/` (`src/index.ts:206`, both READMEs); fixture names and temporary-directory prefixes in tests (`dsh-x`, `dsh-hmr-config-`, `dsh-plugin-market-detail-`, `dsh-weather`, `http://dsh.local`); the git ref namespace `refs/dsh/` in `packages/boot/plugin-market/src/repository-cache.ts:325,328` and its test (`tests/repository-cache.spec.ts:391`, and the path pair `'refs', 'dsh'` at `:205-206`, which `forward.pl` leaves alone); the short package names `dsh-app-boot`, `dsh-cmdline`, `dsh-hmr`, `dsh-plugin-market-index`, `dsh-plugin-detail`, `dsh-authorization`, `dsh-credentials-local` in README prose. Retire: never; each cut removes its own kept names.
- **B2 · Root `LICENSE`**: on the work branch the root `LICENSE` is agency's MIT licence. dsh's root `LICENSE` at the pin is kept unchanged, below a one-line source note, as `licenses/deepseek-harness.txt`. Retire: never.
- **B3 · Project references** (`scripts/apply-b3`, rule in `scripts/b3.mjs`): in every lifted `tsconfig.json` under `apps/` and `packages/`, a `references` entry is removed when its path names a project that is not in this repository (a dsh package that is not lifted, or one that was cut). Nothing else in those files changes; the layout of the entries that stay is kept. References into `vendor/` are dsh's text, since the Cordis set is lifted. dsh's own record of this kind of build edit is its `vendor/README.md` B2 ("All `tsconfig.json` files: regenerated … and declare project references. Retire: DSH-owned; keep on every sync"); dsh regenerates those files with `scripts/rescope-vendor.ts` for the vendored set only and has no script that drops references, so `apply-b3` has no donor. It is idempotent (a second run prints `0 files changed`); `--check` lists what a roll-in left to drop and exits 1. `scripts/lineage-check` accepts a lifted `tsconfig.json` that equals dsh's file under this rule, or under this rule and recorded lines (P26 adds a reference to `apps/cli/tsconfig.json`). Files: `apps/cli/tsconfig.json` (13 of 24 dropped), `packages/boot/plugin-manager/tsconfig.json` (7 of 24), `packages/boot/plugin-market/tsconfig.json` (2 of 18), `packages/host/plugin-inventory/tsconfig.json` (1 of 7). Removing an entry removes an edge of the build graph and no code. Retire: when the last reference to a non-lifted project is gone from every lifted `tsconfig.json`.
- **B4 · Node internals for the specs** (`vitest.config.ts`, a workspace file): both Vitest projects run their workers with `--expose-internals`. The product always runs with that flag, and dsh's native addon `node-addon-require-builtin` fails on every Nix-built Node, so dsh's specs that need Node internals reach them only through the flag and the lookups of P2, P3, P7 and P8, and the launcher the expected suites start takes it too (P23) (DECISIONS "Tests and Node internals"). dsh's own configs pass `--no-webstorage` only. Retire: when the addon works on the Node agency ships, or dsh's lookups use the flag.

### Upstream

None.

### Patches

- **P1 · `scripts/test-proxy-environment.spec.ts:36-37`**: the test "finds the configurations that declare a setup at all" lists the five Vitest configurations dsh has at the pin (`vitest.bench.config.ts`, `vitest.config.ts`, `vitest.e2e.config.ts`, `vitest.expected.config.ts`, `vitest.snapshot.config.ts`). agency has `vitest.config.ts` and `vitest.expected.config.ts`; the list now names those two. The other three serve suites that are not lifted: `benchmarks/`, `snapshots/` and the recorded-session corpus, and the real-API suite, which spends model tokens. A configuration that points at files that do not exist would be invented only to make this list true. The assertions that follow are unchanged. Retire: when one of the three configurations is added, its name returns to the list.
- **P2 · Node internals in the profile resolver** (`packages/boot/app-boot/src/profile-resolution/resolver.ts`, `internalModules()` `:762-776`): the statement at `:764`, `const addon = require('node-addon-require-builtin') as {…}`, becomes an object whose `requireBuiltin(moduleId)` first tries `require(moduleId)` when `process.execArgv` includes `--expose-internals`, and otherwise returns the addon's `requireBuiltin(moduleId)`; the addon's error still propagates, and `:765-776` are unchanged. Donor: `vendor/loader/src/internal.ts:107-117` (`requireInternal`) and `packages/boot/hmr/src/package-manifest.ts:69-84`, which look internals up the same way. Reason: agency is installed through Nix (RULES), and the addon fails on every Nix-built Node ("Unsupported/no-getter"; DECISIONS "Hot reload on a Nix Node"), so profile resolution could not start. Where the addon works and the flag is absent, behaviour is dsh's. Guard: dsh's resolution specs (reverted, 5099 of 5789 app-boot tests fail). Retire: when dsh's `internalModules()` looks internals up this way, or the addon works on the shipped Node.
- **P3 · Node internals in the app-boot specs**: new `packages/boot/app-boot/tests/internal-addon.ts` exports `internalAddon()`, P2's lookup, with its donor in its first lines. The calls that load the addon directly become `internalAddon()`, the rest of each statement unchanged: `tests/profile.spec.ts:119`; `tests/profile-resolution.spec.ts:80, 94, 857, 1367, 1397, 1424`; `tests/linked-resolution-matrix.spec.ts:97` (`requireHere('node-addon-require-builtin')`). Each file gains `import { internalAddon } from './internal-addon.ts'` after its last import (`:35`, `:31`, `:11`). No assertion changes. Retire with P2.
- **P4 · app-boot: the system-prompt type import**: `packages/boot/app-boot/tests/app-boot.spec.ts:8` (`import type {} from '@deepseek-ai/dsh-system-prompt'`) and `packages/boot/app-boot/package.json:64` (the devDependency) are deleted. Reason: dsh's agent system prompt; RULES: nothing agentic in the core; DECISIONS "Satisfying an import" rule 3 (rules 1 and 2 cannot apply to an agent package). The import binds nothing. Retire: never.
- **P5 · official-bundles: agency's installation data** (`packages/util/official-bundles/src/`). `bundles.ts`: `PROFILE_TEMPLATES` (`:10-26`): dsh's five templates (`:11-25`) become `default: { bundles: ['@agency-agency/base', '@agency-agency/experimental-plugin-market-bundle'] }`; `OPTIONAL_BUNDLES` loses its 20 entries (`:59-78`) and `ON_DEMAND_BUNDLES` its 2 (`:83-84`), each keeping its declaration and `]`. `catalog.generated.ts`: `OFFICIAL_ON_DEMAND_CATALOG`'s two entries (`:7-22`) are deleted, leaving `= [` and `]`, the empty form dsh's generator (`scripts/gen-official-bundle-catalog.ts:102-114`) prints. `plugin-manager.ts` `PROTECTED_PLUGINS` (`:8-18`): `dsh-api-gateway`, `dsh-host-webserver`, `dsh-client-modules`, `dsh-client-ui-plugin-manager`, `dsh-typert-registry`, `dsh-api-remotes`, `dsh-api-remote-access`, `dsh-client-connection`, `dsh-host-frontend-static` and `dsh-tools` are removed from `:10-16`; plugin-manager, cordis-plugin-loader, cordis-plugin-include, host-plugin-inventory, cordis-plugin-timer and hmr remain, and after hmr (`:17`) two lines add agency's management rows `@agency-agency/commands`, `commands-socket`, `inventory` and `plugin-commands`. The `default` template's third bundle is `@agency-agency/bundle` (agency's own rows, `packages/agency/bundle`), and the launcher's manifest depends on it (`apps/cli/package.json`, after `:122`, among the lines P20 deletes), as dsh's launcher depends on every bundle its templates name. Every other list in the package is dsh's text. Tests: `tests/official-bundles.spec.ts` (the imports `:5-6`; `:10-11` "offers nothing on demand"; new "ships no optional bundle"; "Optional Office bundle" `:30-42` removed; the templates case `:43-53` retitled "stack the store client bundle and agency's own bundle on base" with the one template; new describe "Protected plugins", the ten names); `packages/boot/app-boot/tests/profile.spec.ts` (`:365-367` `web` becomes `default`; after the imports, `vi.mock` of `@agency-agency/official-bundles` adds dsh's `headless` template so the installation-owned tuple case runs on dsh's tuple); `packages/boot/app-boot/tests/profile-sanitize.spec.ts:25-26`; `apps/cli/tests/profile-initialization.spec.ts` (the template `web` becomes `default` at `:86, 93, 99, 115, 121, 135, 138, 153, 172, 198, 207, 221, 244, 256`, and the case-variant case `:212-213` uses `Default` against the shipped `default`, where it used `Web` against `web`) and `apps/cli/tests/plugin.spec.ts:145,166` (`PROFILE_TEMPLATES.default`). Reasons: RULES "The default profile is data and names only what this build ships"; DECISIONS: the store row is an ordinary row of the default profile, switched on; Tom: "there is no such thing as 'dsh own bundles' in agency" (dsh's optional list also holds the store bundle, which agency's template selects); RULES nothing agentic (dsh's on-demand entries are the Claude Code and Codex subagent bundles); DECISIONS "Only the rows DSH protects, less the web and gateway ones, are protected" and "The command" ("plus the rows that are agency's management surface in place of DSH's web rows: `commands`, `commands-socket`, `inventory`, `plugin-commands`"); the default template names base, the store bundle and agency's own bundle; Tom, 30 Nov: "i really like the fact that herdr-core or anythign actually 'agentic' is not part of the protected plugins" (`dsh-tools`); `dsh-typert-registry` is counted with the gateway (it holds the Remote invocation descriptors Remote calls resolve through). Retire: never.
- **P6 · bundle/base: agency's rows** (`packages/bundle/base/`). `cordis.patch.yml`, deletions only, keeping the header `:1-15`, `plugin-manager` `:20-22`, `timer` `:24-25`, `hmr` `:27-32`, `config-editor` `:102-107`, `settings` `:109-112`, `authorization` `:113-118` and `credentials` `:129-130`; deleted: `tool-plugin-manager` `:16-19`, `:34-101`, `:120-128` and `:131-570`. `package.json` `dependencies` (`:39-142`): only `@deepseek-ai/cordis-plugin-timer` and `@agency-agency/{authorization,config-editor,credentials-local,hmr,plugin-manager,settings}` stay; the last kept line loses its comma. `tests/base.spec.ts`: in case 1 the assertions on cut rows (`:29-34`, `:40-46`) and on web dependencies (`:49-51`) are deleted, and in place of the row count it asserts the exact ids `plugin-manager, timer, hmr, config-editor, settings, authorization, credentials`; case 2 (`:54-81`, shell stacks gated by platform) is deleted with its imports `existsSync` and `evaluate` (`:6`, `:11`); dsh's four subagent-absence assertions stay. Reason: RULES "cut what imports agent, llm, web, gateway or remote code" and "not in the core, ever: anything agentic, a web server, an API gateway". The deleted rows load agent, llm, session, web, gateway, sandbox, telemetry-export and DeepSeek-account packages, none of them lifted; `tool-plugin-manager` is the model-facing tool (`plugin-manager/src/tools.ts`, left out). The `settings` row stays as dsh has it (DECISIONS "The command": settings carries config changes and its row is in the base profile). Retire: never.
- **P7 · hmr: Node's package binding under `--expose-internals`** (`packages/boot/hmr/src/package-manifest.ts:87`, in `loadNodeInternals` `:86-97`): `requireInternal('internal/bootstrap/realm')` becomes `requireInternal(process.execArgv.includes('--expose-internals') ? 'internal/test/binding' : 'internal/bootstrap/realm')`. Reason: DECISIONS "Hot reload on a Nix Node": `internal/bootstrap/realm` stays private under the flag and the addon fails on Nix Node, so `invalidate()` threw a TypeError at every reconcile (failed imports never retried, `package.json` edits not seen). `internal/test/binding` exports the same `internalBinding`, and under the flag `requireInternal` takes it with `require`. The builtin addon is then never loaded under the flag: dsh's route to `internal/bootstrap/realm` falls through to it, and it unpacks itself into `os.tmpdir()` (`node-addon-native-custom-loader-<uid>/…`, 299 KB) before it fails on a Nix Node, a write outside the core's home (RULES, Done line 7). Without the flag the lookup is dsh's. No dsh donor for the module name. dsh's case "falls back to the builtin addon for internals that --expose-internals does not expose" (`tests/package-manifest.spec.ts:425-438`) is unchanged and passes, through `internal/test/binding`; its title names dsh's route. Side effect: Node prints "internal/test/binding: These APIs are for internal testing only" once per process (`--disable-warning=internal/test/binding` silences it). New `tests/package-manifest-temporary.spec.ts` (donor named in its first lines: the child-process case of `tests/package-manifest.spec.ts:263-285`): a child Node with the flag and an empty `TMPDIR` invalidates a manifest and leaves `TMPDIR` empty. Guard: dsh's own specs (reverted, 101 of 240 hmr tests fail) and the new spec (with the line's earlier form, `realm ?? test/binding`, `TMPDIR` held `node-addon-native-custom-loader-1000`). Retire: when dsh reaches the binding under the flag, or the addon works on the shipped Node.
- **P8 · hmr spec: internals at file load** (`packages/boot/hmr/tests/package-manifest.spec.ts:13`): the addon becomes `nativeAddon`, and `addon` an object whose `requireBuiltin(id)` returns `nativeAddon.requireBuiltin(id)`; when that throws and `--expose-internals` is in `execArgv` it returns `require(id === 'internal/bootstrap/realm' ? 'internal/test/binding' : id)`, else it rethrows (9 lines for 1; `:14-24` unchanged). Reason as P7. Retire with P7.
- **P9 · plugin-manager: no bundle detail reader or route** (`packages/boot/plugin-manager/src/index.ts`): `:13` drops `RemoteError, remoteErrorOf`; `:14-18` the plugin-detail, timeout, client-connection and bundle-detail imports; `:45` `BundleDetail`; `:84-91` the Config `detail*` fields; `:94-96` `DETAIL_FILE_PATH`; `:340-343` the schema keys; `:369` the `detail` field; `:390-394` its assignment; `:408-412` the `connection` route; `:414-456` `readBundleDetail`, `listedBundle` and `serveDetailFile`. `tests/manager.spec.ts`: new case "takes no bundle detail limits…" after `:1746`. Reason: the web detail page; the route is the web server's and `bundle-detail.ts` is left out (RULES: cut web). Retire: never.
- **P10 · plugin-manager: no plugin references**: `src/index.ts:39` and `:399-407` (the `installPluginReference` effect); `tests/manager.spec.ts:29-32` (the agent, llm, session and grammar imports) and `:2633-2734` (3 cases). Reason: `plugin-reference.ts` imports dsh-agent and dsh-llm (left out). Retire: never.
- **P11 · plugin-manager: no on-demand catalog listing** (`src/index.ts`): `:25` (`getDshRuntimeVersion`), `:28` (`OFFICIAL_ON_DEMAND_CATALOG`), `:33` (`officialBundleInstallTarget`), `:539-540`, `:543`, `:549-568`, `:582`, `:584`, `:597`, `:605-606`, `:614-615`, `:618`: `official` is `optional`, and the catalog fields `offered`, `target`, `targetError` and `catalogMeta` go. `tests/manager.spec.ts:1830-1918` and `:1953-2026` (8 cases: they test the catalog listing or the install target, both cut; the kept behaviour of the first three is covered by "boots with %s", the update cases asserting `--save-exact`, and "removes a selected bundle no dependency holds…"); new case "lists no on-demand catalog entry…" after `:406`. Reason: `official-install-target.ts` is left out as dsh product data, and agency's catalog is empty (P5). Retire: never.
- **P12 · plugin-manager and plugin-inventory manifests: no agent, tool, sandbox or web names**. `packages/boot/plugin-manager/package.json`: `:25-32` (`./catalog`, `./grammar`), `:51-55` (`./tools`, `./tools/locale/*.json`), `:64` (the `locale/tools/*.json` files entry): exports of left-out files; `:96`, `:99`, `:102-104` (peers llm, tools, sandbox-policy, sandbox, user-approval; `:101` loses its comma); `:109-111` (the user-approval meta); `:121`, `:124-126`, `:128`, `:132-138` (devDependencies). `packages/host/plugin-inventory/package.json`: `:57`, `:62-66`, `:71` (agent-preset-registry). Reason: RULES cut list. Retire: never.
- **P13 · plugin-manager specs: pnpm and agency's bundle data** (`tests/manager.spec.ts`): `:304`, `:873` and `:1522` take pnpm from `../../../../node_modules/pnpm/bin/pnpm.mjs`, the root devDependency (dsh's path is under `apps/desktop/`, which agency does not carry); `:1031-1033` drop `dsh-typert-registry`, `dsh-api-remotes` and `dsh-api-remote-access`, which P5 no longer protects; after the imports (`:34`) a `vi.mock` of `@agency-agency/official-bundles` gives `OPTIONAL_BUNDLES` and `OFFICIAL_ON_DEMAND_CATALOG` the first entries of dsh's lists, so the cases that read them keep running. Retire: with P5.
- **P14 · plugin-inventory: no remote gateway and no preset roster**. `src/index.ts`: `:5-6` (preset type import), `:8` (typert import), `:12` (`AgentPresetPluginGroup`), `:50-77` (`PluginInventoryGateway` and the default export), `:104`, `:106-120` (the preset branch; the result is `{ entries, ...management }`). `src/types.ts`: `:30-66` and `:72-76` (the `AgentPreset*` types and the snapshot's `agentPresets`). `tests/inventory.spec.ts`: `:6`, `:9-11` (imports), `:29`, `:37-39` (the harness reads `readPluginInventory`), `:68` (describe title), `:95-151` and `:222-253` (3 cases), `:187-188`; two new cases after `:175` (exports no remote service; reads no agent-preset roster). Reason: the lift map's web gateway row and the agent preset registry; nothing mounts the gateway, and the command packages call `readPluginInventory`. Retire: never.
- **P15 · plugin-market: no detail-image route**. `src/index.ts`: `:16` (`detailImageResponse`), `:25` (the comment loses "and the `connection` Fetch routes"), `:28` (the client-connection type import), `:87-89`, `:156-160`, `:349-364`. `tests/configuration.spec.ts:73` (title: "and serves its images" goes) and `:115-121`. `tests/detail-remote.spec.ts:158-183`, with a case "registers no detail-image route…" in their place. `package.json`: `:25-28` (`./tools`), `:80` (dsh-tools peer), `:93`, `:95`, `:100-103`, `:106-107` (connection, llm, system-prompt, tool-registry-native, tool-testkit, tools, session-projection). Reason: DECISIONS "the web page left out" and `tools.ts` left out. Retire: never.
- **P16 · plugin-market `tsdown.config.ts:18`**: `alwaysBundle` adds `/^@agency-agency\//`. After B1 the Worker's closure is under `@agency-agency/`, which dsh's `/^@deepseek-ai\//` no longer matches; the path-loaded Worker would then `require` a workspace package and fail outside `node_modules`. Guard: `tests/built-worker.e2e.ts` case 2 (run by hand; no config here runs `*.e2e.ts`). Retire: never (it follows B1).
- **P17 · plugin-market bundle: no web page**: `cordis.patch.yml:9-10` (the `ui-plugin-market` row) and `package.json:40` (`@deepseek-ai/dsh-client-ui-plugin-market`). New `tests/patch.spec.ts`, in the shape of `packages/bundle/base/tests/base.spec.ts` (dsh has no test for this bundle). The comment at `cordis.patch.yml:1-4` still names the Discover tab, as dsh wrote it. Reason: DECISIONS "the web page left out". Retire: never.
- **P18 · typert-protocol fixture: the agent context key** (`packages/typert/protocol/tests/fixtures/source-launch.ts`, after `:6` and `:8`): the import gains `type TypertContext`, and a `declare module '@agency-agency/typert-protocol'` block adds `agent: TypertContext<string>` to `TypertContextMap`, with dsh's doc comment. In dsh the key comes from the agent package's augmentation (`packages/core/agent/src/types.ts:33-36`, `TypertContext<SessionId>`), which agency does not carry, so the fixture failed to typecheck (TS2345). The spec that launches it (`tests/protocol.spec.ts:130-137`) is unchanged. Retire: never.
- **P19 · launcher spec: HMR across cut bundles** (`apps/cli/tests/profile-hmr.spec.ts`): the first case's assertion on the base and `web-app` composition (`:25`) composes `base` alone (dsh's `web-app` patch has no `hmr` row, so the asserted `root: []` is base's) and the case is titled "…in the base composition" (`:24`); the cases "%s disables HMR with a bundle override" over `headless`, `sdk-app` and `acp-app` (`:29-34`) and "keeps the standalone sdk-minimal tree free of HMR" (`:41-44`) are deleted. They compose dsh bundles that are not lifted; the base-only cases stay. Retire: never.
- **P20 · launcher manifest: no dsh packages agency does not have** (`apps/cli/package.json`): the `dependencies` and `devDependencies` entries naming the 123 dsh packages that are not in this repository (the agent, llm, session, tool, sandbox, web, gateway, connector, storage and desktop packages of dsh's product), and `@agentclientprotocol/sdk` (the agent client protocol, used only by the left-out ACP suites), are deleted: pin lines `:36-38`, `:41-42`, `:44-53`, `:55`, `:57`, `:59-98`, `:104`, `:107-126`, `:130-142`, `:144-168`, `:170-177`, `:182-183` (the last kept entry of each list loses its comma). Reason: RULES "not in the core, ever: anything agentic … a web server, an API gateway", which `scripts/check-boundary` enforces; the launcher's source imports none of them. It also retires every `'-'` override of the workspace. Retire: never.
- **P21 · typert-protocol e2e: no gateway case** (`packages/typert/protocol/tests/built-runtime.e2e.ts`): the case "recognizes source and built Cordis Contexts in an active built RemoteAccess plugin" (`:12-61`) and the `execFileSync` import only it used (`:1`) are deleted. It runs `@deepseek-ai/dsh-api-remote-access`, the gateway's remote access, which is not lifted; the first case (the protocol entry is free of Zod imports) stays. Reason: RULES cut gateway and remote code. Retire: never.
- **P22 · settings: the agent names of its manifest and fixture** (`packages/settings/settings/`): `package.json` drops `@deepseek-ai/dsh-session` (peer `:42`, devDependency `:48`) and `@deepseek-ai/dsh-agent-default-model` (devDependency `:53`); `tests/configuration-fixture.ts:12` imports `./default-model.ts` in place of `@deepseek-ai/dsh-agent-default-model`. New `tests/default-model.ts`: dsh's `packages/core/agent-default-model/src/index.ts` `Config`, `static Config`, the constructor's `settings.configure({ auto: false })` and `currentSelection`, as dsh wrote them, with the donor in its first lines; `saveSelection` and the agent, llm and brand types are dropped. dsh's settings specs (`configuration.spec.ts`, `configuration-inheritance.spec.ts`, `editor-failures.spec.ts`) run on it unchanged. Reason: RULES nothing agentic; no file here imports the session package. Retire: never.
- **P23 · launcher expected suites: the launcher runs with `--expose-internals`**: `apps/cli/tests/plugin-compatibility.expected.e2e.ts:30` and `apps/cli/tests/dump-config-schema.expected.e2e.ts:95` start the built launcher as `node --expose-internals lib/bin.js …` where dsh starts `node lib/bin.js …`; nothing else in either spec changes. Reason: DECISIONS "Tests and Node internals": the product always runs with that flag (the wrapper sets it), and dsh's native addon fails on a Nix-built Node, so without the flag the launcher's profile resolution (P2) cannot reach Node internals and 11 of the 12 expected cases fail (`node-addon-require-builtin unsupported: Unsupported/no-getter`). Node does not accept the flag in `NODE_OPTIONS`, so the spawn line is the one place to pass it. Retire with P2.
- **P24 · launcher: bare `agency` boots the profile named `default`** (`apps/cli/src/args.ts:218`): the last branch of the shorthand expansion, `: argv`, becomes `: first === undefined ? ['--profile', 'default'] : argv`, so `agency` with no arguments is parsed as `agency --profile default`, the one template this build ships (P5). P26 then replaced the statement's first branch, so it reads `first === undefined ? ['--profile', 'default'] : argv`. Every other argv is parsed as dsh does but for P26's client mode; launcher flags with no profile still stop with `error: --profile <name> is required`. `tests/args.spec.ts`: `expect(exitCode([])).toBe(1)` (`:227`) is deleted and a case after `:225` asserts that `[]` resolves to the boot of `default`; every other assertion is dsh's. Reason: RULES Done line 1 ("`agency` … starts a core") and DECISIONS "The command": dsh's "--profile is required" is contrary to it. Guard: the new case (with `:218` reverted: `expected { mode: 'exit', exitCode: 1 } to deeply equal { mode: 'profile', …(3) }`). Retire: never.
- **P25 · app-boot: the socket row is required at startup** (`packages/boot/app-boot/src/index.ts`, `requiredStartupEntryIds` `:970-981`): after `'sdk-jsonrpc-server',` (`:980`) one line adds `'commands-socket',`, the id of the socket row in agency's bundle. dsh's ids stay; they name rows agency does not have, so they require nothing. An enabled required row that does not activate is a `StartupError`, so a core that cannot listen, or a second core on the same profile, exits 1. Reason: DECISIONS "Startup" ("plus one added id, the socket row: one recorded edit") and "The command" ("a core that cannot listen, or a second core on the same profile, exits 1"). Guard: the expected suite `packages/agency/bundle/tests/core.expected.e2e.ts`, case "a second agency on the same home and profile exits 1 with the socket's message, and the first keeps answering" (with the line removed the second core keeps running and the case fails at the config's test timeout: `Error: Test timed out in 120000ms`). Retire: never.
- **P26 · launcher: `agency <word>` is a command for the running core** (`apps/cli/`). `src/args.ts`: the module comment's shorthand sentence (`:13`); after `:59` a `ClientInvocation` (`mode: 'client'`, `args`) joins the union (`:71`); the usage (`:165`) reads `--profile <name> [options] [app-args...]`, then `agency <command> [args...]`, then the `plugin` line; at the expansion (`:216-218`) a first token that is not a flag and not `plugin` returns `{ mode: 'client', args }` with argv verbatim, in place of dsh's expansion to `--profile <word>`, and P24's branch stays. `src/bin.ts`: after `:57` a `case 'client'` imports `runClient` from `@agency-agency/cli` and runs it with `defaultProfile: 'default'`. `package.json`: `@agency-agency/cli` is a dependency (after `:122`, among the lines P20 deletes); `tsconfig.json`: a reference to `../../packages/agency/cli` after the last one (`:81`). `tests/args.spec.ts`: each argv that began with a profile name (dsh's shorthand) gains `'--profile'` in front, so every case keeps testing the boot it tested (`:32-33`, `:43`, `:57`, `:79`, `:85-89`, `:97`, `:103`, `:107`, `:118`, `:160-162`, `:182`, `:184`, `:191`, `:198`, `:208`, `:214`, `:216-221`, `:239-241`, `:245`); two titles lose the word "shorthand" (`:26`, `:90`); the case "expands %s without looking up profiles" (`:61`, `:71`) asserts, over the same words and argument lists, that each goes to the client verbatim. Reason: DECISIONS "The command": "`agency <word>` goes to the client, not to `--profile <word>`. Recorded edit: a `client` mode in `args.ts` and a `case` in `bin.ts`. `agency plugin …` stays DSH's pnpm mode." Guard: the client case (with the early return removed, 9 cases fail: `expected { mode: 'exit', exitCode: 1 } to deeply equal { mode: 'client', args: [ 'web' ] }`). Retire: never.
- **P27 · launcher help: only what this build has** (`apps/cli/src/args.ts`): the examples (`:101-109`: `agency web`, `rescue --from-default-profile web` with its second line, `headless`, `tui --patch`, `tui --resume`, `web --help`, and `plugin --profile tui add`, which installs into the terminal-UI profile) and the heading `Examples:` they leave empty go, and so does the description (`:166`), which names "DeepSeek Harness". Nothing is reworded. The help lists no client verbs: neither dsh's launcher nor the prototype's asks the core's table for its help, so the launcher names only `agency <command> [args...]` (P26), and the client's own help (`agency <command> --help`) lists the running core's table. Reason: DECISIONS "Help text". Guard: none in the specs; the built launcher's `--help` is printed in the integration report. Retire: never.

### Stand-ins

- **S1 · `packages/sdk/protocol/`, as `@agency-agency/sdk-protocol`**: the command packages import its JSON-RPC line transport. `src/transport.ts` and `tests/transport.spec.ts` are lifted (manifest above). New, each with a donor note: `src/index.ts` (dsh's `:11-12`, the transport exports; dsh's module comment `:1-10` and the type exports `:13-43` from `src/types.ts` are not taken); `package.json` (dsh's, with a `"//"` note and a one-line description; the peers and devDependencies `:30-46`, `dsh-commands`, `dsh-llm`, `dsh-session`, `dsh-subagent`, `dsh-user-questions` and Cordis, are dropped); `tsconfig.json` (dsh's, with no `references`: `:9-31` served `src/types.ts`). Not taken: `src/types.ts` (it imports llm, session, commands, subagent and user-questions) and the READMEs. Retire: when agency stops importing it, or dsh ships the transport alone.

### Recorded lines

`scripts/lineage-check` reads this table: a difference between a lifted file (after `scripts/names/reverse.pl`) and dsh's file at the pin passes only where a row names the file and pin lines that contain it. `whole` is a whole-file replacement; `new` is a file in a lifted package's directory that dsh does not have; an insertion is recorded by the pin line it follows.

| Entry | File | Pin lines |
|---|---|---|
| B2 | `LICENSE` | whole |
| P1 | `scripts/test-proxy-environment.spec.ts` | 36-37 |
| P2 | `packages/boot/app-boot/src/profile-resolution/resolver.ts` | 764 |
| P3 | `packages/boot/app-boot/tests/internal-addon.ts` | new |
| P3 | `packages/boot/app-boot/tests/profile.spec.ts` | 35, 119 |
| P3 | `packages/boot/app-boot/tests/profile-resolution.spec.ts` | 31, 80, 94, 857, 1367, 1397, 1424 |
| P3 | `packages/boot/app-boot/tests/linked-resolution-matrix.spec.ts` | 11, 97 |
| P4 | `packages/boot/app-boot/tests/app-boot.spec.ts` | 8 |
| P4 | `packages/boot/app-boot/package.json` | 64 |
| P5 | `packages/util/official-bundles/src/bundles.ts` | 11-24, 59-78, 83-84 |
| P5 | `packages/util/official-bundles/src/catalog.generated.ts` | 7-22 |
| P5 | `packages/util/official-bundles/src/plugin-manager.ts` | 10-17 |
| P5 | `packages/util/official-bundles/tests/official-bundles.spec.ts` | 5-6, 10-11, 30-42, 44, 46-50, 53 |
| P5 | `packages/boot/app-boot/tests/profile.spec.ts` | 35, 365-367 |
| P5 | `packages/boot/app-boot/tests/profile-sanitize.spec.ts` | 25-26 |
| P5 | `apps/cli/tests/profile-initialization.spec.ts` | 86, 93, 99, 115, 121, 135, 138, 153, 172, 198, 207, 212-213, 221, 244, 256 |
| P5 | `apps/cli/tests/plugin.spec.ts` | 145, 166 |
| P5 | `apps/cli/package.json` | 123-126 |
| P6 | `packages/bundle/base/cordis.patch.yml` | 16-19, 34-101, 120-128, 131-570 |
| P6 | `packages/bundle/base/package.json` | 41-49, 51-59, 62-69, 71-80, 82-141 |
| P6 | `packages/bundle/base/tests/base.spec.ts` | 6, 11, 29-34, 40-46, 49-82 |
| P7 | `packages/boot/hmr/src/package-manifest.ts` | 87 |
| P7 | `packages/boot/hmr/tests/package-manifest-temporary.spec.ts` | new |
| P8 | `packages/boot/hmr/tests/package-manifest.spec.ts` | 13 |
| P9 | `packages/boot/plugin-manager/src/index.ts` | 13-18, 45, 84-91, 94-96, 340-343, 369, 390-394, 408-456 |
| P9 | `packages/boot/plugin-manager/tests/manager.spec.ts` | 1746 |
| P10 | `packages/boot/plugin-manager/src/index.ts` | 39, 399-407 |
| P10 | `packages/boot/plugin-manager/tests/manager.spec.ts` | 29-32, 2633-2734 |
| P11 | `packages/boot/plugin-manager/src/index.ts` | 25, 28, 33, 539-540, 543, 549-568, 582, 584, 597, 605-606, 614-615, 618 |
| P11 | `packages/boot/plugin-manager/tests/manager.spec.ts` | 406, 1830-1918, 1953-2026 |
| P12 | `packages/boot/plugin-manager/package.json` | 25-32, 51-55, 64, 96, 99, 101-104, 109-111, 121, 124-126, 128, 132-138 |
| P12 | `packages/host/plugin-inventory/package.json` | 57, 62-66, 71 |
| P13 | `packages/boot/plugin-manager/tests/manager.spec.ts` | 34, 304, 873, 1031-1033, 1522 |
| P14 | `packages/host/plugin-inventory/src/index.ts` | 5-6, 8, 12, 50-77, 104, 106-120 |
| P14 | `packages/host/plugin-inventory/src/types.ts` | 30-66, 72-76 |
| P14 | `packages/host/plugin-inventory/tests/inventory.spec.ts` | 6, 9-11, 29, 37-39, 68, 95-151, 175, 187-188, 222-253 |
| P15 | `packages/boot/plugin-market/src/index.ts` | 16, 25, 28, 87-89, 156-160, 349-364 |
| P15 | `packages/boot/plugin-market/tests/configuration.spec.ts` | 73, 115-121 |
| P15 | `packages/boot/plugin-market/tests/detail-remote.spec.ts` | 158-183 |
| P15 | `packages/boot/plugin-market/package.json` | 25-28, 80, 93, 95, 100-103, 106-107 |
| P16 | `packages/boot/plugin-market/tsdown.config.ts` | 18 |
| P17 | `packages/experimental/plugin-market-bundle/cordis.patch.yml` | 9-10 |
| P17 | `packages/experimental/plugin-market-bundle/package.json` | 40 |
| P17 | `packages/experimental/plugin-market-bundle/tests/patch.spec.ts` | new |
| P18 | `packages/typert/protocol/tests/fixtures/source-launch.ts` | 6-8 |
| P19 | `apps/cli/tests/profile-hmr.spec.ts` | 24-25, 29-35, 41-44 |
| P20 | `apps/cli/package.json` | 36-38, 41-42, 44-53, 55, 57, 59-98, 104, 107-126, 130-142, 144-168, 170-177, 182-183 |
| P21 | `packages/typert/protocol/tests/built-runtime.e2e.ts` | 1, 12-61 |
| P22 | `packages/settings/settings/package.json` | 42, 48, 53 |
| P22 | `packages/settings/settings/tests/configuration-fixture.ts` | 12 |
| P22 | `packages/settings/settings/tests/default-model.ts` | new |
| P23 | `apps/cli/tests/plugin-compatibility.expected.e2e.ts` | 30 |
| P23 | `apps/cli/tests/dump-config-schema.expected.e2e.ts` | 95 |
| P24 | `apps/cli/src/args.ts` | 218 |
| P24 | `apps/cli/tests/args.spec.ts` | 225, 227 |
| P25 | `packages/boot/app-boot/src/index.ts` | 980 |
| P26 | `apps/cli/src/args.ts` | 13, 59, 71, 165, 216-218 |
| P26 | `apps/cli/src/bin.ts` | 57 |
| P26 | `apps/cli/package.json` | 123-126 |
| P26 | `apps/cli/tsconfig.json` | 81 |
| P26 | `apps/cli/tests/args.spec.ts` | 26, 32-33, 43, 57, 61, 71, 79, 85-90, 97, 103, 107, 118, 160-162, 182, 184, 191, 198, 208, 214, 216-221, 239-241, 245 |
| P27 | `apps/cli/src/args.ts` | 101-109, 166 |
| S1 | `packages/sdk/protocol/src/index.ts` | new |
| S1 | `packages/sdk/protocol/package.json` | new |
| S1 | `packages/sdk/protocol/tsconfig.json` | new |

## Rolling in a new dsh

Done weekly, with plain git and no tool of agency's own beyond the scripts named here. OLD is the pin above, NEW the dsh commit to move to. The same steps add a package that was not lifted before (a "set"); that variant is step 2's second paragraph. The steps were last run, for the third set (Cordis from `vendor/`, settings, the bundle's packaging), at `841f76d3` (OLD = NEW).

1. In a dsh clone, read what changed on the lifted paths: `git log --oneline OLD..NEW -- <paths>` and `git diff --stat OLD NEW -- <paths>`. Look for breaking subjects (`!`), new files and deleted files. Read `vendor/README.md`'s diff: it is dsh's own log of its Cordis changes.
2. On `upstream/dsh` (a worktree of it, under `/tmp`), refresh every lifted path from NEW (`git -C <dsh> show NEW:<path> > <path>`), add the new files of whole packages and delete the files dsh deleted, leaving out what the list above leaves out. Commit it as `dsh <NEW>` (a subject after the colon names a set).

   To add a package: print its import closure (the `@deepseek-ai/dsh-*` names imported by its `src/`, `tests/` and named in its `package.json`) and lift it only if every name is already in the lift set or is npm and none is an agent, llm, web, gateway or sandbox package. Copy the files from the clone at the same relative paths, tracked files only; then check, on the branch, with `cmp` of every `git ls-files` path against the clone, and with `diff <(git ls-tree -r upstream/dsh | sort -k4) <(for each path: git -C <dsh> ls-tree NEW -- <path> | sort -k4)`, which must be empty (blob ids and modes).
3. On the work branch, `git merge upstream/dsh` (always a real merge commit). Git uses the old pristine copy as the merge base, so only dsh hunks that touch a renamed or edited line conflict, and new files never do. In a conflict, take dsh's side and re-apply the name table or the entry by hand.
4. Apply the name table as its own commit: `perl -pi scripts/names/forward.pl <files>` over the files that arrived, and over every older lifted file that names a package that has just arrived (add the package to the list in both `forward.pl` and `reverse.pl` first). Then look for sites the table missed: `grep -rn "'dsh'\|\.dsh\b\|@deepseek-ai/dsh-\|DSH_\|dsh_" <paths>`. Anything it prints that B1 or an entry does not cover is a new site to rename. Grep for `dsh-agent` and `dsh-llm` too: a new import of either brings the agent runtime back and must be cut; `scripts/check-boundary` fails on it.
5. Read the dsh root files the workspace files derive from (`git -C <dsh> diff OLD NEW -- package.json pnpm-workspace.yaml tsconfig.base.json tsconfig.json tsconfig.host.json tsdown.config.ts vitest.config.ts`) and carry over what bears on the lifted set: `tsconfig.base.json` `paths` (dsh's own lines, through the name table, whose target exists here, in dsh's order), the references of `tsconfig.host.json`, the workspace globs and overrides. npm ranges are the ones dsh's own manifests carry; nothing is re-pinned. A dsh package a lifted manifest names but agency does not have is cut from that manifest by an entry (as P12, P15, P20), not dropped by an override. Run `pnpm install --no-frozen-lockfile` once, commit the lockfile, and check `pnpm install --frozen-lockfile`.
6. Run `scripts/with-node scripts/apply-b3` (B3) and check it with `--check`.
7. Run `./check`: `scripts/lineage-check` lists every difference from dsh that no entry records, with its pin lines (renumber the "Recorded lines" rows of entries whose lines moved; a hunk that is new is either the name table, an entry to write, or a mistake), `scripts/check-boundary` lists every banned import, then the typecheck and every unit spec. Then `./check-runtime`, then update the pin in this file and the log.

## Numbers the lift brings

dsh's numeric defaults stay as dsh wrote them until the maintainer's own pass over limits. No number was added or changed by any entry above. Read in the lifted files at the pin (a grep for constants, `.default(…)`, `min(`/`max(` and timeouts, then read at each line; not a proof that nothing was missed):

- Launcher: `PROCESS_SHUTDOWN_TIMEOUT_MS` 5,000 (`apps/cli/src/process-shutdown.ts:4`).
- app-boot: `FAIL_LOUD_RELEASE_TIMEOUT_MS` 2,000 (`packages/boot/app-boot/src/index.ts:861`); `inspect` `depth: 4`, `maxArrayLength: 50` (`:915`); `MAX_ICON_BYTES` 256 KiB (`src/package-meta.ts:16`); the startup composition capture of 256 plugin rows and 256 missing-service observations (`src/startup-diagnostics.ts:86,101,102`).
- atomic-write (`packages/util/atomic-write/src/index.ts`): `WINDOWS_RENAME_RETRY_INITIAL_MS` 20, `_MAX_MS` 200, `_LIMIT` 8 (`:21-23`); `LOCK_RETRY_INITIAL_MS` 20, `LOCK_RETRY_MAX_MS` 200 (`:186-187`); `DEFAULT_LOCK_WAIT_MS` 2,000 (`:198`); the takeover digest slice 16 (`:154`).
- hmr: `debounce` 100 ms (`packages/boot/hmr/src/index.ts:224`); `TIMESTAMP_RESOLUTION_MS` 2,000 (`src/module-files.ts:11`). `MODULE_ERRORED` 5 (`src/index.ts:1040`) is a V8 status, not a limit.
- Plugin manager config defaults (`packages/boot/plugin-manager/src/index.ts:330-340` at the pin): `outputBytes` 16,384; `lockWaitMs` 120,000; `inspectTimeoutMs` 20,000 (min 1,000); `githubConnectionTimeoutMs` and `gitTransportTimeoutMs` 5,000 (min 1,000); `idleTimeoutMs` 600,000 (min 1,000); `versionListLimit` 20; `versionLookupConcurrency` 4. (`detailMaxBytes` 1,048,576, `detailImageMaxBytes` 5,242,880 and `detailFetchTimeoutMs` 15,000 went with P9.)
- Store client (`packages/boot/plugin-market/src/index.ts:115-123`): `fetchTimeoutMs` 15,000, `maxBytes` 128 MiB, `cacheTtlMs` 600,000, `detailMaxBytes` 1 MiB, `detailImageMaxBytes` 5 MiB (read by no route after P15), `detailRepositoryMaxBytes` 50 MiB, `detailCacheMaxBytes` 500 MiB, `detailGitTimeoutMs` 60,000; `sizePollMs` 200 (`:150`); `MAX_CAUSES` 4 (`:78`) and `MAX_LIMIT` 100 (`:94`); `OPERATION_COMMANDS` 5 and the 1,024 and 64 KiB output caps in `src/repository-cache.ts` (`:21`, `:300`, `:340`); the 500 build chunk in `src/search.ts:55`; `MAX_REDIRECTS` 3 in `packages/util/plugin-detail/src/files.ts:168`.
- Credentials: `DOCUMENT_LOCK_WAIT_MS` 30,000 (`packages/credentials/credentials-local/src/index.ts:112`) and `debounceMs` 100 (`:536`).
- `MAX_TIMER_DELAY_MS` 2,147,483,647 (`packages/util/timeout/src/index.ts:25`); `SUBPROCESS_CONTROL_FD` 7 (`packages/subprocess/subprocess/src/control.ts:7`).
- Cordis (`vendor/`): the logger exporter's `maxLength` 10,240 (`vendor/cordis/src/logger.ts:122`); `RENAME_RETRIES` 10 and `RENAME_BACKOFF` 20 ms in `vendor/include/src/index.ts:171-172` and `vendor/loader/src/resolve.ts:23-24`.
- Settings, plugin-inventory, the sdk transport: none (the transport has only the JSON-RPC codes -32601 and -32603).
- Test runner: `LOCAL_PARALLELISM_CAP` 12 and `LOCAL_TEST_PARALLELISM_CAP` 48 (`scripts/parallelism.ts`); `vitest.expected.config.ts` `testTimeout` 120,000, `hookTimeout` 30,000, `maxWorkers` at most 5.
