# The plugin store

Donor: DSH's plugin market index, format 1 (`apps/plugin-market-generator/README.md` and `packages/util/plugin-market-index` at `841f76d3`); Orca's plugin catalog (`stablyai/orca-community-plugins`) for how a repository is pointed at and how trust is decided; lazy.nvim for naming a plugin by `owner/repo`; the VS Code marketplace for the fields a plugin page carries.

This page is for two readers: someone who writes a plugin and wants it installable, and someone who builds a frontend for the store later. No frontend exists. Everything a frontend needs is in the index, a plain document served at `https://store.agency.agency/index.json`. How the index is made, published and changed, and how the service that serves it is run, is in [store-index.md](store-index.md).

## What a plugin is

A plugin is a Git repository. Its root holds a `package.json` that declares `agency.bundle`. Nobody has to list it anywhere for it to be installable.

A DSH plugin is not an agency plugin. A package that declares `dsh.bundle` and no `agency.bundle` is refused before anything is installed, and the answer says so.

## What a plugin repository must contain

- `package.json` at the root, with `name`, `version` and `description`, `main` naming the code, and `agency.bundle.patch` naming the patch file (`"agency": { "bundle": { "patch": "./cordis.patch.yml" } }`). `"private": true` keeps a repository out of the index. The package must be at the root: a package in a subdirectory is not installable by pointing at the repository, and the curated index refuses it (`root`).
- The patch file, which holds the Cordis rows the plugin adds. One row that inserts the plugin under its package name:

  ```yaml
  - insert:
      - id: my-plugin
        name: my-plugin
  ```

- The code, a module that exports `name`, `inject` and `apply(ctx)`. This one registers one command:

  ```js
  export const name = 'my-plugin'
  export const inject = ['commands']
  export function apply(ctx) {
    ctx.commands.register({ name: 'my.hello', summary: 'Says hello.', handler: () => ({ hello: 'world' }) })
  }
  ```

  with `"type": "module"` and `"peerDependencies": { "@deepseek-ai/cordis": "*" }` in `package.json`.
- The files `main` and `exports` name, committed or built. A plugin whose code is built (TypeScript, a bundler) declares a `prepare` script in `package.json` that makes them, and need not commit them. agency reads the repository at one commit without running anything and installs exactly that commit; pnpm runs that commit's `prepare` in a copy of it, after installing its dev dependencies with the package manager its lockfile names, and the plugin is what `files` keeps of the result. Committing the built files still works, with or without a `prepare` script. A package whose entry file is not at the commit and which has no `prepare` script is refused before anything is installed.
- A version tag `vX.Y.Z` (or `X.Y.Z`) on the commit, where `X.Y.Z` is the `version` in that commit's `package.json`. agency's index lists version tags only: a repository with no version tag cannot be listed (the publisher passes it over and names it: push a version tag), and the head of the default branch is never a listed version. Someone who points `install_bundle` at a repository with no tag installs its head as third-party, but that is not what the index lists.
- For the curated index only: no `engines.agency`, and no `@agency-agency/*` peer range other than `*`. agency has no version number a range could be compared with, so a range would refuse the plugin on every install.

`agency-agency/example-plugin` is the smallest plugin: those three files.

### What makes a plugin page richer

All of these are optional, and none changes whether the plugin installs. They are read from `package.json` and the repository at the commit the index lists, only by the publisher (`scripts/store-publish`, [store-index.md](store-index.md)), and only for a plugin that is listed.

```json
{
  "name": "my-plugin",
  "version": "1.0.0",
  "description": "What it does, in one sentence.",
  "keywords": ["theme", "dark"],
  "homepage": "https://example.org/my-plugin",
  "license": "MIT",
  "bugs": "https://github.com/owner/my-plugin/issues",
  "categories": ["Themes"],
  "icon": "assets/icon.png",
  "agency": {
    "bundle": { "patch": "./cordis.patch.yml" },
    "cover": { "path": "assets/cover.png", "alt": "The plugin's panel" },
    "screenshots": [
      { "path": "assets/dark.png", "alt": "In a dark theme", "caption": "Dark", "theme": "dark" },
      { "path": "assets/light.png", "alt": "In a light theme", "theme": "light" }
    ]
  }
}
```

- A `CHANGELOG.md` at the root is listed as the changelog; a `locale/en.json` (and `locale/<language>.json`) with `meta.title` and `meta.description` gives the title and description in each language; a `README.md` is the long description.
- The picture members, `agency.cover` and `agency.screenshots`, are read strictly, as Orca reads its manifest. Every picture needs a `path` and an `alt`; `caption` is text; `theme` is `light` or `dark`; there are at most six screenshots; a path is relative, stays inside the repository (no `..`, no leading `/`, no `\`, no address) and names a file the commit has. Anything else fails the index build and the message names the plugin, the member and the problem, because a picture without its alt text would reach a page as the plugin's own words. Nothing is dropped silently.
- `license`, `bugs` and `categories` are read leniently, as npm and VS Code read theirs: `license` is text (an object with a `type` is read as its type), `bugs` is an `http(s)` address (or an object with a `url`) and `categories` is a list of text. A value that is not usable is left out, and the script prints a warning naming the plugin and the member.
- `publisher` is not read from `package.json`. It is the repository owner.

## A plugin that builds at install

A plugin whose code is built (TypeScript, a bundler) ships no built files. It declares a `prepare` script, and agency installs the repository at a version tag as it is. This is how DSH installs a plugin from Git: pnpm builds the package with its `prepare` script, once it is allowed to, pinned to the commit. Nothing is attached to a release; the version tag is the release.

```json
{
  "name": "my-plugin",
  "version": "1.0.0",
  "type": "module",
  "main": "lib/index.js",
  "files": ["lib", "cordis.patch.yml"],
  "scripts": { "prepare": "tsc" },
  "devDependencies": { "typescript": "6.0.3" },
  "peerDependencies": { "@deepseek-ai/cordis": "*" },
  "agency": { "bundle": { "patch": "./cordis.patch.yml" } }
}
```

with `lib/` in `.gitignore` and a committed lockfile. When it installs, pnpm copies the commit, installs its dev dependencies with the package manager its lockfile names, runs `prepare` in the copy, and keeps what `files` names of the result: the code `main` and `exports` name, and the patch file, must be among them. Committing the built files instead still works, with or without a `prepare` script.

### Who allows the build

pnpm 11 refuses to run a Git package's `prepare` unless it is allowed, and names a key for it. agency does not leave that to the person for the plugin it is installing. When pnpm stops for the plugin's own build at the commit being installed, agency runs the same install once more with that one key allowed, which is DSH's "Allow these scripts and retry". What allowed the install allows its build:

- **Listed, first-party included**: one step. The listing is the maintainer's approval of that commit, so `agency plugin_market.install <name>` and `agency install_bundle owner/repo` of a listed commit build and start the plugin.
- **Third-party**: the two steps of any third-party install. The first call installs nothing and prints what was read, including the line `Scripts pnpm could ask to run: prepare: <command>.`, then the exact second command. That command carries the approval token, which binds the repository, the commit, the name and the version. Running it installs the plugin and allows its build at that commit. There is no second approval for the build, and the first answer says so in one more line: `The command below also builds it at this commit: pnpm installs its devDependencies and runs its prepare script, with no second question for that build.`
- **Update**: `update_bundle` to a newer listed version builds the new version with the update. A third-party update takes its two steps and allows the build the same way. A second server that follows an account installs the plugins the account lists, and builds the ones that need it, by the same rule.

Only the plugin's own build at that commit is allowed: the package name, the repository, the commit and the directory must all be the ones being installed. Scripts of the plugin's dependencies are not covered. They stay pending, as in DSH: the install answers with `pendingBuilds`, and a person allows each key with `--approvedBuilds <key>`. The allowed key is saved in the profile's `pnpm-workspace.yaml`, pinned to the commit, so a newer commit is a new key, allowed by the same rule.

### What is refused, and what a failure leaves

- **No entry file and no build.** A Git package whose `main` and `exports` name files that are not in the repository at the commit, and that has no `prepare` script, would install and not start. It is refused before pnpm runs, with nothing written, by `install_bundle`, `plugin_market.install` and `update_bundle` (a newer listed version is read for it too):

  ```
  <name>@<version> from <repository> at commit <commit> names lib/index.js (main) and lib/index.js (exports) as its entry points, none of which is in the repository at that commit, and it has no prepare script to build them, so it would install and not start. Nothing was written.
  A plugin whose code is built declares a prepare script that makes those files; what an agency plugin must contain: <this page>
  ```

  The answer's code is `invalid-spec`, as for the other refusals of what a package declares.
- **A build that fails.** The install is undone, as DSH undoes a failed install: nothing is selected and the core keeps running. The answer begins with words that name the plugin and the log, then gives pnpm's own output:

  ```
  <name>@<version> was not installed: its build (prepare: <command>) failed. The log of the build: <path>
  ```
- **A build that ends without the entry file.** The plugin is removed again, and the answer says so:

  ```
  <name>@<version> was not installed: its build (prepare: <command>) ended without lib/index.js (main) as its entry. … It was removed again: nothing of it is installed or selected. The log of the build: <path>
  ```

  The same words cover a profile whose `pnpm-workspace.yaml` sets the package's key to `false`: pnpm then installs the package without building it, and the words say that pnpm did not run its build.
- **A folder** is installed as it is, as in DSH: whoever works in the checkout builds it. A folder that is not built says so:

  ```
  <folder> has no lib/index.js (main), which its package.json names as its entry: agency does not build a folder. Build it there (its prepare script: <command>).
  ```

The generator that makes the index still reads a repository without running anything, and lists a plugin that builds like any other.

## How a person installs a plugin

By pointing at the repository:

```
agency install_bundle owner/repo
agency install_bundle owner/repo@v1.2.0
agency install_bundle github:owner/repo#main
agency install_bundle https://host/owner/repo
agency install_bundle git+https://host/owner/repo.git#<commit>
```

`ref` is a tag, a branch or a full commit. With no ref, agency takes the newest SemVer tag, and without any tag the head of the default branch. agency resolves the ref to a full commit before anything is installed, and the install is of that commit.

From the curated index, by name:

```
agency plugin_market.list_plugins
agency plugin_market.show <name>
agency plugin_market.install <name> [--version <v>]
```

`plugin_market.install` hands the listed version to `install_bundle`: the built package from the registry when the version carries `package` (below), otherwise the repository at the listed commit, as pointing at it does. `list_plugins`, `list_versions` and `show` read agency's index when no index is named.

By package name, from the registry pnpm's configuration names:

```
agency install_bundle @agency-agency/my-plugin
agency install_bundle @agency-agency/my-plugin@1.2.0
agency install_bundle my-plugin@^1.0.0
```

agency reads the registry's answer for the name first (`pnpm view`) and installs the exact version it read, as `<name>@<version>`, saved exact in the profile's `package.json`, whatever range was typed. A name with no version installs the version the registry tags `latest`, and a range the highest version it matches, as `pnpm view` reads them; that version is then installed exactly, so pnpm does not resolve the range again. `--registry <url>` names another registry, and agency sets no fallback registry.

## Two ways to install one plugin

A plugin that an `agency-agency` repository offers can be installed from the built package on the registry or from its repository, built at install. The two are different copies of one plugin, and a copy stays on the path it was installed by.

| | quick: the built package | granular: the repository, built at install |
|---|---|---|
| installs | `<name>@<version>` from the registry pnpm's configuration names, saved exact | `<owner>/<repo>` at one commit; a `prepare` script runs at install |
| command | `agency plugin_market.install <name> [--version <v>]` when that version carries `package`; `agency install_bundle <name>[@<version>]` | `agency install_bundle <owner>/<repo>[@<ref>]` (any tag, branch or commit, or a fork); `agency plugin_market.install <name>` of a version that carries no `package` |
| listed | one step | one step (a listed commit) |
| not listed | two steps; the approval binds the name, the version and the integrity | two steps; the approval binds the repository, the commit, the name and the version |
| `update_bundle <name>` | the newest version agency's index lists with `package`, in one step | the newest listed commit, as for any Git copy |
| offered in agency's index by | an `agency-agency` repository whose plugin is named `@agency-agency/<x>` and whose version the registry holds | any listed repository |

An update never moves a copy from one path to the other. To change path, run `agency remove_bundle <name>` and install the other form. While one form is installed, the other is refused with `<name> is already installed in this profile: update_bundle changes its version, remove_bundle removes it.`, and `update_bundle <name> --spec <spec>` of a registry copy is refused before anything is read with `<name> is installed from a registry: update_bundle takes --version for it, not --spec, since an update never moves a copy to a repository; remove_bundle <name>, then install the repository, does. Nothing was written.`

A third-party author who offers both gets both commands too: the repository can be approved for the listed Git path (see [store-index.md](store-index.md#how-a-third-party-plugin-gets-listed)), and the registry package installs in two steps. agency's index never carries a registry form for a third-party repository.

## Offering the built package (the quick path)

For the plugin of an `agency-agency` repository. Nothing here is needed for the repository to be listed and installable: the quick path is an addition to it.

1. Name the plugin `@agency-agency/<x>` in `package.json`. A plugin of an `agency-agency` repository may have another name, and then has no quick path; a plugin of any other repository may not use the scope at all (`scope-owner`, below).
2. Put a version tag `vX.Y.Z` on the commit, as for the repository's listing, and publish `@agency-agency/<x>` on npmjs.org at that same version, from that tag. A registry version that no version tag declares is never listed.
3. Put the built files in `files`: the code `main` and `exports["."]` name, and the patch file. The publisher reads the published tarball, and a tarball without the file `main` (or `exports["."]`) names is listed without its registry form, since it would install and not start.
4. Declare no `preinstall`, `install` or `postinstall` script, no `engines.agency` and no `@agency-agency/*` peer range other than `*`. A registry package's own install scripts are never allowed by a listing; pnpm 11 stops for them, and the install would take the person's `--approvedBuilds`. A `prepare` script is not run for a registry package, so the built files must be in the tarball.
5. Keep `agency.bundle` in the published `package.json`, do not deprecate the version, and do not mark the package `"private": true`.

At each run the publisher asks the registry for the name `@agency-agency/<x>` and, for each version the repository lists, adds the `package` member to that version when the registry holds exactly that version and it passes every check. The checks:

- the registry document has the version, with a publish time, and it is not deprecated and not private;
- it declares `agency.bundle`, no `engines.agency` and no `@agency-agency/*` peer other than `*`, and none of `preinstall`, `install` and `postinstall`;
- its `dist.integrity` is a `sha512-` value (the prefix, 86 base64 characters and `==`);
- the tarball at `dist.tarball` is read, its bytes match that integrity, its own `package.json` names that name and version and passes the checks of the previous two lines, and it holds the file `main` or `exports["."]` names.

There is no minimum age: a version qualifies at the first run after the registry serves it, and the hourly run lists it then. The publisher keeps no memory between runs, so a version that is later deprecated, or whose registry entry goes away, loses its `package` member at the next run. A version that fails a check is listed without the member, and the run prints why (`listed <name> <version> without its registry form: <why>`); the run stays green. A registry that cannot be read (the network, a deadline, an HTTP 5xx, 429, 408, 401 or 403 answer, a document that is not JSON) stops the run, and nothing is published until it can be read. A name the registry answers 404 for is not published yet: the versions are listed without the member. See [store-index.md](store-index.md#the-package-member) for what the member is and how a run is read.

Installing it is then `agency plugin_market.install @agency-agency/<x>` in one step, which installs `<name>@<version>` and checks the integrity pnpm records against the one listed.

### First-party authors: npm trusted publishing

The scope `@agency-agency` belongs to the npm organisation of that name. Publish from the plugin repository's own GitHub Actions workflow with trusted publishing, so no npm token is stored anywhere and npm records provenance. This is what npm's pages say, as read from [Trusted publishing for npm packages](https://docs.npmjs.com/trusted-publishers), [Generating provenance statements](https://docs.npmjs.com/generating-provenance-statements) and [Creating and publishing scoped public packages](https://docs.npmjs.com/creating-and-publishing-scoped-public-packages).

1. The workflow runs on a GitHub-hosted runner, with npm CLI 11.5.1 or later and Node 22.14.0 or later. Self-hosted runners are not supported.
2. On npmjs.com open the package's settings: Packages, then the package, then Settings, then "Trusted publishing", and choose GitHub Actions. The fields are the organisation or user (`agency-agency`), the repository name, the workflow filename (the filename only, with `.yml` or `.yaml`, of a file under `.github/workflows/`) and, optionally, an environment name. All of them are case-sensitive and npm does not check them when they are saved: a wrong one shows only when the publish fails.
3. Under "Allowed actions", allow `npm publish`. Staging is always allowed; a configuration that allows only staging leaves each version unpublished until a maintainer approves it with two-factor authentication, and the publisher lists only what the registry serves.
4. In the repository, `package.json` has `"repository"` naming exactly that GitHub repository (npm requires `repository.url` to match it), `"files"` holding the built files, and either `"publishConfig": { "access": "public" }` or the workflow passes `--access public`, since a scoped package is private by default.
5. The workflow, which runs on the version tag and needs `id-token: write`:

   ```yaml
   name: Publish
   on:
     push:
       tags: ['v*']
   permissions:
     id-token: write
     contents: read
   jobs:
     publish:
       runs-on: ubuntu-latest
       steps:
         - uses: actions/checkout@v6
         - uses: actions/setup-node@v6
           with:
             node-version: '24'
             registry-url: 'https://registry.npmjs.org'
             package-manager-cache: false
         - run: npm ci
         - run: npm run build --if-present
         - run: npm publish --access public
   ```

   Pin the actions by commit in a real repository. Provenance is made without `--provenance` when the publish is trusted, from a public repository and for a public package.
6. The first trusted publish must succeed within 2 days of creating the configuration, or the configuration expires and is deleted and made again.

For a package that npm should accept publishes from nowhere else, npm recommends, after the first trusted publish works, setting the package's "Publishing access" to "Require two-factor authentication and disallow tokens".

What npm's pages do not settle:

- Whether a package that has never been published can have a trusted publisher configured. The pages describe the setting under "your package settings" and never say whether the package must already exist. If the settings page is not there for a new package, the first version has to be published by hand by a member of the organisation (`npm publish --access public`, with two-factor authentication), and trusted publishing set up after it; that first version then has no provenance. The pages say that staging a package that does not exist publishes a placeholder version.
- Whether the Trusted publishing settings of a scoped package need anything of the organisation beyond membership.
- That a package published with provenance can be checked by agency: it cannot. The publisher compares nothing against the attestation, and the member `package` carries the integrity only. Provenance is for people reading the package page, and npm says it does not guarantee the package has no malicious code.

The provenance statement links a package to the repository and the commit it was built from; `npm audit signatures` checks it for a package installed with npm. agency does not check that an `@agency-agency` tarball was built from the tagged commit: whoever holds the npm organisation is trusted as whoever holds the GitHub organisation is.

## First-party, listed and third-party

The standing of a plugin comes from where it was found, never from the plugin's own text. A plugin cannot call itself first-party.

- **Folder**: installed from an absolute folder on the machine. It is the person's own code.
- **First-party**: the repository and commit are a version listed in agency's index, and the repository owner is `agency-agency`. A registry package is first-party when agency's index lists that name and that exact version, from a repository of `agency-agency`, with a `package` member whose integrity equals the integrity of the package, and the name is `@agency-agency/` followed by one name (case-sensitive).
- **Listed**: the repository and commit are a version listed in agency's index, and the owner is someone else. A registry package is never listed: agency believes a `package` member only where the index's own rule lets the publisher write one, on a plugin named `@agency-agency/<x>` and on a version of an `agency-agency` repository, so a member in another scope or on another owner's repository counts for nothing.
- **Third-party**: everything else. A repository nobody listed, an unlisted commit of a listed repository, a tarball, and anything found only in an index the person added themselves. A registry package is third-party unless it is first-party as above: that includes a package of another name or another scope (`@agency-agnecy/x`, `agency-x`, the unscoped name a repository declares), a version the index does not list with `package`, and the listed name and version served with other bytes.

A Git copy is decided by comparing the repository and the commit with the versions in agency's index. A registry package is decided by its name, its exact version and its integrity: before an install, the integrity the registry gives (`dist.integrity`); for a copy already installed, the integrity pnpm recorded for it in the profile's `pnpm-lock.yaml`. A copy saved with a range rather than an exact version is third-party. The label a plugin carries and the repository it declares are never compared. agency fetches its own index itself, so removing it from the person's list of indexes does not change a decision. If agency's index cannot be read, nothing is listed, and a plugin counts as third-party; the answer says `agency's index could not be read (<why>), so this is treated as third-party.`

First-party and listed plugins install in one step. A third-party plugin takes two: the first call installs nothing and prints what is known and the exact second command, which carries an approval token. The token binds the repository, commit, name and version of a Git package, and the source, name, version and integrity of a registry package. The first answer of a registry package reads, for the package an index does not list:

```
agency: <name>@<version> is third-party: agency's index does not list it, so it is installed only once you approve it. Nothing was written.
<name>@<version>: <description>
Source: the registry that pnpm's configuration names.
Integrity: sha512-<86 characters>==.
Repository, as the package declares it: <the package's own claim>.
License: <license>.
Declares agency.bundle: yes.
Engines: none. Peers: none.
Scripts pnpm could ask to run: none.
Plugins run on this machine with your permissions. Make sure you trust where this one comes from.
To go ahead, run: agency install_bundle <name>@<version> --approve ap1-<32 hex digits>
```

When the index lists the same name and version with other bytes, the first line says `agency's index lists other bytes under that name and version` where it said `agency's index does not list it`, and one more line follows the scripts line: `agency's index lists <name>@<version> with the integrity <listed>; the registry gives <read>.` When the index lists a plugin of that name only from its repository (the unscoped name an organisation repository declares, say, which anyone can publish on the registry), the first line says `agency's index does not list this package`, and the line after the scripts line is `agency's index lists a plugin named <name> from <repository>; this package is not it.` When agency's index cannot be read, the first line says `agency's index could not be read`, for a repository as for a registry package. A token printed before the bytes changed answers `The approval ap1-… is stale: it is not the one for <name>@<version> as it reads now. Nothing was written.`, with the new integrity and the new command. The pinned `<name>@<version>` is what the printed command names, so the second call installs the version that was read. The bytes pnpm installs are compared with the integrity read; other bytes are undone before the plugin loads: `<name>@<version> is installed with the integrity <A> where <B> was expected, so it was undone before it loaded: restored package.json, pnpm-lock.yaml, and node_modules.`

`agency update_bundle <name>` with nothing newer is not a failure: it answers the JSON object `{ "name": "<name>", "installed": "<version>", "upToDate": true, "message": "<name> is up to date at <version>: …" }` and exits 0, as npm and apt do. A plugin that is already installed, asked to be installed again, stays a refusal that exits 1.

### Updating a Git copy

For a plugin installed from Git, an update is a move to another commit than the one installed, whatever `version` both declare. `agency update_bundle <name>` looks, in this order, for:

1. a newer version: for a listed copy, the newest version agency's index lists; for any other, the newest version tag that declares a higher version. After this move the plugin follows versions, not a branch;
2. the head of the branch it was installed from (`owner/repo#main`, or `owner/repo` of a repository with no version tag). A branch head that declares a lower version is not installed: the answer prints the `--spec` command that would.

`agency update_bundle <name> --spec <owner/repo#ref>` moves it to the tag, branch or full commit you name, in the same repository, at a newer, equal or lower version; naming a branch makes later updates follow it.

- The commit already installed is not a failure: `<name> is up to date at <version>: …`, exit 0.
- agency records the branch from this release on. For a copy the index does not list and with none recorded, the answer says so and prints the exact command: `The branch it was installed from is not recorded. The default branch, main, is at another commit, <commit>. To move to it, run: agency update_bundle <name> --spec '<repository>#main'`. It exits 0 with `"upToDate": false`, or `true` when the installed commit is the newest version tag's.
- A commit agency's index does not list takes the two steps every time: the approval is of one commit. The printed command carries `--branch <name>`, since its spec names the commit alone.
- A copy from a directory of its repository (`&path:`) moves only to a commit agency's index lists, with `--version` and `--spec`.
- The install is pinned to the commit, and an update that fails puts the previous commit back.

### Updating a registry copy

`update_bundle` of a registry copy, with no `--version`, follows the standing of the copy:

- A first-party copy moves to the newest version agency's index lists with `package`, in one step. The version is read with `pnpm view` first, and its integrity must equal the one the index lists; the integrity read is also expected of what pnpm installs. When no listed version is newer, the answer is `<name> is up to date at <version>: no version of <name> is newer than <version> in agency's index`, as above.
- A third-party copy moves to the newest version its registry lists, in the two steps of any third-party install: the first call prints the facts and a command that names the version (`agency update_bundle <name> --version <v> --approve ap1-…`), and the second installs it.
- A `--version` is read the same way: one step when agency's index lists that version with an equal integrity, the approval otherwise.
- `--spec` is refused for a registry copy, as above; an update never changes the path of a copy.
- When agency's index cannot be read, a copy is third-party, and the answer says so.

`plugin_market.show` prints the standing of the version it shows. The index also carries a `first-party` label on entries of `agency-agency`. The label is for display. A client computes standing from the repository owner and does not read the label.

## What the index carries

The index served at `https://store.agency.agency/index.json` is a DSH plugin market index, format 1, made by `scripts/store-publish`. The reader ignores members it does not define, at every level, so the optional members below add no new format. The market code agency runs (the lifted parser) drops them; `plugin_market.show` and a frontend read them from the served document.

Format 1, written by the lifted generator (donor: DSH index format 1):

| Member | Meaning |
|---|---|
| `format`, `title`, `description` | The index. |
| `metadata.categories`, `metadata.labels`, `metadata.sortKeys` | What the entries may use. A label or category must be declared here before an entry uses it. |
| `plugins[].name` | The package name. |
| `plugins[].title`, `description` | From the highest version's package. |
| `plugins[].icon` | A `data:` address, up to 32 KiB inline, the format's limit. The format also allows `icons/<hash>` beside the index; the store service serves no icon files, so the publisher leaves out a larger icon and names the plugin in its output. |
| `plugins[].author`, `homepage`, `repository {url, directory}` | From the package. |
| `plugins[].metadata {category, keywords, labels, sortKeys}` | The format allows one category, keywords, labels, numbers to sort by. The generator writes `keywords` (from the package) and would write `sortKeys` (star counts) only with a GitHub token, which the publisher does not give it, so the same repositories give the same file; `labels` come from agency's publisher (below); no `category` is written, since the optional `categories` below carry the many. |
| `plugins[].versions[].version`, `publishTimestamp` | A SemVer version and the commit's time in Unix seconds. |
| `plugins[].versions[].source` | `{type: "git", url, commit}`: a repository and a full lowercase 40-hex commit. |

agency's own, written by the publisher from each plugin's `package.json` at the commit of its highest version:

| Member | Where it comes from | Donor |
|---|---|---|
| `publisher` | The owner of the repository. Never read from the manifest. | Orca ("The publisher is the repository owner"); VS Code's `publisher` |
| `license` | `license`, text | npm; Orca's `license` |
| `bugs` | `bugs`, an `http(s)` address (or an object with `url`) | npm; VS Code's `bugs` |
| `categories` | `categories`, a list of text, without repeats | VS Code's `categories` (many per plugin; format 1's `metadata.category` is one). The list is not fixed: VS Code's seventeen are not enforced |
| `cover` `{url, alt}` | `agency.cover` `{path, alt}`; the path becomes an address at the commit | Orca's `cover` |
| `screenshots` `[{url, alt, caption?, theme?}]`, at most six | `agency.screenshots` `[{path, alt, caption, theme}]`; `theme` is `light` or `dark` | Orca's `screenshots` (at most 6) |
| `changelog` | The address of `CHANGELOG.md` at the commit, when the file exists | Orca's `changelog`; VS Code's CHANGELOG tab |
| label `first-party` | Declared in `metadata.labels`, put on entries of `agency-agency` | DSH's labels; Orca's Official mark |
| `versions[].package` `{type, integrity}` | The built package of the same name and version on the npm registry, `{"type": "npm", "integrity": "sha512-<86 base64 characters>=="}`, written by the publisher for a version of an `agency-agency` repository's plugin named `@agency-agency/<x>` that the registry holds and that passes the checks in [Offering the built package](#offering-the-built-package-the-quick-path). It never names a registry: the package comes from the registry pnpm's configuration names. The version's `source` stays its Git repository and commit, so every Git rule and standing is unchanged. | DSH's npm `source`, kept beside the Git one |

An address for an image or the changelog is `https://raw.githubusercontent.com/<owner>/<repo>/<commit>/<path>` where `<commit>` is the commit of the entry's first (highest) version, so it never changes under a published entry; the check refuses an address that is not exactly of that form. This is made for GitHub repositories only; for another host a plugin that names a picture fails the build (`image-host`) and the changelog is left out. The members are read at that commit and are the same for every version of the plugin the index lists.

The index is read as it is, a frontend reads the file. Nothing in it is computed at view time except what `plugin_market.show` adds: `standing`, `shownVersion`, the optional members (read from the raw file) and `detail`.

The long description is not in the index. `plugin_market.show` reads it at view time from the package at its commit: the Markdown file named by the locale `meta.detail`, else the package's README (DSH's `readEntryDetail`).

Carried from VS Code's manifest: `displayName` (as `title`), `description`, `version`, `categories`, `keywords`, `icon` (PNG, JPEG, WebP or SVG up to 256 KiB, which VS Code does not allow for SVG), `repository`, `bugs`, `homepage`, `license` and `publisher` (as the repository owner). From Orca's: `cover`, `screenshots`, the changelog, and `license`.

Not carried, each can be added later the same way: gallery banner, badges, preview flag, pricing, sponsor, Q and A, the Markdown engine, extension packs, dependencies by id, extension kind, activation events, capabilities, platform builds, deprecation, verified publisher (the `first-party` label is a display claim, not a check), signatures, ratings and install counts.

## Reading the store from a frontend

The served document is the source: `https://store.agency.agency/index.json` has every member above in one request, and what a listing page needs (the standing excepted, below) is in each entry: `name`, `title`, `description`, `icon`, `author`, `homepage`, `repository`, `metadata.keywords` and `metadata.labels`, the optional members, and `versions[]` with the commit each is pinned to. The long description is the one thing not in it: it is the README (or the locale `meta.detail`) of the package at the entry's commit.

The same data through agency's verbs, as JSON, in one call each:

- `plugin_market.list_plugins [<index>] [--query <text>] [--offset <n>] [--limit <n>]` (a lone first word that is not an index address is the query: `list_plugins example`) answers the entries as the plugin market does (with no index named, agency's index is read directly, and the market is asked for an index a person names; see "Where the index is"): the format-1 members, the install address of each version (`versions[].install.spec`, a `git+https://…#<commit>` spec) and whether it is installed. It does not carry the optional members, and no standing. A page that needs them reads the file, or calls `show` per entry.
- `plugin_market.list_versions [<index>] <name>` answers one entry the same way; with no index named, each version agency's index lists with its built package also carries `package: {spec, integrity}`, as in `show`.
- `plugin_market.show <name> [--index <url>] [--version <v>]` answers the entry (each version of agency's own index that carries `package` also carries `package: {spec, integrity}`, the spec `<name>@<version>` that `install` uses) with `shownVersion`, `standing` (`first-party`, `listed` or `third-party`, decided against agency's index whichever index the entry came from), `optional` (every optional member, as the raw file wrote them), and `detail` (`{status: "found", origin, markdown}`, `{status: "none"}`, or `{status: "unavailable", reason}`: a description that cannot be read does not fail the call). When agency's index cannot be read, `standing` is `third-party` and `standingNote` says why.

The same call answers with the same bytes, apart from `fetchedAt` in a listing (the time of the read) and the install state. Failures say what failed, each with a stable `code`:

- a name the index does not list: `not_found`, "`<name>` is not listed in `<index>`";
- a named index that cannot be fetched (it is down, or answers an HTTP error): `plugin-market/fetch-failed`, "Could not fetch `<index>`: …" with the status; agency's own index, when no index is named: `unavailable`, "agency's index (`<url>`) could not be read: …" with the reason;
- a named index that is not format 1, or is not JSON: `plugin-market/invalid-index` (agency's own, read directly: `unavailable`, with the same words), naming the address and the member (`$.plugins[0].versions must be a non-empty array`: an entry with no versions makes the whole index invalid, as DSH's parser decides);
- a named index address the person has not configured: `plugin-market/unknown-index`. agency's own index needs no entry in the list: with no index named, the verbs read it whatever the list holds.

## The rules agency's index must pass

The publisher (`scripts/store-publish`, through the library `scripts/store-index.ts`) applies these when it makes the index, and the tests of that library run them on fixtures; no index file is committed to this repository. It prints one line per failure, `store-index: <entry>: <rule>: <message>`, naming the entry and the rule, publishes nothing and exits 3, with one exception: a rule that an approved third-party repository breaks is a definite answer about that repository, so it is left out, named, the rest is published and the run exits 1 (see [store-index.md](store-index.md#when-it-refuses-and-what-stays)). An approval is refused, changing nothing, when an index of that repository alone breaks a rule. The store service applies the first rule to every index it is given, and refuses one that fails it.

- The file parses with agency's own `parseMarketIndex` (so every commit is a full lowercase 40-hex commit).
- Every version is a Git repository (`git-source`).
- No version names a `path` (`root`): the account cannot carry a subdirectory.
- No version declares `engines` (`no-engines`).
- Every entry comes from a listed source (`listed-source`).
- The `first-party` label is declared, and sits on exactly the entries whose repository is owned by `agency-agency` (`first-party-label`).
- `publisher` is the repository owner (`publisher`).
- `package` is only on a version whose Git source is a repository of `agency-agency`, of a plugin named `@agency-agency/<x>`; it is `{"type": "npm", "integrity": "sha512-…"}` with a real SHA-512 value (the prefix, 86 base64 characters and `==`) and no other member, so a `registry` is refused (`package`).
- A plugin named `@agency-agency/<x>` comes only from `agency-agency` repositories: a plugin cannot call itself first-party (`scope-owner`). `scripts/store-approve` refuses a third-party repository that names itself so, changing nothing.
- One package name is one repository (`duplicate-name`): when two sources list the same name, the first source the publisher reads keeps it, the organisation's repositories first and then the approved list in order. A duplicate in the approved list is left out, named, and the run ends red; between two repositories of the organisation the run stops.
- The optional members have the shape above (`license`, `bugs`, `categories`, `changelog`, `cover`, `screenshots`, `image`), at most six screenshots (`image-count`), and every picture and changelog address is at the commit its entry lists (`pin`).

And, when the index is made from the network (the checks above need no network and run on any index document):

- A picture member that is wrong is named by `image-shape`, `image-path`, `image-missing` or `image-count`, with the plugin and the problem.
- Every source has at least one version tag, `vX.Y.Z` or `X.Y.Z` (`no-version-tag`: "push a version tag"; the publisher passes such a repository over before it makes the index, so the rule guards what the generator was handed). A version whose commit is no version tag's is dropped: DSH's generator also lists the head of the default branch as a version, and `plugin_market.install` would then install a commit that `install_bundle owner/repo` (the newest version tag) never installs.
- Every source lists at least one plugin (`source-empty`), and the commit that pointing at the repository installs (the newest version tag) is a listed version (`newest-unlisted`). A repository whose head or newest tag declares `dsh.bundle` and no `agency.bundle` is a DSH plugin: the generator only warns and lists nothing of it, so without these two rules the plugin would vanish from the index, or its newest release would, in a run that looks successful.
- Every source could be read. If one cannot be read (a refused or rate-limited answer, no network, a repository on another host that does not answer) the publisher names the source and the reason, publishes nothing and exits 3: the index the service holds stays as it was. A repository that is gone or private is a different answer, and does not stop the run: see [store-index.md](store-index.md#when-it-refuses-and-what-stays).

## How an entry gets into the index

The index is not a file in this repository: it is served from the store service, and nothing in this repository lists a plugin. The publisher, `scripts/store-publish`, makes it from two kinds of source and writes it to the service:

- **First-party**: every public, non-archived repository of the `agency-agency` organisation whose newest version tag's `package.json` declares `agency.bundle` and does not say `"private": true`. Nobody lists it: a repository qualifies by what it contains, and is listed at the next run of the hourly workflow.
- **Approved third-party**: a repository on the approved list the service keeps (`/sources.txt`), which one command changes (`scripts/store-approve OWNER/REPO`, and `--remove`). The command checks that the repository qualifies in the same way and refuses, changing nothing, when it does not.

The publisher reads each repository at its version tags, so the commit an entry pins is one the repository has, and runs none of the repository's code. A repository is listed by every version tag `vX.Y.Z` or `X.Y.Z` whose `package.json` declares that version, and by nothing else: the head of the default branch is not a version; a tag whose commit declares another version is not listed. A repository with no version tag is passed over. Running it again on unchanged repositories gives the same bytes, and the service is not written to again for the same index.

For a first-party repository, the publisher also asks the npm registry for the plugin's built package and adds `package` to each listed version the registry holds ([Offering the built package](#offering-the-built-package-the-quick-path)). An approved third-party repository never gets one.

A plugin that is not listed is not blocked. It installs as third-party, by pointing at its repository (or, for a registry package, by its name).

## Where the index is

agency ships one address, `https://store.agency.agency/index.json`. It is the constant `AGENCY_INDEX_URL` in `packages/agency/repo-facts/src/agency-index.ts` and, in the same form, the line of agency's bundle patch (`packages/agency/bundle/cordis.patch.yml`) that sets the plugin market's indexes. A test asserts the two are equal. A change to the index reaches every agency without a release.

A fork that serves its own index changes those two lines, the constant and the patch line, to the new address. The service that serves agency's index, and what to run for a fork's, is `services/store`; [store-index.md](store-index.md) describes it.

The `AGENCY_INDEX_URL` environment variable points one core at another index: set it where the core is started (`AGENCY_INDEX_URL=https://… agency`). The core reads it when it starts, so a change needs a restart. It is the address standing is decided against, the index the store verbs read when none is named, and the one `agency status` reads; it must be `https` (plain `http` only for a loopback address, as a test's stand-in is). There is no setting for it in the profile, and it is the only thing to set to move agency's index: the store verbs read it directly, not through the plugin market's list of indexes.

The plugin market's list of indexes is the person's own, and it serves the indexes a person names. It starts as agency's index alone, so `agency plugin_market.list_indexes` shows it in a fresh home. `agency settings.update plugin-market --patch '{"indexes":[...]}'` replaces the whole list. To read another index, add it to the list and name it:

```sh
agency settings.update plugin-market --patch '{"indexes":["https://store.agency.agency/index.json","https://example.com/other/index.json"]}'
agency plugin_market.list_plugins https://example.com/other/index.json
```

Leaving agency's address out of the list, or moving agency's index with `AGENCY_INDEX_URL`, changes nothing for the store verbs with no index named: `list_plugins`, `list_versions`, `show` and `install` read agency's index themselves, by the fetch that decides standing, and answer in the market's shapes. Two things differ from an index read through the market. The words of `--query` match plainly (every word must begin a word of the name, title, description, author, keywords, category or label titles), not with DSH's fuzzy matching, which the lifted market offers only for an index in its list. And `show` asks the market for the long description, which it reads only for an index in its list; for any other it reads the README at the pinned commit. A named index (`--index <url>`, or the first argument of `list_plugins` and `list_versions` when it is an index address) goes through the market and must be in the list.
