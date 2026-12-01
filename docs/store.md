# The plugin store

Donor: DSH's plugin market index, format 1 (`apps/plugin-market-generator/README.md` and `packages/util/plugin-market-index` at `841f76d3`); Orca's plugin catalog (`stablyai/orca-community-plugins`) for how a repository is pointed at and how trust is decided; lazy.nvim for naming a plugin by `owner/repo`; the VS Code marketplace for the fields a plugin page carries.

This page is for two readers: someone who writes a plugin and wants it installable, and someone who builds a frontend for the store later. No frontend exists. Everything a frontend needs is in `store/index.json`, a plain file.

## What a plugin is

A plugin is a Git repository. Its root holds a `package.json` that declares `agency.bundle`. Nobody has to list it anywhere for it to be installable.

A DSH plugin is not an agency plugin. A package that declares `dsh.bundle` and no `agency.bundle` is refused before anything is installed, and the answer says so.

## What a plugin repository must contain

- `package.json` at the root, with `name`, `version` and `description`, and `agency.bundle.patch` naming the patch file (`"agency": { "bundle": { "patch": "./cordis.patch.yml" } }`). The patch holds the Cordis rows the plugin adds. `"private": true` keeps a repository out of the index.
- What runs is committed. agency reads the repository at one commit without running anything, and installs exactly that commit. A build step that makes `index.js` at install time is not part of the plugin; commit the built files.
- A version tag `vX.Y.Z` (or `X.Y.Z`) on the commit, where `X.Y.Z` is the `version` in that commit's `package.json`. With no tag, agency takes the head of the default branch.
- For the curated index only: no `engines.agency`, and no `@agency-agency/*` peer range other than `*`. agency has no version number a range could be compared with, so a range would refuse the plugin on every install.

`agency-agency/example-plugin` is the smallest plugin: one row that registers one command.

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

`plugin_market.show` prints the standing of the version it shows. The index also carries a `first-party` label on entries of `agency-agency`. The label is for display. A client computes standing from the repository owner and does not read the label.

## What the index carries

`store/index.json` is a DSH plugin market index, format 1, written by `scripts/store-index`. The reader ignores members it does not define, at every level, so the optional members below add no new format. The market code agency runs (the lifted parser) drops them; `plugin_market.show` and a frontend read them from the raw file.

Format 1, written by the lifted generator (donor: DSH index format 1):

| Member | Meaning |
|---|---|
| `format`, `title`, `description` | The index. |
| `metadata.categories`, `metadata.labels`, `metadata.sortKeys` | What the entries may use. A label or category must be declared here before an entry uses it. |
| `plugins[].name` | The package name. |
| `plugins[].title`, `description` | From the highest version's package. |
| `plugins[].icon` | A `data:` address up to 16 KiB inline, or `icons/<hash>` beside the index. |
| `plugins[].author`, `homepage`, `repository {url, directory}` | From the package. |
| `plugins[].metadata {category, keywords, labels, sortKeys}` | One category, keywords, labels, numbers to sort by. |
| `plugins[].versions[].version`, `publishTimestamp` | A SemVer version and the commit's time in Unix seconds. |
| `plugins[].versions[].source` | `{type: "git", url, commit}`: a repository and a full lowercase 40-hex commit. |

agency's own, written by `scripts/store-index` from each plugin's `package.json` at the commit of its highest version:

| Member | Where it comes from | Donor |
|---|---|---|
| `publisher` | The owner of the repository. Never read from the manifest. | Orca ("The publisher is the repository owner"); VS Code's `publisher` |
| `license` | `license` | npm; Orca's `license` |
| `bugs` | `bugs`, a URL (or an object with `url`) | npm; VS Code's `bugs` |
| `categories` | `categories`, a list of text | VS Code's `categories` (many per plugin; format 1's `metadata.category` is one) |
| `cover` `{url, alt}` | `agency.cover` `{path, alt}`; the path becomes an address at the commit | Orca's `cover` |
| `screenshots` `[{url, alt, caption, theme}]` | `agency.screenshots` `[{path, alt, caption, theme}]`; `theme` is `light` or `dark` | Orca's `screenshots` |
| `changelog` | The address of `CHANGELOG.md` at the commit, when the file exists | Orca's `changelog`; VS Code's CHANGELOG tab |
| label `first-party` | Declared in `metadata.labels`, put on entries of `agency-agency` | DSH's labels; Orca's Official mark |

An address for an image or the changelog is `https://raw.githubusercontent.com/<owner>/<repo>/<commit>/<path>`, so it never changes under a published entry. This is made for GitHub repositories only. An image path is relative and stays inside the repository, and the file must exist at the commit.

The long description is not in the index. `plugin_market.show` reads it at view time from the package at its commit: the Markdown file named by the locale `meta.detail`, else the package's README (DSH's `readEntryDetail`).

Not carried, each can be added later the same way: gallery banner, badges, preview flag, pricing, sponsor, Q and A, extension packs, dependencies by id, platform builds, deprecation, signatures, install counts, capabilities.

## The rules agency's index must pass

`scripts/store-index --check` runs these with no network, and `./check` runs it, so a bad committed index fails the build. It prints one line per failure, naming the entry and the rule, and exits non-zero.

- The file parses with agency's own `parseMarketIndex` (so every commit is a full lowercase 40-hex commit).
- Every version is a Git repository (`git-source`).
- No version names a `path` (`root`): the account cannot carry a subdirectory.
- No version declares `engines` (`no-engines`).
- Every entry comes from a repository named in `store/sources.txt` (`listed-source`).
- The `first-party` label is declared, and sits on exactly the entries whose repository is owned by `agency-agency` (`first-party-label`).
- `publisher` is the repository owner (`publisher`).
- The optional members have the shape above (`license`, `bugs`, `categories`, `changelog`, `cover`, `screenshots`, `image`).

## How an entry gets into the index

The list is `store/sources.txt`: one repository address per line, blank lines and lines starting with `#` ignored. The curator adds the address of the repository, runs `scripts/store-index`, and commits `store/sources.txt` and `store/index.json` (and `store/icons/` if there is one). The script reads each repository at its default branch and its version tags, so the commit an entry pins is one the repository has. It writes nothing when any rule fails.

A plugin that is not in the list is not blocked. It installs as third-party, by pointing at its repository.

## Where the index is

agency ships one address, `https://raw.githubusercontent.com/agency-agency/agency/main/store/index.json`. It is the constant `AGENCY_INDEX_URL` in `packages/agency/repo-facts` and, in the same form, a row of agency's bundle patch that sets the plugin market's indexes. A test asserts the two are equal. A change to the index reaches every agency without a release. A person may add other indexes with `agency settings.update plugin-market --patch '{"indexes":[...]}'`, and may remove agency's; standing is still decided against agency's.
