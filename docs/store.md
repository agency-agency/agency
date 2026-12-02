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

`plugin_market.install` hands the listed version to `install_bundle`, so it behaves exactly as pointing at the same repository and commit does. `list_plugins`, `list_versions` and `show` read agency's index when no index is named.

## First-party, listed and third-party

The standing of a plugin comes from where it was found, never from the plugin's own text. A plugin cannot call itself first-party.

- **Folder**: installed from an absolute folder on the machine. It is the person's own code.
- **First-party**: the repository and commit are a version listed in agency's index, and the repository owner is `agency-agency`.
- **Listed**: the repository and commit are a version listed in agency's index, and the owner is someone else.
- **Third-party**: everything else. A repository nobody listed, an unlisted commit of a listed repository, a registry package, a tarball, and anything found only in an index the person added themselves.

Each is decided by comparing the repository and the commit with the versions in agency's index. The name is never compared. agency fetches its own index itself, so removing it from the person's list of indexes does not change a decision. If agency's index cannot be read, nothing is listed, and a plugin counts as third-party.

First-party and listed plugins install in one step. A third-party plugin takes two: the first call installs nothing and prints what is known and the exact second command, which carries an approval token for that repository, commit, name and version.

`agency update_bundle <name>` with nothing newer is not a failure: it answers `{ "upToDate": true, "message": "<name> is up to date at <version>: …" }` and exits 0, as npm and apt do. A plugin that is already installed, asked to be installed again, stays a refusal that exits 1.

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

An address for an image or the changelog is `https://raw.githubusercontent.com/<owner>/<repo>/<commit>/<path>` where `<commit>` is the commit of the entry's first (highest) version, so it never changes under a published entry; the check refuses an address that is not exactly of that form. This is made for GitHub repositories only; for another host a plugin that names a picture fails the build (`image-host`) and the changelog is left out. The members are read at that commit and are the same for every version of the plugin the index lists.

The index is read as it is, a frontend reads the file. Nothing in it is computed at view time except what `plugin_market.show` adds: `standing`, `shownVersion`, the optional members (read from the raw file) and `detail`.

The long description is not in the index. `plugin_market.show` reads it at view time from the package at its commit: the Markdown file named by the locale `meta.detail`, else the package's README (DSH's `readEntryDetail`).

Carried from VS Code's manifest: `displayName` (as `title`), `description`, `version`, `categories`, `keywords`, `icon` (PNG, JPEG, WebP or SVG up to 256 KiB, which VS Code does not allow for SVG), `repository`, `bugs`, `homepage`, `license` and `publisher` (as the repository owner). From Orca's: `cover`, `screenshots`, the changelog, and `license`.

Not carried, each can be added later the same way: gallery banner, badges, preview flag, pricing, sponsor, Q and A, the Markdown engine, extension packs, dependencies by id, extension kind, activation events, capabilities, platform builds, deprecation, verified publisher (the `first-party` label is a display claim, not a check), signatures, ratings and install counts.

## Reading the store from a frontend

The served document is the source: `https://store.agency.agency/index.json` has every member above in one request, and what a listing page needs (the standing excepted, below) is in each entry: `name`, `title`, `description`, `icon`, `author`, `homepage`, `repository`, `metadata.keywords` and `metadata.labels`, the optional members, and `versions[]` with the commit each is pinned to. The long description is the one thing not in it: it is the README (or the locale `meta.detail`) of the package at the entry's commit.

The same data through agency's verbs, as JSON, in one call each:

- `plugin_market.list_plugins [<index>] [--query <text>] [--offset <n>] [--limit <n>]` (a lone first word that is not an index address is the query: `list_plugins example`) answers the entries as the plugin market does (with no index named, agency's index is read directly, and the market is asked for an index a person names; see "Where the index is"): the format-1 members, the install address of each version (`versions[].install.spec`, a `git+https://…#<commit>` spec) and whether it is installed. It does not carry the optional members, and no standing. A page that needs them reads the file, or calls `show` per entry.
- `plugin_market.list_versions [<index>] <name>` answers one entry the same way.
- `plugin_market.show <name> [--index <url>] [--version <v>]` answers the entry with `shownVersion`, `standing` (`first-party`, `listed` or `third-party`, decided against agency's index whichever index the entry came from), `optional` (every optional member, as the raw file wrote them), and `detail` (`{status: "found", origin, markdown}`, `{status: "none"}`, or `{status: "unavailable", reason}`: a description that cannot be read does not fail the call). When agency's index cannot be read, `standing` is `third-party` and `standingNote` says why.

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

A plugin that is not listed is not blocked. It installs as third-party, by pointing at its repository.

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
