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
| `packages/boot/hmr/` | `@deepseek-ai/dsh-hmr` | `@agency-agency/hmr` | `841f76d3` |
| `packages/boot/plugin-manager/` (minus the files left out below) | `@deepseek-ai/dsh-plugin-manager` | `@agency-agency/plugin-manager` | `841f76d3` |
| `packages/bundle/base/` | `@deepseek-ai/dsh-base` | `@agency-agency/base` | `841f76d3` |
| `packages/host/plugin-inventory/` | `@deepseek-ai/dsh-host-plugin-inventory` | `@agency-agency/host-plugin-inventory` | `841f76d3` |
| `packages/util/atomic-write/` | `@deepseek-ai/dsh-atomic-write` | `@agency-agency/atomic-write` | `841f76d3` |
| `packages/util/brand/` | `@deepseek-ai/dsh-brand` | `@agency-agency/brand` | `841f76d3` |
| `packages/util/error/` | `@deepseek-ai/dsh-error` | `@agency-agency/error` | `841f76d3` |
| `packages/util/home-paths/` | `@deepseek-ai/dsh-home-paths` | `@agency-agency/home-paths` | `841f76d3` |
| `packages/util/http-proxy/` (the launcher imports it; whether it stays is decided later) | `@deepseek-ai/dsh-http-proxy` | `@agency-agency/http-proxy` | `841f76d3` |
| `packages/util/launch-environment/` | `@deepseek-ai/dsh-launch-environment` | `@agency-agency/launch-environment` | `841f76d3` |
| `packages/util/official-bundles/` | `@deepseek-ai/dsh-official-bundles` | `@agency-agency/official-bundles` | `841f76d3` |
| `packages/util/package-manifest/` | `@deepseek-ai/dsh-package-manifest` | `@agency-agency/package-manifest` | `841f76d3` |
| `packages/util/plugin-market-index/` | `@deepseek-ai/dsh-plugin-market-index` | `@agency-agency/plugin-market-index` | `841f76d3` |

A whole package is everything dsh tracks under its directory: `src/`, `tests/`, `README.md` with its `README.zh.md` and `README.i18n.yaml`, `locale/`, `package.json`, `tsconfig.json` and any `tsdown.config.ts` or `LICENSE` of its own.

From `apps/cli/` agency takes `src/` whole, `package.json`, `tsconfig.json`, `tsdown.config.ts`, the READMEs and `reference/` (the launcher's behaviour reference), and these tests: `args.spec.ts`, `plugin.spec.ts`, `process-shutdown.spec.ts`, `profile-hmr.spec.ts`, `profile-initialization.spec.ts` with `fixtures/initialize-profile-from-default.ts`, `resolved-profile-boot.spec.ts`, `startup-diagnostics.spec.ts`, `telemetry-switch.spec.ts`, `plugin-compatibility.expected.e2e.ts`, and `dump-config-schema.expected.e2e.ts` with `expected/dump-config-schema.json`. Each imports only lifted packages, Cordis, Node and npm libraries.

### Single files

| Path | dsh package name | agency name | Pin |
|---|---|---|---|
| `packages/sdk/protocol/src/transport.ts`, `tests/transport.spec.ts` | `@deepseek-ai/dsh-sdk-protocol` | not decided (file only) | `841f76d3` |
| `packages/util/native-command/src/host-environment.ts`, `tests/host-environment.spec.ts` | `@deepseek-ai/dsh-native-command` | not decided (file only) | `841f76d3` |
| `packages/subprocess/subprocess/src/index.ts` (holds `scrubbedParentEnv`, `:73-87`), `src/types.ts` (holds `DSH_ENV_PREFIX`, `:13`) | `@deepseek-ai/dsh-subprocess` | not decided (file only) | `841f76d3` |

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
- From `apps/cli/`: `composition.md` (a generated graph of dsh's base composition), `config/examples/` (agent configuration examples), `tests/profiles/` (the suites of dsh's shipped profiles), the agent, web, desktop and real-API end-to-end suites, `built-bin.e2e.ts` (it drives the LLM mock server and ACP) with `expected/launcher-help.txt`, `profile-mcp.spec.ts` and `memory-mcp-configs.spec.ts` (dsh's MCP composition), `windows-shell.spec.ts` (imports the agent preset registry), `lazy-search-startup.compat.spec.ts` and `source-launch.compat.spec.ts` (dsh's web and headless profiles), and the fixtures only those suites use.

Lifted files that still import a left-out file: `packages/boot/plugin-manager/src/index.ts` (`:18` bundle-detail, `:33` official-install-target, `:39` plugin-reference) and `tests/manager.spec.ts` (`:32` grammar). Their edits are Patch entries when they land.

## Workspace files

These are agency's own, written for the build around the lift. Each names its donor in its first lines; none is a lifted file.

| File | Donor | What differs from the donor |
|---|---|---|
| `package.json` | dsh `package.json` | Name `@agency-agency/root` (dsh's `@deepseek-ai/dsh-root` through the name table). Only the build and test scripts and root devDependencies the lifted set uses, at dsh's ranges. `packageManager` `pnpm@11.17.0` and `engines.node` `^24.22.2 \|\| >=26.13.1` instead of dsh's `pnpm@11.28.5` and `^24.22.3 \|\| >=26.13.1`: they are the pnpm and Node this build is verified with. |
| `pnpm-workspace.yaml` | dsh `pnpm-workspace.yaml` | The Cordis catalog and overrides (above) in place of dsh's `vendor/` workspace packages; dsh's `undici` overrides, `peerDependencyRules` and the two `allowBuilds` rows the lifted set meets. The `'-'` overrides drop the dsh packages the lifted manifests name but agency does not have. |
| `tsconfig.base.json` | dsh `tsconfig.base.json` | Same compilerOptions; `paths` keeps only dsh's own lines for the lifted packages. |
| `tsconfig.json`, `tsconfig.host.json` | dsh `tsconfig.json`, `tsconfig.host.json` | No Client aggregate; the Host aggregate's include globs and references cover the lifted packages only. |
| `tsdown.config.ts` | dsh `tsdown.config.ts` | Host face only; no Typert decorator plugin; no desktop host. |
| `vitest.config.ts` | dsh `vitest.config.ts` | Same plugins, budget, setup and project split for the lifted tiers; no coverage gate, platform exclusion lists or aliases for packages not lifted. |
| `scripts/with-node`, `check`, `check-runtime` | `agency-agency/agency@0c1631b` (`nov-spike`) | Adapted to this workspace (see each file). |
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

  `@deepseek-ai/cordis` and `@deepseek-ai/cordis-plugin-*` are npm packages and keep their names. Files: 165 of the 279 lifted paths, and `tsconfig.base.json` (its `paths` lines name the lifted packages). Sites at the pin, counted as substitutions: 331 lifted-package specifiers (some written as the path pair `'@deepseek-ai', 'dsh-<x>'`), 65 `@deepseek-ai/dsh` (the CLI package, 63 plus 2 as a path pair), 222 documentation keys derived from a package name (`deepseek-ai-dsh-<x>` → `agency-agency-<x>`, in `README.i18n.yaml`), 198 `DSH_` environment names, 43 home paths `.dsh`, 151 manifest-key reads and writes (`.dsh`, `?.dsh`, `engines.dsh`, `package.json.dsh`), 661 bare `dsh` words (the key in object literals and JSON, the bin name and app-name literals, `dsh plugin …` and `dsh:` message text, prose naming the command), 40 `dsh-profile-` / `dsh-profile/`, 18 `.dsh-module-fallback`, 13 message lines after `\n`, 91 `dsh`-prefixed identifiers. The constant lines in `packages/util/home-paths/src/index.ts` keep their identifiers and change their values (`DSH_HOME_DIR_NAME = '.agency/core'`, `DSH_HOME_ENV = 'AGENCY_HOME'`).

  Left as dsh wrote it, because the table has no row for it: `HarnessError`; identifiers that contain `Dsh` (`getDshRuntimeVersion`, `resolveDshHome`, `defaultDshHome`, `parseDshArgs`, the `Dsh…` types) and the constants `DSH_ENV_PREFIX`, `DSH_HOME_DIR_NAME`, `DSH_HOME_ENV`, `DEFAULT_DSH_HOME_DISPLAY`, `DSH_LAUNCH_ENVIRONMENT_KEY`; the `--dsh-version` flag; the word `DSH` in prose; `@deepseek-ai/dsh-<x>` for a package that is not lifted, and the peer prefix `'@deepseek-ai/dsh-'` in `packages/boot/app-boot/src/plugin-compatibility.ts`; fixture names and temporary-directory prefixes in tests (`dsh-x`, `dsh-hmr-config-`); the short package names `dsh-app-boot`, `dsh-cmdline`, `dsh-hmr` in README prose. Retire: never; each cut removes its own kept names.
- **B2 · Root `LICENSE`**: on the work branch the root `LICENSE` is agency's MIT licence. dsh's root `LICENSE` at the pin is kept unchanged, below a one-line source note, as `licenses/deepseek-harness.txt`. Retire: never.

### Upstream

None.

### Patches

None yet. Each edit to a lifted file gets its entry here, with the next `P` number, when it lands.

## Weekly roll-in

Done weekly, alongside the Cordis bump, with plain git and no tool of agency's own. OLD is the pin above, NEW the dsh commit to move to.

1. In a dsh clone, read what changed on the lifted paths: `git log --oneline OLD..NEW -- <paths>` and `git diff --stat OLD NEW -- <paths>`. Look for breaking subjects (`!`), new files and deleted files.
2. On `upstream/dsh`, refresh every lifted path from NEW (`git -C <dsh> show NEW:<path> > <path>`), add the new files of whole packages and delete the files dsh deleted, leaving out what the list above leaves out. Commit it as `dsh <NEW>`.
3. On the work branch, `git merge upstream/dsh`. Git uses the old pristine copy as the merge base, so only dsh hunks that touch a renamed or edited line conflict. In a conflict, take dsh's side and re-apply the name table or the Patch entry by hand.
4. Look for new name sites: `grep -rn "'dsh'\|\.dsh\b\|@deepseek-ai/dsh-\|DSH_" <paths>`. Anything it prints that B1 or a Patch entry does not cover is a new site to rename. Grep for `dsh-agent` and `dsh-llm` too: a new import of either brings the agent runtime back and must be cut.
5. Read the dsh root files the workspace files derive from (`git -C <dsh> diff OLD NEW -- package.json pnpm-workspace.yaml tsconfig.base.json tsconfig.json tsconfig.host.json tsdown.config.ts vitest.config.ts`) and carry over what bears on the lifted set.
6. Set the catalog in `pnpm-workspace.yaml` to the versions in dsh's `vendor/<name>/package.json` at NEW, and run `pnpm install`.
7. Run `./check` and `./check-runtime`, then update the pin in this file and the log.

## Numbers the lift brings

dsh's numeric defaults stay as dsh wrote them until the maintainer's own pass over limits. Read in the lifted files at the pin (not yet a complete list):

- `PROCESS_SHUTDOWN_TIMEOUT_MS` 5,000 (`apps/cli/src/process-shutdown.ts:4`).
- `FAIL_LOUD_RELEASE_TIMEOUT_MS` 2,000 (`packages/boot/app-boot/src/index.ts:861`).
- Plugin manager config defaults (`packages/boot/plugin-manager/src/index.ts:330-340`): `outputBytes` 16,384; `lockWaitMs` 120,000; `inspectTimeoutMs` 20,000 (min 1,000); `githubConnectionTimeoutMs` and `gitTransportTimeoutMs` 5,000 (min 1,000); `idleTimeoutMs` 600,000 (min 1,000); `versionListLimit` 20; `versionLookupConcurrency` 4; `detailMaxBytes` 1,048,576.
- hmr `debounce` 100 ms (`packages/boot/hmr/src/index.ts:224`).
- The startup composition capture of 256 plugin rows and 256 missing-service observations (`packages/boot/app-boot/README.md:154`).
- `LOCAL_PARALLELISM_CAP` 12 and `LOCAL_TEST_PARALLELISM_CAP` 48 (`scripts/parallelism.ts`).
- `vitest.expected.config.ts`: `testTimeout` 120,000, `hookTimeout` 30,000, `maxWorkers` at most 5.
