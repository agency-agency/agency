# @agency-agency/plugin-commands

The plugin verbs of the agency command, registered on the command table of a running core by a plugin that injects `commands` and `pluginManager` (the verbs leave the table while the plugin manager is switched off).

Donor: DSH's `plugin_manager` tool (action and parameter names), the plugin manager's own methods, its plugin page's update flow, and the `settings` service's `update`, at `841f76d3`; Orca's two steps for a plugin not in its catalog. See the first lines of `src/index.ts`.

| Command | Calls |
|---|---|
| `list_plugins`, `list_bundles` | `listPlugins()`, `listBundles()` |
| `set_plugin <entry id> --enabled/--no-enabled` (the entry id `tree` prints, such as `include:store-verbs`) | `setPluginEnabled(id, enabled)` |
| `set_bundle <package name> --enabled/--no-enabled` (the name `list_bundles` prints) | `setBundleEnabled(name, enabled)` |
| `install_bundle <target> [--enabled/--no-enabled] [--registry] [--approvedBuilds] [--expected '{"name":..,"version":..}'] [--approve <token>]` | for an absolute folder whose `package.json` declares `agency.bundle`, `installBundle(spec, options)`, then `configEditor.edit` adds the folder to the hot reload row's `root`; any other absolute path is refused before the manager, with nothing written (`invalid-spec` for nothing there or not a folder, `not-bundle` for no `package.json`, no `agency.bundle`, or a DSH plugin); for anything else, first see below |
| `remove_bundle <target>` | `removeBundle(name)`; for a bundle installed from a folder, then `configEditor.edit` takes the folder out of `root` and the link under the profile's `node_modules` is removed |
| `update_bundle <target> [--version] [--registry] [--spec] [--branch] [--approvedBuilds] [--approve <token>]` | `listVersions(name)` then `updateBundle(name, version, options)`; for a bundle installed from a Git commit, see below |
| `settings.update <ns> --patch '{...}'` | `settings.update(ns, patch)` (DSH's `settings` service, read with `get`) |

The manager's refusals that carry a code and no words are given words: `already-installed` (with `update_bundle` and
`remove_bundle` named), `not-removable` (a name that is not installed, or a bundle agency ships, told apart by
`listBundles`) and `management-required` (a row or bundle agency needs to manage its plugins).

## Before an install

A target that is not a folder is read before the plugin manager is called, and nothing is written until it is installed:

- A repository, spelled `owner/repo`, `owner/repo@ref`, `owner/repo#ref`, `github:owner/repo[#ref]`, `https://host/owner/repo[#ref]`, `git+https://…` or `git+ssh://…`, is resolved to a commit (no ref: the newest version tag, else the default branch) through `@agency-agency/repo-facts`, and its `package.json` and patch files are read at that commit. It is installed pinned to the commit, with `expected` set to the name and version its `package.json` declares unless `--expected` was given. A `package.json` that names no package the registry accepts or declares no exact SemVer version is refused (`invalid-spec`), and so are other Git spellings.
- A registry package is read through the plugin manager's `inspect` and the profile's `pnpm view`; a tarball is known by its file name until pnpm installs it.
- A package that declares `dsh.bundle` and no `agency.bundle` is refused as a DSH plugin (`not-bundle`, with `dsh`: each DSH package it names and the name agency has it under by the name table, or none); the answer says what was read to find them and where docs/store.md says what an agency plugin must contain.
- A repository and commit that agency's index lists (`AGENCY_INDEX_URL` of `@agency-agency/repo-facts`, or the `AGENCY_INDEX_URL` environment variable the core started with) installs at once. Anything else is third-party: the first call answers `approval-required` with the facts (every text read from the package written out, so none of it acts on a terminal), DSH's sentence "Plugins run on this machine with your permissions. Make sure you trust where this one comes from." and the exact second command, which carries `--approve <token>`; a token that is not the one for what is read now answers `stale-approval` with the new facts, and says a token not of the form agency gives is none. When the index cannot be read, every repository is third-party and the answer says so.

## A plugin that builds at install

A plugin whose code is built declares a `prepare` script that makes the files its `main` and `exports` name; pnpm runs it in a copy of the commit, after installing its dev dependencies with the package manager its lockfile names, and keeps what `files` names. pnpm 11 runs no such script unless the profile's `pnpm-workspace.yaml` allows its `allowBuilds` key, which it names when it stops (`build-blocked`, the key in `pendingBuilds`), as DSH's plugin manager reports. What allowed the install allows the plugin's own build at that commit and nothing wider:

- When pnpm stops for the plugin's own key (the package the `package.json` at the commit declares, from the repository and at the commit the install pins, cloned or as its host's tarball: `ownBuildKey` of `@agency-agency/repo-facts`), the install or update runs once more with that key alone in `approvedBuilds`, which DSH's plugin manager saves pinned to the commit, as its page's "Allow these scripts and retry" does. A listed plugin installs in one step; a third-party one in its two, the approving command allowing the build. A key of any other package (a dependency's build) stays in `pendingBuilds` for the person, as in DSH.
- A Git package whose entry file is not in the repository at the commit and which has no `prepare` script is refused before the plugin manager is called (`invalid-spec`): it would install and not start.
- A build that fails (pnpm's `ERR_PNPM_PREPARE_PACKAGE` for the plugin) installs nothing; the answer starts with a sentence that names the plugin, says its build failed and where the log is, before pnpm's words. A build that ends without an entry file (its `files` leaves it out, or the profile set its key to `false`) is removed again, and the answer says so.
- A folder is installed as it is, as in DSH: agency does not build a folder. One whose entry file is missing installs and does not start, and the answer adds that agency does not build a folder and names its `prepare` script.

The account's sync (`@agency-agency/account`) allows a plugin's own build the same way when it installs a Git entry of the account on a server that follows it.

`update_bundle <name>` of a bundle installed from a Git commit, with no `--version`: a listed one moves to the newest version agency's index lists from the same repository, at once; any other to the newest version tag whose `package.json` declares a higher version, through the same two steps; else, installed from a branch, to the head of that branch, through the same two steps, unless that declares a lower version (then it stays and the answer gives the `--spec` command); else it answers that the plugin is up to date (`upToDate: true` and a sentence in `message`) and exits 0, as npm and apt do: nothing newer is not a failure, while a plugin that is already installed stays a refusal that exits 1. The same answer comes from a registry package with no newer version. With `--spec`, the target is read the same way and may be any other commit, at the same or a lower version too; the commit installed answers up to date, a spec in another repository than the one the bundle came from is refused (`invalid-spec`), and a third-party target is approved first.

The branch a bundle was installed from is kept in the profile's `git-branches.json` (`src/branches.ts`), since the saved spec names the commit alone: the branch named, or the default branch when the repository has no version tag. `--branch <name>` sets it, and the printed second command of a third-party install or update carries it. A tag, a commit or a move to a newer version ends it. With no branch recorded (installed before this, or by an account's sync), the answer for a copy agency's index does not list says so and prints the command that moves the bundle to the default branch and records it, with `upToDate: false` when the installed commit is not the newest version tag's.
