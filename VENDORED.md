# Lifted from DeepSeek Harness

<!-- Shape: deepseek-ai/deepseek-harness@841f76d3 vendor/README.md (manifest, modification log, sync procedure). -->

agency's boot, profiles, plugin manager, hot reload, inventory and launcher are lifted from [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (dsh) at `841f76d3c51966375ebed9b25512ebce4ac02079` (28 Nov 2026, release `dsh-0.2.3-alpha.3`). Each lifted file keeps dsh's relative path and file name, so a dsh diff applies to it as it stands.

The branch `upstream/dsh` holds the lifted files byte for byte at the pin and nothing else; nobody edits a file on it. The work branch gets them by merge. A lifted file on the work branch may differ from dsh in two ways only: the name table (B1), applied literal for literal, and a recorded edit, one Patch entry below naming the file, the lines, and the maintainer's ruling that dsh's way is contrary to. No entry, no edit.

Cordis is not lifted: agency takes it from npm, as published, at the versions dsh vendors at the pin. DeepSeek's MIT text for the lifted files is in [`licenses/deepseek-harness.txt`](licenses/deepseek-harness.txt), Shigma's for Cordis in [`licenses/cordis.txt`](licenses/cordis.txt).

## Manifest

The agency name is the name table's result (B1).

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
| `packages/host/plugin-inventory/` | `@deepseek-ai/dsh-host-plugin-inventory` | `@agency-agency/host-plugin-inventory` | `841f76d3` |
| `packages/subprocess/subprocess/` | `@deepseek-ai/dsh-subprocess` | `@agency-agency/subprocess` | `841f76d3` |
| `packages/typert/protocol/` | `@deepseek-ai/dsh-typert-protocol` | `@agency-agency/typert-protocol` | `841f76d3` |
| `packages/util/atomic-write/` | `@deepseek-ai/dsh-atomic-write` | `@agency-agency/atomic-write` | `841f76d3` |
| `packages/util/brand/` | `@deepseek-ai/dsh-brand` | `@agency-agency/brand` | `841f76d3` |
| `packages/util/error/` | `@deepseek-ai/dsh-error` | `@agency-agency/error` | `841f76d3` |
| `packages/util/home-paths/` | `@deepseek-ai/dsh-home-paths` | `@agency-agency/home-paths` | `841f76d3` |
| `packages/util/http-proxy/` (the launcher imports it; whether it stays is decided later) | `@deepseek-ai/dsh-http-proxy` | `@agency-agency/http-proxy` | `841f76d3` |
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

### Single files

| Path | dsh package name | agency name | Pin |
|---|---|---|---|
| `packages/sdk/protocol/src/transport.ts`, `tests/transport.spec.ts` | `@deepseek-ai/dsh-sdk-protocol` | not decided (file only) | `841f76d3` |
| `packages/experimental/plugin-market-bundle/cordis.patch.yml`, `package.json` (the two plugin-market rows of the default profile; the rest of the directory is the bundle's own packaging and is not taken) | `@deepseek-ai/dsh-experimental-plugin-market-bundle` | `@agency-agency/experimental-plugin-market-bundle` | `841f76d3` |

### Repository root

| Path | dsh role | Pin |
|---|---|---|
| `LICENSE` | dsh's root licence (MIT, DeepSeek); on the work branch it is agency's, see B2 | `841f76d3` |
| `vitest.shared.ts` | worker arguments and the decorator transform shared by the Vitest configs | `841f76d3` |
| `vitest.expected.config.ts` | the `test:expected` suite (`*.expected.e2e.ts`) | `841f76d3` |
| `scripts/test-proxy-environment.ts`, `.spec.ts` | the Vitest setup file that clears ambient proxy settings | `841f76d3` |
| `scripts/parallelism.ts`, `.spec.ts` | the default worker budget the Vitest config uses | `841f76d3` |
| `scripts/workspace-package-globs.ts`, `.spec.ts` | the workspace globs the tsdown config uses | `841f76d3` |

### Cordis, from npm

Pinned exactly in the catalog of `pnpm-workspace.yaml`; the overrides there send every reference to these pins, including the lifted manifests' `workspace:~`. The versions are the ones in dsh's `vendor/<name>/package.json` at the pin. npm's `latest` tag is still the old 4.1.0 line: never install these by tag.

| npm name | Version | dsh directory |
|---|---|---|
| `@deepseek-ai/cordis` | 4.2.0-alpha.2 | `vendor/cordis/` |
| `@deepseek-ai/cordis-plugin-loader` | 1.2.0-alpha.2 | `vendor/loader/` |
| `@deepseek-ai/cordis-plugin-include` | 1.2.0-alpha.2 | `vendor/include/` |
| `@deepseek-ai/cordis-plugin-group` | 1.2.0-alpha.2 | `vendor/group/` |
| `@deepseek-ai/cordis-plugin-logger-console` | 1.2.0-alpha.2 | `vendor/logger-console/` |
| `@deepseek-ai/cordis-plugin-timer` | 1.3.0-alpha.2 | `vendor/timer/` |
| `@deepseek-ai/schemastery` | 3.20.0-alpha.2 | `vendor/schemastery/` |
| `@deepseek-ai/cosmokit` | 1.10.0-alpha.2 | `vendor/cosmokit/` |

### Left out

Not on `upstream/dsh`, because each one is agent runtime, the web surface, or dsh product data:

- `packages/boot/plugin-manager/src/plugin-reference.ts` and `src/grammar.ts`, with `tests/plugin-reference.spec.ts` and `tests/grammar.spec.ts`: plugin mentions fed to the model on `agent/pre-step`; `plugin-reference.ts` imports dsh-agent types and `createUserMessage` from `@deepseek-ai/dsh-llm` at runtime. agency carries no agent runtime.
- `packages/boot/plugin-manager/src/tools.ts` with `tests/tools.spec.ts` and `locale/tools/*.json` (the tool's own plugin title): the model-facing plugin tool (dsh-tools, sandbox, user approval). Agent runtime.
- `packages/boot/plugin-manager/src/bundle-detail.ts` with `tests/bundle-detail.spec.ts`, `src/catalog.ts`, and `src/official-install-target.ts` with `tests/official-install-target.spec.ts`: the web detail page and dsh's official catalog. Web surface and dsh product data.
- `packages/boot/plugin-market/src/tools.ts` and `tests/tools.spec.ts`: the `plugin_market` agent tool (imports dsh-tools, system-prompt, the tool testkit). Agent runtime.
- `packages/experimental/plugin-market-bundle/` except `cordis.patch.yml` and `package.json`: `docs/`, `icon.svg`, `locale/`, the READMEs, `src/`, `tsconfig.json`, `tsdown.config.ts`. It is the bundle's packaging for dsh's Discover page; its `package.json` names the web page `@deepseek-ai/dsh-client-ui-plugin-market`.
- From `apps/cli/`: `composition.md` (a generated graph of dsh's base composition), `config/examples/` (agent configuration examples), `tests/profiles/` (the suites of dsh's shipped profiles), the agent, web, desktop and real-API end-to-end suites, `built-bin.e2e.ts` (it drives the LLM mock server and ACP) with `expected/launcher-help.txt`, `profile-mcp.spec.ts` and `memory-mcp-configs.spec.ts` (dsh's MCP composition), `windows-shell.spec.ts` (imports the agent preset registry), `lazy-search-startup.compat.spec.ts` and `source-launch.compat.spec.ts` (dsh's web and headless profiles), and the fixtures only those suites use.

Packages considered for the second set and not lifted, each with the import or manifest entry that disqualifies it (the import closure of a lifted package is inside the lift set or npm, and holds no agent, llm, web, gateway or sandbox import):

- `@deepseek-ai/dsh-settings` (`packages/settings/settings`): `tests/configuration-fixture.ts:12` imports `@deepseek-ai/dsh-agent-default-model`, and `package.json` names `@deepseek-ai/dsh-session`. Lifted files that import it: `packages/boot/plugin-market/src/index.ts:26` (type only) and `tests/configuration.spec.ts:9`.
- `@deepseek-ai/dsh-client-connection` (`packages/client/connection`): imports `dsh-host-webserver`, `dsh-session`, `dsh-llm`, `dsh-attachment`, `dsh-scope`, `dsh-client-config`. Imported (type only, `import type {}`) at `packages/boot/plugin-manager/src/index.ts:17` and `packages/boot/plugin-market/src/index.ts:28`.
- `@deepseek-ai/dsh-sdk-protocol` (`packages/sdk/protocol`): `src/types.ts` imports `dsh-llm`, `dsh-session`, `dsh-commands`, `dsh-subagent`, `dsh-user-questions`. Only `src/transport.ts` and its spec are taken (above).
- `@deepseek-ai/dsh-typert-registry`, `-typert-loader`, `-typert-generator`: no lifted file imports them. The registry's closure is clean (typert-protocol only); the loader needs app-boot and the registry; the generator needs `dsh-tools` and the Cordis host runner.

Lifted files that still import a package that is not lifted, besides the ones named below: `packages/typert/protocol/tests/built-runtime.e2e.ts:17` (inside a script string: `@deepseek-ai/dsh-api-remote-access`, the gateway's remote access; its second test exercises that package) and the agent, session and llm imports in tests that the first set already carries (`packages/boot/plugin-manager/tests/manager.spec.ts:29-31`, `packages/boot/app-boot/tests/app-boot.spec.ts:8`, `packages/host/plugin-inventory/`). Lifted files that still import a left-out file: `packages/boot/plugin-manager/src/index.ts` (`:18` bundle-detail, `:33` official-install-target, `:39` plugin-reference) and `tests/manager.spec.ts` (`:32` grammar). Their edits are Patch entries when they land.

## Workspace files

These are agency's own, written for the build around the lift. Each names its donor in its first lines; none is a lifted file.

| File | Donor | What differs from the donor |
|---|---|---|
| `package.json` | dsh `package.json` | Name `@agency-agency/root` (dsh's `@deepseek-ai/dsh-root` through the name table). Only the build and test scripts and root devDependencies the lifted set uses, at dsh's ranges. `packageManager` `pnpm@11.17.0` and `engines.node` `^24.22.2 \|\| >=26.13.1` instead of dsh's `pnpm@11.28.5` and `^24.22.3 \|\| >=26.13.1`: they are the pnpm and Node this build is verified with. The seven Cordis packages the lifted files import are root devDependencies at `catalog:`: dsh resolves them through `tsconfig.base.json` paths into `vendor/`, which is not carried, and the lifted manifests do not all declare them (`plugin-manager` imports `cordis-plugin-include`, `bundle/base`'s tests import `-include` and `-loader`), so from npm they resolve only through the root `node_modules`. |
| `pnpm-workspace.yaml` | dsh `pnpm-workspace.yaml` | The Cordis catalog and overrides (above) in place of dsh's `vendor/` workspace packages; dsh's `undici` overrides, `peerDependencyRules` and the two `allowBuilds` rows the lifted set meets. The `'-'` overrides drop the dsh packages the lifted manifests name but agency does not have. |
| `tsconfig.base.json` | dsh `tsconfig.base.json` | Same compilerOptions; `paths` keeps only dsh's own lines for the lifted packages. |
| `tsconfig.json`, `tsconfig.host.json` | dsh `tsconfig.json`, `tsconfig.host.json` | No Client aggregate; the Host aggregate's include globs and references cover the lifted packages only. |
| `tsdown.config.ts` | dsh `tsdown.config.ts` | Host face only; no Typert decorator plugin; no desktop host. |
| `vitest.config.ts` | dsh `vitest.config.ts` | Same plugins, budget, setup and project split for the lifted tiers; no coverage gate, platform exclusion lists or aliases for packages not lifted. |
| `scripts/with-node`, `check`, `check-runtime` | `agency-agency/agency@0c1631b` (`nov-spike`) | Adapted to this workspace (see each file). |
| `scripts/apply-b3` | none | Re-applies B3 (project references) after a roll-in; dsh has no script that drops references. |
| `scripts/check-private` | none | The smallest grep for the public-repository rule; no donor has a scan. |
| `LICENSE`, `NOTICE`, `licenses/` | `nov-spike` `LICENSE` and `NOTICE`; dsh `LICENSE`; dsh `vendor/cordis/LICENSE` | See B2. |

## Local modifications

Keep this log exhaustive: every divergence of a lifted file from dsh at the pin must be listed. Entries are grouped by kind, and each kind numbers its own entries:

- **Build (B)**: changes re-applied mechanically after every roll-in.
- **Upstream (U)**: a dsh change merged after the pin and applied here ahead of the next roll-in; each names the dsh commit.
- **Patch (P)**: a change agency owns, made only where dsh's way is contrary to what agency is for, citing the maintainer's ruling.

IDs are stable: remove an entry when its divergence no longer exists, never renumber or reuse an ID, and give a new entry the next number of its kind. Each entry names its files and line ranges at the pin, and states when it retires.

### Build

- **B1 · The name table**: applied literal for literal, in one commit, to every lifted file; no constant or indirection is introduced for names.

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
  | `dshHomePath`, `dshPath` and like identifiers | `agencyHomePath`, `agencyPath` |
  | `dsh-profile-`, `.dsh-module-fallback`, `dsh plugin …` in messages | the same with `agency` |
  | `HarnessError` | stays as dsh wrote it |

  `@deepseek-ai/cordis` and `@deepseek-ai/cordis-plugin-*` are npm packages and keep their names. Files, first set: 165 of the 279 lifted paths, and `tsconfig.base.json` (its `paths` lines name the lifted packages). Sites at the pin, first set, counted as substitutions: 331 lifted-package specifiers (some written as the path pair `'@deepseek-ai', 'dsh-<x>'`), 65 `@deepseek-ai/dsh` (the CLI package, 63 plus 2 as a path pair), 222 documentation keys derived from a package name (`deepseek-ai-dsh-<x>` → `agency-agency-<x>`, in `README.i18n.yaml`), 198 `DSH_` environment names, 43 home paths `.dsh`, 151 manifest-key reads and writes (`.dsh`, `?.dsh`, `engines.dsh`, `package.json.dsh`), 661 bare `dsh` words (the key in object literals and JSON, the bin name and app-name literals, `dsh plugin …` and `dsh:` message text, prose naming the command), 40 `dsh-profile-` / `dsh-profile/`, 18 `.dsh-module-fallback`, 13 message lines after `\n`, 91 `dsh`-prefixed identifiers. The constant lines in `packages/util/home-paths/src/index.ts` keep their identifiers and change their values (`DSH_HOME_DIR_NAME = '.agency/core'`, `DSH_HOME_ENV = 'AGENCY_HOME'`).

  Second set (the 185 files that arrived with `dsh 841f76d3: store, credentials and leaf packages`, 22,913 lines): the same table, applied to those files and to the 17 first-set files that name a package of the second set (imports and manifest dependencies of subprocess, plugin-detail, timeout, typert-protocol, native-command, plugin-market and the like), 126 files in all. Sites: 273 lifted-package specifiers (238 in the new files, 35 in the 17 older ones), 176 documentation keys `deepseek-ai-dsh-<x>`, 119 `DSH_` environment names, 8 home paths `.dsh`, 7 manifest-key reads, 43 bare `dsh` words, 7 `dsh`-prefixed identifiers; no `@deepseek-ai/dsh` (CLI package), `dsh-profile`, `.dsh-module-fallback` or message-after-`\n` site in these files. The package list the table is applied to grew by `plugin-market`, `plugin-detail`, `util-values`, `credentials`, `credentials-local`, `authorization`, `experimental-plugin-market-bundle`, `timeout`, `subprocess`, `typert-protocol`, `native-command` and `config-editor`.

  The flag and the peer prefix (DECISIONS "Names" items 2 and 3), across all lifted files, one commit: the flag `--dsh-version` is `--agency-version` (25 sites: `apps/cli/src/plugin.ts`, `packages/boot/app-boot/src/profile-compatibility.ts`, the tests that pass it, and the `plugin-manager` README lines in both languages); the peer prefix `'@deepseek-ai/dsh-'` in `packages/boot/app-boot/src/plugin-compatibility.ts:69` is `'@agency-agency/'`, with its comment (`:78`) and the two `app-boot` README lines that name it (`@deepseek-ai/dsh-*` becomes `@agency-agency/*`, 3 sites), and its fixtures, 12 in `packages/boot/app-boot/tests/plugin-compatibility.spec.ts` and `tests/compatibility-preflight.spec.ts` (`@deepseek-ai/dsh-session`, `-tools`, `-test` become `@agency-agency/session`, `/tools`, `/test`), plus the look-alike `@deepseek-ai/dshx`, which becomes `@agency-agencyx` (the same one-character change from the new prefix). 11 files. Not touched: `@deepseek-ai/dsh-core` as a fixture package name in `packages/boot/app-boot/tests/profile-resolution.spec.ts` (a resolution fixture, not a peer-prefix one), and the `@deepseek-ai/dsh-` prefix named in prose in `packages/util/home-paths/` (`src/index.ts:206`, both READMEs).

  Proof: the name substitutions reversed on a scratch copy of every lifted path of the work branch, then `diff -r` against `git archive upstream/dsh`, print only the root `LICENSE` (B2). The forward substitution run on a scratch copy of `git archive upstream/dsh` and diffed against the work branch prints the same single difference.

  Left as dsh wrote it, because the table has no row for it: `HarnessError`; identifiers that contain `Dsh` (`getDshRuntimeVersion`, `resolveDshHome`, `defaultDshHome`, `parseDshArgs`, the `Dsh…` types) and the constants `DSH_ENV_PREFIX`, `DSH_HOME_DIR_NAME`, `DSH_HOME_ENV`, `DEFAULT_DSH_HOME_DISPLAY`, `DSH_LAUNCH_ENVIRONMENT_KEY`; the word `DSH` in prose; `@deepseek-ai/dsh-<x>` for a package that is not lifted; fixture names and temporary-directory prefixes in tests (`dsh-x`, `dsh-hmr-config-`, `dsh-plugin-market-detail-`, `dsh-weather`, `http://dsh.local`); the git ref namespace `refs/dsh/` in `packages/boot/plugin-market/src/repository-cache.ts:325,328` and its test (`tests/repository-cache.spec.ts:391`); the short package names `dsh-app-boot`, `dsh-cmdline`, `dsh-hmr`, `dsh-plugin-market-index`, `dsh-plugin-detail`, `dsh-authorization`, `dsh-credentials-local` in README prose. Retire: never; each cut removes its own kept names.
- **B2 · Root `LICENSE`**: on the work branch the root `LICENSE` is agency's MIT licence. dsh's root `LICENSE` at the pin is kept unchanged, below a one-line source note, as `licenses/deepseek-harness.txt`. Retire: never.
- **B3 · Project references** (`scripts/apply-b3`): in every lifted `tsconfig.json` under `apps/` and `packages/`, a `references` entry is removed when its path goes through `vendor/` (the Cordis set comes from npm here: dsh builds it from its own `vendor/` directory, which is not lifted) or names a project that is not in this repository (a dsh package that is not lifted, or one that was cut). Nothing else in those files changes; the layout of the entries that stay is kept. dsh's own record of this kind of build edit is its `vendor/README.md` B2, "All `tsconfig.json` files: regenerated to extend the repo-root `tsconfig.base.json`, emit TypeScript intermediates to `lib/types`, and declare project references. Retire: DSH-owned; keep on every sync." dsh regenerates those files with `scripts/rescope-vendor.ts` for the vendored set only; it has no script that drops references, so `scripts/apply-b3` has no donor. It is idempotent: a second run prints `0 files changed`; `--check` lists what a roll-in left to drop and exits 1. Run it after step 4 of the roll-in below. Without it `tsc -b` stops with TS5083 and TS6053 and vitest's transform fails with TSCONFIG_ERROR on every spec of a package that references a missing project. Files, with the references dropped of those the file had at the pin plus the second set:

  | File | Dropped |
  |---|---|
  | `apps/cli/tsconfig.json` | 16 of 24 |
  | `packages/boot/app-boot/tsconfig.json` | 4 of 10 |
  | `packages/boot/cmdline/tsconfig.json` | 3 of 3 |
  | `packages/boot/config-editor/tsconfig.json` | 3 of 6 |
  | `packages/boot/hmr/tsconfig.json` | 5 of 7 |
  | `packages/boot/plugin-manager/tsconfig.json` | 11 of 24 |
  | `packages/boot/plugin-market/tsconfig.json` | 6 of 18 |
  | `packages/bundle/base/tsconfig.json` | 2 of 3 |
  | `packages/credentials/authorization/tsconfig.json` | 2 of 4 |
  | `packages/credentials/credentials/tsconfig.json` | 2 of 4 |
  | `packages/credentials/credentials-local/tsconfig.json` | 3 of 7 |
  | `packages/host/plugin-inventory/tsconfig.json` | 3 of 7 |
  | `packages/subprocess/subprocess/tsconfig.json` | 2 of 5 |
  | `packages/typert/protocol/tsconfig.json` | 2 of 5 |
  | `packages/util/launch-environment/tsconfig.json` | 1 of 1 |

  Removing an entry removes an edge of the build graph and no code: a package whose source still imports a package that is not lifted now reports that import as a type error, which is the intended signal for the lanes that satisfy it (DECISIONS "Satisfying an import of a package that is not lifted"). Retire: when the last reference to a vendored or non-lifted project is gone from every lifted tsconfig.json.

### Upstream

None.

### Patches

Each edit to a lifted file gets its entry here, with the next `P` number, when it lands.

- **P1 · `scripts/test-proxy-environment.spec.ts:36-37`**: the test "finds the configurations that declare a setup at all" lists the five Vitest configurations dsh has at the pin (`vitest.bench.config.ts`, `vitest.config.ts`, `vitest.e2e.config.ts`, `vitest.expected.config.ts`, `vitest.snapshot.config.ts`). agency has `vitest.config.ts` and `vitest.expected.config.ts`; the list now names those two. The other three serve suites that are not lifted: `benchmarks/` (its `globalSetup` file `benchmarks/support/scaling-report.ts` is not lifted), `snapshots/` and `scripts/session-snapshot-corpus.corpus.ts` (recorded model sessions), and the real-API suite, which spends model tokens. A configuration that points at files that do not exist would be invented only to make this list true. The assertions that follow ("runs the setup in every setupFiles it declares") are unchanged and run over the configurations that exist. Retire: when a lane adds one of the three configurations, its name returns to the list.

## Rolling in a new dsh

Done weekly, alongside the Cordis bump, with plain git and no tool of agency's own. OLD is the pin above, NEW the dsh commit to move to. The same steps add a package that was not lifted before (a "set"); that variant is step 2's second paragraph. The steps were last run, for the second set, at `841f76d3` (OLD = NEW), and corrected where the real run differed.

1. In a dsh clone, read what changed on the lifted paths: `git log --oneline OLD..NEW -- <paths>` and `git diff --stat OLD NEW -- <paths>`. Look for breaking subjects (`!`), new files and deleted files.
2. On `upstream/dsh` (a worktree of it, under `/tmp`), refresh every lifted path from NEW (`git -C <dsh> show NEW:<path> > <path>`), add the new files of whole packages and delete the files dsh deleted, leaving out what the list above leaves out. Commit it as `dsh <NEW>` (a subject after the colon names a set, for example `dsh 841f76d3: store, credentials and leaf packages`).

   To add a package: print its import closure (the `@deepseek-ai/dsh-*` names imported by its `src/`, `tests/` and named in its `package.json`) and lift it only if every name is already in the lift set or is npm and none is an agent, llm, web, gateway or sandbox package. A package that is nearly clean is not lifted; the lane that needs it makes a stand-in (DECISIONS "Satisfying an import"). Copy the files from the clone at the same relative paths, tracked files only; then check, on the branch, with `cmp` of every `git ls-files` path against the clone, and with `diff <(git ls-tree -r upstream/dsh | sort -k4) <(for each path: git -C <dsh> ls-tree NEW -- <path> | sort -k4)`, which must be empty (blob ids and modes).
3. On the work branch, `git merge upstream/dsh` (always a real merge commit: the work branch has commits of its own). Git uses the old pristine copy as the merge base, so only dsh hunks that touch a renamed or edited line conflict, and new files never do. In a conflict, take dsh's side and re-apply the name table or the Patch entry by hand.
4. Apply the name table as its own commit. It goes to the files that arrived and also to every older lifted file that names a package that has just arrived, because the table's list of lifted packages grew: `plugin-manager` imported `@deepseek-ai/dsh-subprocess` before that package was a member, and its import changes only now. Then look for sites the table missed: `grep -rn "'dsh'\|\.dsh\b\|@deepseek-ai/dsh-\|DSH_" <paths>`. Anything it prints that B1 or a Patch entry does not cover is a new site to rename. Grep for `dsh-agent` and `dsh-llm` too: a new import of either brings the agent runtime back and must be cut.
5. Prove it: the reverse substitution on a scratch copy of every lifted path of the work branch, diffed with `diff -r` against `git archive upstream/dsh`, must print only the root `LICENSE` (B2). Also run the forward substitution on a scratch copy of `git archive upstream/dsh`: it must equal the work branch, the `LICENSE` apart.
6. Read the dsh root files the workspace files derive from (`git -C <dsh> diff OLD NEW -- package.json pnpm-workspace.yaml tsconfig.base.json tsconfig.json tsconfig.host.json tsdown.config.ts vitest.config.ts`) and carry over what bears on the lifted set.
7. Set the catalog in `pnpm-workspace.yaml` to the versions in dsh's `vendor/<name>/package.json` at NEW. The globs (`packages/*/*`, `apps/*`) already cover a new package directory. npm ranges are the ones dsh's own manifests carry; nothing is re-pinned. Every `'-'` override whose package is now a workspace package is removed, and every dsh package a new manifest names that is not lifted gets one (list the names the manifests still reference and compare it with the overrides). Run `pnpm install --no-frozen-lockfile` once, commit the lockfile, and check `pnpm install --frozen-lockfile`.
8. Add the new packages' lines to `tsconfig.base.json` `paths` (dsh's own lines, through the name table, for every package and subpath whose file exists here) and the new packages' `tsconfig.json` to the `references` of `tsconfig.host.json`; run `scripts/with-node scripts/apply-b3` (B3) and check it with `--check`; then run `./check` and `./check-runtime`, then update the pin in this file and the log.

## Numbers the lift brings

dsh's numeric defaults stay as dsh wrote them until the maintainer's own pass over limits. Read in the lifted files at the pin (not yet a complete list):

- `PROCESS_SHUTDOWN_TIMEOUT_MS` 5,000 (`apps/cli/src/process-shutdown.ts:4`).
- `FAIL_LOUD_RELEASE_TIMEOUT_MS` 2,000 (`packages/boot/app-boot/src/index.ts:861`).
- Plugin manager config defaults (`packages/boot/plugin-manager/src/index.ts:330-340`): `outputBytes` 16,384; `lockWaitMs` 120,000; `inspectTimeoutMs` 20,000 (min 1,000); `githubConnectionTimeoutMs` and `gitTransportTimeoutMs` 5,000 (min 1,000); `idleTimeoutMs` 600,000 (min 1,000); `versionListLimit` 20; `versionLookupConcurrency` 4; `detailMaxBytes` 1,048,576.
- hmr `debounce` 100 ms (`packages/boot/hmr/src/index.ts:224`).
- The startup composition capture of 256 plugin rows and 256 missing-service observations (`packages/boot/app-boot/README.md:154`).
- `LOCAL_PARALLELISM_CAP` 12 and `LOCAL_TEST_PARALLELISM_CAP` 48 (`scripts/parallelism.ts`).
- `vitest.expected.config.ts`: `testTimeout` 120,000, `hookTimeout` 30,000, `maxWorkers` at most 5.
- Second set (read in the files, not yet a complete list): plugin-market config (`packages/boot/plugin-market/src/index.ts:115-123`) `fetchTimeoutMs` 15,000, `maxBytes` 128 MiB, `cacheTtlMs` 600,000, `detailMaxBytes` 1 MiB, `detailImageMaxBytes` 5 MiB, `detailRepositoryMaxBytes` 50 MiB, `detailCacheMaxBytes` 500 MiB, `detailGitTimeoutMs` 60,000; `sizePollMs` 200 (`:150`); `MAX_CAUSES` 4 (`:78`) and `MAX_LIMIT` 100 (`:94`); `OPERATION_COMMANDS` 5 and the 1,024 and 64 KiB output caps in `repository-cache.ts` (`:21`, `:300`, `:340`); the 500 build chunk in `search.ts:55`; `MAX_REDIRECTS` 3 in `packages/util/plugin-detail/src/files.ts:168`; `DOCUMENT_LOCK_WAIT_MS` 30,000 (`packages/credentials/credentials-local/src/index.ts:112`) and `debounceMs` 100 (`:536`); `MAX_TIMER_DELAY_MS` 2,147,483,647 (`packages/util/timeout/src/index.ts:25`); `SUBPROCESS_CONTROL_FD` 7 (`packages/subprocess/subprocess/src/control.ts:7`).
