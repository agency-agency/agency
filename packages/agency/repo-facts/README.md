# @agency-agency/repo-facts

Donor: DSH's plugin market generator at `841f76d3` (`apps/plugin-market-generator/src/fetchers.ts` `gitRefs` and `withGitObjects`, `src/generate.ts` `releaseTag`), the market's Git hardening flags (`packages/boot/plugin-market/src/repository-cache.ts`) and Orca's ref rule. See the first lines of each file in `src`.

Reads a Git repository for the plugin store without running any of its code, and decides where an install stands.

| Export | Does |
|---|---|
| `parseAddress(text)` | Reads `owner/repo`, `owner/repo@ref`, `owner/repo#ref`, `github:owner/repo[#ref]`, `https://host/owner/repo[#ref]`, `git+https://...` and `git+ssh://...`. `undefined` for anything else (a registry name, a tarball, a folder). |
| `resolveRef(address, ref?)` | `{commit, kind: 'tag' \| 'branch' \| 'head' \| 'commit', ref, spec, url}`. No ref: the newest SemVer tag (`vX.Y.Z` or `X.Y.Z`, a release before any prerelease), else the default branch head. A ref: a tag, then a branch; a full commit is returned as given; a short commit is an error that asks for the full one. `spec` is `github:owner/repo#<commit>`, or `git+https://host/owner/repo.git#<commit>`; an ssh address keeps its form. |
| `readAt(address, commit, paths)` | A map from each path to its bytes, or `undefined` for a path that is missing or not a regular file. Objects are fetched into a private temporary bare repository that is removed afterwards; nothing is checked out. |
| `manifestFacts(bytes)` | The facts of a `package.json`: name, version, description, `agencyBundle`, `dshBundle`, engines, peers, dependencies, the scripts pnpm may run, licence, repository, author, and for the listing `categories`, `bugs`, `agency.cover` and `agency.screenshots` (paths as written). |
| `standingOf(source, index)` | `'first-party' \| 'listed' \| 'third-party' \| 'folder'`, from the repository and commit (through the plugin manager's `pinnedGitOrigin`), never the name. First-party is listed with owner `agency-agency`, compared without letter case. A `link:` source is a folder. With no index, nothing is listed. |
| `AGENCY_INDEX_URL`, `agencyIndexUrl(env?)`, `fetchAgencyIndex(url?)` | The address of the index agency ships; the address for this core (the `AGENCY_INDEX_URL` environment variable when it is set, else the constant: the one way to point a core at another index, read by each plugin when the core starts it); and its fetch: https, redirects refused, plain http only for a loopback address. The result is `{ok: true, index, entries}` (the lifted parser's result and the raw plugin entries) or `{ok: false, error}`, so an unreadable index is not mistaken for "not listed". |

Git runs with hooks off, `protocol.allow=never` plus an allowlist (https and ssh unless a caller passes `transports`), no redirects, no credential prompts, and no Git environment overrides.
