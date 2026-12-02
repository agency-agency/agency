# The store index: where it lives, how it is made, how a plugin gets listed

This page is for the person who runs agency's store: who decides what is listed, publishes it, changes the approved
list, deploys the service and changes its secret. What a plugin must contain, and every member of the index format, is
in [store.md](store.md). The service's own folder is [services/store](../services/store/README.md).

## What the index is

agency's index is one JSON document, a DSH plugin market index of format 1 with agency's optional members, that lists
the plugins agency offers by name: `agency plugin_market.list_plugins`, `plugin_market.show` and
`plugin_market.install` read it, and it decides where a plugin stands (first-party, listed or third-party; see
[store.md](store.md#first-party-listed-and-third-party)).

It is not a file in this repository. It is served by a Cloudflare Worker named `agency-store` at

```
https://store.agency.agency/index.json
```

agency ships that address and reads it. The Worker keeps two documents and nothing else, in a Workers KV namespace
named `agency-store`:

| document | what it is |
|---|---|
| `index.json` | the index agency reads |
| `sources.txt` | the approved third-party repositories: one repository address per line |

Nothing in the repository names a plugin. A plugin is listed because of what its own repository says, or because the
list of approved repositories names it, and a publish run turns both into the index.

Three programs and one workflow take part:

| | |
|---|---|
| the service | `services/store`: serves the two documents, and accepts a new one only with the secret |
| the publisher | `scripts/store-publish`: finds the plugins, makes the index, writes it to the service |
| the workflow | `.github/workflows/store-index.yml`: runs the publisher every hour, and on request |
| the one command | `scripts/store-approve`: approves or removes a third-party repository |

## How a first-party plugin gets listed

First-party means the repository is in the GitHub organisation `agency-agency`. Make a repository qualify:

1. It is public and not archived. The publisher lists the organisation's public repositories and passes over any it
   names as private, archived or disabled.
2. It has a version tag `vX.Y.Z` or `X.Y.Z`, and the `package.json` at the newest such tag declares `agency.bundle`
   (what a plugin repository holds is in [store.md](store.md#what-a-plugin-repository-must-contain)).
3. That `package.json` does not say `"private": true`.

A repository with no version tag, whose newest tag declares no `agency.bundle`, or that says `"private": true`, is not
a plugin: it is passed over and named in the output of the run (`passed over …`, below). That is not a failure.

The publisher reads the repository with Git and runs none of its code.

A plugin named `@agency-agency/<x>` can also be offered as its built package on npmjs.org: see [The `package` member](#the-package-member).

The plugin is listed at the next run of the workflow, which is at minute 17 of every hour. To have it listed at once,
approve it like a third-party repository (below): the run checks that it qualifies, adds nothing to the approved list,
and publishes.

```sh
scripts/store-approve agency-agency/REPO
```

Or run the workflow with no input, which publishes without checking one repository first:

```sh
gh workflow run store-index.yml --repo agency-agency/agency
gh run list --workflow store-index.yml --repo agency-agency/agency --limit 1
gh run watch --repo agency-agency/agency <run id>
```

`gh` must be signed in with a token that may run workflows. The workflow file is read from the default branch, so this
works once the file is there.

A plugin leaves the index at a later run when its repository is made private or archived, when the newest version tag
no longer declares `agency.bundle`, or when its `package.json` says `"private": true`. A listed version stays what it
was until a newer tag replaces it.

## How a third-party plugin gets listed

A third-party repository is listed only when it is on the approved list. One command adds a repository and publishes:

```sh
scripts/store-approve OWNER/REPO
```

`OWNER/REPO` is a GitHub repository; an `https://` address of another host works too. The command starts the workflow
through `gh`, so the publish secret stays in GitHub and is not needed on your machine. It prints:

```
store-approve: started store-index.yml with approve=OWNER/REPO
store-approve: watch it with: gh run list --workflow store-index.yml --repo agency-agency/agency --limit 1
store-approve: then: gh run watch --repo agency-agency/agency <run id>
store-approve: a refusal is the run ending red; the approved list is then unchanged
```

The run checks the repository first and changes nothing if it does not qualify. The repository must be public, have a
version tag, and declare `agency.bundle` at its newest version tag without `"private": true`, exactly as above, and an
index made of it alone must pass the rules of the curated store
([store.md](store.md#the-rules-agencys-index-must-pass); a cover without its alt text, say). The words of a refusal, as
the run prints them:

```
store-index: refused https://github.com/agency-agency/agency: it has no version tag (push vX.Y.Z or X.Y.Z on the commit to list); the approved list is unchanged
store-index: refused https://github.com/agency-agency/factory-floor: the repository does not exist, or it is private; the approved list is unchanged
store-index: refused: acme/widget@v1: a source is a repository, not a ref; agency lists its newest version tag; the approved list is unchanged
store-index: agency-widget: image-shape: agency.cover (cover.png) needs an alt text
store-index: refused https://github.com/acme/widget: it breaks the rules of the curated store above; the approved list is unchanged
```

and the run ends red. A repository that qualifies is added to `sources.txt`, and the run goes on to publish:

```
store-index: https://github.com/acme/widget qualifies (v1.0.0)
store-index: approved https://github.com/acme/widget
```

Approving a repository that is in `agency-agency` adds nothing to the list, since the scan lists it already, and
publishes at once (`… belongs to agency-agency: the scan lists it, so it is not added to the approved list; publishing
now`). Approving one that is already approved says `… is already approved` and publishes.

To take a repository off the list:

```sh
scripts/store-approve --remove OWNER/REPO
```

It takes the line out of `sources.txt` and publishes, so the plugin is gone from the index when the run ends. A
repository that is not on the list ends the run red with `… is not on the approved list; nothing is changed`.

What approval means: the plugin is listed, so agency installs it in one step like any listed plugin, and when the plugin
declares a `prepare` script, that build runs with the install, with no second approval from the person installing (see
[store.md](store.md#a-plugin-that-builds-at-install)). Approve a repository only when you trust its code and its
maintainers at every version tag they push: the index lists the newest tag at each run.

The same two operations run on any machine that has the secret, without the workflow:

```sh
STORE_PUBLISH_SECRET=<the secret> scripts/store-publish --approve OWNER/REPO
STORE_PUBLISH_SECRET=<the secret> scripts/store-publish --remove OWNER/REPO
```

## The `package` member

A version of agency's index may carry `"package": {"type": "npm", "integrity": "sha512-<86 base64 characters>=="}` beside its `source`. It says that the built package `<plugin name>@<version>` is on the npm registry, with that integrity (the registry's `dist.integrity`), so that `agency plugin_market.install <name>` and `agency install_bundle <name>` install the package in one step instead of building the repository at install. The version's `source` stays its Git repository and commit. The member never names a registry: the package is fetched from the registry pnpm's configuration names. How agency uses it, and the two paths for one plugin, is in [store.md](store.md#two-ways-to-install-one-plugin).

### How a scanned entry gets it

The publisher adds it after the generator has made the index and before the index is checked, so `scripts/store-publish` (the dry run and the workflow) has it with no flag. For each entry whose Git source is a repository of `agency-agency` and whose name is `@agency-agency/<x>`, it reads that name's document from the registry once (`https://registry.npmjs.org/`; the address is an option of the library for tests, with no environment variable and no flag). For each version the entry lists, `package` is written when the registry holds exactly that version and it passes the checks in [store.md](store.md#offering-the-built-package-the-quick-path): not deprecated, not private, declares `agency.bundle`, has a publish time, no `engines.agency`, no `@agency-agency/*` peer other than `*`, no `preinstall`, `install` or `postinstall` script, a `sha512-` integrity, a tarball that matches that integrity and names that name and version, and holds the file `main` or `exports["."]` names. The checks that read a manifest run on the registry document and again on the tarball's own `package.json`. There is no minimum age.

An approved third-party repository never gets the member, nor does a repository whose plugin is unscoped or in another scope, and the publisher asks the registry nothing about them. Each run decides again from what the registry holds, so a version that is later deprecated, or no longer served, is listed without the member at the next run.

### What stops a run, and what only leaves the member off

A version that fails a check gets no `package` and is named; the run does not end red:

```
store-index: listed @agency-agency/my-plugin 1.2.0 without its registry form: it declares postinstall: an install script is not run for a listed package
store-index: listed @agency-agency/my-plugin 1.3.0 without its registry form: the registry has no version 1.3.0
store-index: listed @agency-agency/other 1.0.0 without its registry form: the registry has no package @agency-agency/other
```

The reasons the publisher prints after `without its registry form: ` are `the registry has no package <name>`; `the registry has no version <v>`; `it is deprecated`, `it is private`, `it declares no agency.bundle`, `it declares engines.agency (…)`, `it has a peer dependency on <p>@<r>: only "*" is allowed on an agency package`, `it declares <scripts>: an install script is not run for a listed package`, joined with `; `; `the registry gives it no publish time`; `its registry integrity is not a sha512- value`; the generator's own words for a tarball that does not match its integrity or does not name that name and version; `its tarball's package.json: <reasons>`; and `its tarball holds no file for <path> (main), so it would install and not start`. A version that gets the member prints `store-index: listed <name> <version> with its registry form (sha512-…)`.

A registry that could not be read stops the run, as an unreadable repository does, and nothing is published:

```
store-index: @agency-agency/my-plugin: read: the registry https://registry.npmjs.org/ could not be read: <why>
store-index: the index could not be made, so nothing is published and the current index stays
```

and the run exits 3. A registry that answers 404 for the package name is not an unreadable registry: the package is not published yet, so the versions are named and listed without the member. A tarball answered 404 is an answer about that version, so it is named. The network failing, a deadline, a 5xx, 429, 408, 401 or 403 answer, or a document that is not JSON stops the run.

A `package` member that breaks a rule fails the build like any rule of the curated store, one line each, `store-index: <entry>: package: version <v>: <words>`: the member on a version of a repository that is not `agency-agency`'s, on a plugin not named `@agency-agency/<x>`, with a `type` other than `"npm"`, with an integrity that is not a SHA-512 value, or with any other member (a `registry`, for one).

### Two rules about names

- `scope-owner`: a plugin named `@agency-agency/<x>` must come from a repository of `agency-agency`; a plugin cannot call itself first-party. A third-party repository that names itself so is left out of the index when approved already (`LEFT OUT approved <source>: it breaks a rule of the curated store: scope-owner: …`, the rest is published, the run ends red), and `scripts/store-approve` refuses it, changing nothing: `store-index: <name>: scope-owner: the name is in the @agency-agency/ scope, which only repositories of agency-agency may use (a plugin cannot call itself first-party), and it comes from <owner>`, then `store-index: refused <source>: it breaks the rules of the curated store above; the approved list is unchanged`.
- `duplicate-name`: one package name is one repository. When two sources list the same name, the first source in order keeps it: the organisation's repositories in the order GitHub lists them, then the approved list in the order of `sources.txt`. An approved repository that repeats a name is left out and named (`LEFT OUT approved <source>: it breaks a rule of the curated store: duplicate-name: its package is named <name>, which <first source> already lists: one name is one repository, and the first source the index reads keeps it (the organisation's repositories, then the approved list in order)`), the rest is published and the run ends red. Two repositories of the organisation with one name stop the run, exit 3, nothing published.

## What a publish run does

`scripts/store-publish --publish` is what the workflow's hourly run does. In order:

1. It reads the approved list from the service (`GET /sources.txt`).
2. It lists the public repositories of `agency-agency` through GitHub's API (one request per hundred repositories),
   and judges each as above: listed or passed over.
3. It judges each approved repository the same way. For one on github.com it asks GitHub's API first whether the
   repository is gone or private.
4. If every repository was read, it makes the index from the repositories that qualify with DSH's own generator and
   agency's rules for the curated store ([store.md](store.md#the-rules-agencys-index-must-pass)).
5. It asks the npm registry for the built package of each plugin named `@agency-agency/<x>` of an organisation repository and adds `package` to the versions that qualify ([The `package` member](#the-package-member)).
6. It writes the index to the service (`PUT /index.json`). When the service already holds an index that is the same
   JSON, it sends back the bytes the service holds instead, which the service answers with `"changed":false` and writes
   nothing for. An hourly run of an unchanged store therefore keeps no extra copy, and still shows each hour that the
   service takes the secret: a wrong one ends the run red (exit 4) even when nothing changed.

The run prints one line for each repository, then what it did. This is a run against the organisation as it is, with a
local service:

```
store-index: passed over https://github.com/agency-agency/imagine: v0.2.0: its package.json says "private": true
store-index: passed over https://github.com/agency-agency/agency: it has no version tag (push vX.Y.Z or X.Y.Z on the commit to list)
store-index: listed https://github.com/agency-agency/example-plugin (v1.0.0)
…
store-index: published the index of 1 source(s) to http://127.0.0.1:39933/index.json
```

(the dots stand for the generator's own two lines, which print its command and `wrote <file>: 1 plugin(s), 0 failed
source(s)`). When the service already has the same index: `store-index: the service already has this index; nothing to
publish`.

### When it refuses, and what stays

The publisher keeps two kinds of failure apart.

**A definite answer about an approved repository** (it is gone or private, has no version tag, its newest tag declares
no `agency.bundle`, it says `"private": true`, it is a DSH plugin that declares `dsh.bundle` and no `agency.bundle`, or
its newest tag breaks a rule of the curated store) leaves that repository out. The run names it, publishes the rest and
ends red, so you see it:

```
store-index: LEFT OUT approved https://github.com/acme/widget: it has no version tag (push vX.Y.Z or X.Y.Z on the commit to list)
store-index: LEFT OUT approved https://github.com/acme/widget: it breaks a rule of the curated store: no-engines: version 1.1.0 declares engines (…)
```

The repository stays on the approved list. When it qualifies again, the next run lists it again.

**A repository that could not be read** (no network, GitHub's rate limit, a Git failure on a repository GitHub says
exists, a repository on another host that does not answer, or a deadline) stops the run before anything is written.
The index the service holds stays as it was:

```
store-index: could not read https://github.com/acme/widget: git ls-remote failed: fatal: … does not appear to be a git repository
store-index: a source could not be read, so nothing is published and the current index stays
```

A source that is out of reach for an hour therefore never removes a plugin from the index.

Other refusals publish nothing and leave the current index:

- The organisation scan lists no plugin and no approved repository qualifies: a scan that finds nothing is taken for a
  failed one (`no source lists, which is not a state to publish …`).
- The generator fails, a repository of `agency-agency` breaks a rule of the curated store, or a repository could not
  be read while the index was made: each problem prints as `store-index: <entry>: <rule>: <message>`, then `the index
  could not be made, so nothing is published and the current index stays`.
- The service refuses the document (a wrong secret, a document that is not valid) or cannot be reached: the current
  index stays, and the run ends 4:
  `store-index: the service did not take the index: PUT /index.json answered HTTP 401: unauthorized; the current index stays`.
  With no `STORE_PUBLISH_SECRET` in the environment the run stops first:
  `store-index: STORE_PUBLISH_SECRET is not set; nothing is published`.
- A plugin's icon too large to be inline is left out of the index, named in the output, because the service serves no
  icon files.

Exit codes of `scripts/store-publish`, which the workflow turns into a green or red run:

| code | meaning |
|---|---|
| 0 | done: published, or nothing to change |
| 1 | published, and a repository was left out; or an approval was refused; or a removal found nothing to remove |
| 2 | usage |
| 3 | nothing published: a repository could not be read, or the index could not be made |
| 4 | the service refused the write or could not be reached, or `STORE_PUBLISH_SECRET` is not set |

### The workflow

`.github/workflows/store-index.yml` runs on the schedule `17 * * * *` and on `workflow_dispatch` with two optional
inputs, `approve` and `remove`, each one repository address. Giving both is an error (exit 2). It runs on
`ubuntu-24.04`, with `permissions: contents: read`, one run at a time (a run is never cancelled half way through a
write), and has no `pull_request` trigger, so nothing a pull request carries runs with the secret. The job names the
GitHub environment `store-publish` (`environment: store-publish`), and the one credential is that environment's secret
`STORE_PUBLISH_SECRET`; the environment allows deployments from the default branch only, so a run of any other branch
does not get it ([The secret](#the-secret)). The job's own `GITHUB_TOKEN` only reads GitHub's API, and neither the
token nor the secret is handed to the generator. The inputs reach the script as environment variables, never spliced
into the shell.

GitHub turns off a public repository's scheduled workflows after 60 days with no activity in the repository. The index
the service holds then stays as it was, and a new version tag is not listed until the workflow
is turned on again (the repository's Actions page, or `gh workflow enable store-index.yml --repo agency-agency/agency`)
or run by hand.

### The settings of the publisher

| variable | meaning |
|---|---|
| `STORE_PUBLISH_SECRET` | the write secret. Needed for `--publish`, `--approve` and `--remove`; not for `--dry-run` |
| `AGENCY_STORE_URL` | the service's address, default `https://store.agency.agency`. `https`, or `http` for a loopback address; no credentials in it |
| `GITHUB_TOKEN` | optional. Raises GitHub's rate limit for the API reads. Never given to Git or to the generator |
| `GITHUB_API_URL` | GitHub's API address, default `https://api.github.com` (a runner sets it) |

`scripts/store-publish --dry-run [--out FILE]` does steps 1 to 4 and prints what it would publish, writes nothing to the
service, and needs no secret; `--out FILE` also writes the index to `FILE`. The publisher needs the repository's
workspace installed (`scripts/with-node pnpm install --frozen-lockfile`), since the generator is a package of it.

## The service

`services/store` is a Cloudflare Worker, written to be only an object store. Its routes:

| route | answer |
|---|---|
| `GET /index.json` | the current index. `application/json`, `cache-control: public, max-age=300`. Before the first publish: 404 `{"error":"not_found"}`, which agency reads as "the index answered HTTP 404" and treats as an unreachable index |
| `GET /sources.txt` | the approved list, `text/plain`, `cache-control: no-store`. Empty before the first write |
| `PUT /index.json`, `PUT /sources.txt` | with `Authorization: Bearer <STORE_PUBLISH_SECRET>`. The body is the document's exact bytes |
| `GET /v1/health` | `{"ok":true,"version":"0.1.0"}` |

There is no other route, no page and no icon files. A document that is not valid is refused and changes nothing: the
index must pass the lifted validator of DSH's index format (`$.format must be 1`, and so on), and the list must be
repository addresses, one per line (a package name is refused: `a package name, not a repository address`, and so is a
line with a space in it). A document
over 25 MiB, Workers KV's largest value, is refused. The wrong or missing secret is 401. A Worker with no secret, or one
shorter than 32 characters, refuses every write with 503 `not_configured` and goes on serving reads.

An accepted write answers `{"ok":true,"document":"index.json","changed":true,"kept":"<key>","sha256":"<hex>","bytes":<n>}`.
The publisher confirms a write by that `sha256`, not by reading the document back: Workers KV is eventually consistent,
so another location can answer the previous document for up to a minute, and the index is cached for five minutes.
Two writes of one document within a second can answer 503 `storage_unavailable`.

Every refusal is `{"error":"<code>"}` JSON with `invalid_request` carrying a `reason`; the full list is in the
[service's README](../services/store/README.md#routes).

### Nothing is deleted

Every accepted document is kept under its own key, and the service never deletes or overwrites a kept copy. The current
document is a pointer to one.

| key | value |
|---|---|
| `kept/index.json/<time>/<sha256>`, `kept/sources.txt/<time>/<sha256>` | an accepted document, its exact bytes. `<time>` is when it was accepted, ISO 8601 UTC |
| `current/index.json`, `current/sources.txt` | the key of the current one |

#### Putting back a kept version

From `services/store`, signed in to wrangler (or with `CLOUDFLARE_API_TOKEN` set):

```sh
pnpm exec wrangler kv key list --binding STORE --config wrangler.live.toml --remote --prefix kept/sources.txt/
pnpm exec wrangler kv key get current/sources.txt --binding STORE --config wrangler.live.toml --remote
pnpm exec wrangler kv key get 'kept/sources.txt/<time>/<sha256>' --binding STORE --config wrangler.live.toml --remote
pnpm exec wrangler kv key put current/sources.txt 'kept/sources.txt/<time>/<sha256>' --binding STORE --config wrangler.live.toml --remote
```

The first lists the kept copies of the approved list, in time order. The second prints the key `current` points at. The
third prints a kept copy. The last points `current` at that copy: nothing is copied and nothing is deleted. The same
works for `index.json`, which the next publish replaces. Against a local Worker's storage, the same commands with
`--config wrangler.toml --local --persist-to <state folder>/bindings` in place of `--config wrangler.live.toml --remote`
print, for a list written twice:

```
[
  { "name": "kept/sources.txt/2026-12-02T09:27:58.783Z/494616f9…" },
  { "name": "kept/sources.txt/2026-12-02T09:28:00.803Z/21ac5b35…" }
]
```

## The secret

The secret is named `STORE_PUBLISH_SECRET`, at least 32 characters. The same value is kept in two places:

- the Worker's secret `STORE_PUBLISH_SECRET`, which the Worker compares in constant time and never prints or logs;
- the secret `STORE_PUBLISH_SECRET` of the GitHub environment `store-publish` of `agency-agency/agency`, which the workflow sends.

The secret belongs to the environment, not to the repository. Anyone with write access to the repository can push a
branch and start the workflow from it (`workflow_dispatch` runs the file of the branch it is started on), so a
repository secret is readable by that branch's version of the file. The environment `store-publish` has a deployment branch rule that allows
`main` only, which is the repository's default branch; the job of the workflow names the environment, and only a run of
a branch the rule allows may deploy to it and read its secret. GitHub reads an environment secret when a job that names
the environment starts, and if a repository secret and an environment secret have one name, the environment's wins.
Only a repository admin configures an environment.

### Creating the environment and its branch rule

From any machine where `gh` is signed in as a repository admin (the `repo` scope is enough for a classic token; a
fine-grained one needs the "Administration" repository permission, write). The first command creates the environment
`store-publish` (it is also created, with no rule and no secret, by the first run of a job that names it) and sets that
only branches matching a name pattern may deploy to it; the second adds the pattern `main`:

```sh
gh api --method PUT repos/agency-agency/agency/environments/store-publish --input - <<< '{"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}'
gh api --method POST repos/agency-agency/agency/environments/store-publish/deployment-branch-policies -f name=main -f type=branch
```

Read them back (these change nothing):

```sh
gh api repos/agency-agency/agency/environments/store-publish --jq .deployment_branch_policy     # {"custom_branch_policies":true,"protected_branches":false}
gh api repos/agency-agency/agency/environments/store-publish/deployment-branch-policies --jq '.branch_policies[].name'   # main
```

`protected_branches` and `custom_branch_policies` must differ; GitHub answers 422 when they are equal, and answers 404 to
the second command until the first has set `custom_branch_policies` to true. A pattern is a Ruby `File.fnmatch` pattern
and `main` matches the branch of that name only. The name must be the default branch's.

### Moving the secret from the repository to the environment

The repository's secret `STORE_PUBLISH_SECRET` cannot be read back, from GitHub or from the Worker. If the value is
still in a file readable by you alone, set it on the environment from that file, and run the workflow once from `main`:

```sh
gh secret set STORE_PUBLISH_SECRET --env store-publish --repo agency-agency/agency < "$secret_file"
gh secret list --env store-publish --repo agency-agency/agency        # expect STORE_PUBLISH_SECRET
gh workflow run store-index.yml --repo agency-agency/agency --ref main
gh run list --workflow store-index.yml --repo agency-agency/agency --limit 1
gh run watch --repo agency-agency/agency <run id>                     # expect the run to end green
```

When that run is green, the environment's secret is the one that was sent. Then take the repository's secret away, so
that no branch can read it:

```sh
gh secret delete STORE_PUBLISH_SECRET --repo agency-agency/agency
gh secret list --repo agency-agency/agency                            # expect nothing
```

If the value is not held anywhere, make a new one and set it in both places, as in the next section: that is the same
step, and the run that follows shows that the Worker and the environment agree.

### Changing the secret

Make a new value and set it in both places, from `services/store`, with a Cloudflare API token in
`CLOUDFLARE_API_TOKEN`. The value goes from a file readable by you alone and is never printed or given as an argument:

```sh
umask 077
secret_file=$(mktemp)
openssl rand -hex 32 | tr -d '\n' > "$secret_file"
pnpm exec wrangler secret put STORE_PUBLISH_SECRET --config wrangler.live.toml < "$secret_file"
gh secret set STORE_PUBLISH_SECRET --env store-publish --repo agency-agency/agency < "$secret_file"
rm -f "$secret_file"
```

A publish that runs between the two commands is refused with 401 and changes nothing. A machine that publishes by hand
(`scripts/store-publish` with the secret in its environment) needs the new value too.

## Deploying the Worker

The live description is `services/store/wrangler.live.toml`: the Worker `agency-store` on the custom domain
`store.agency.agency`, the KV namespace `agency-store` (id `7e16053066c14d3297e6cb5c1801037d`, an identifier and not a
secret), observability on, workers.dev and preview URLs off.

From `services/store`, with Node 24.9 or newer, pnpm, and `CLOUDFLARE_API_TOKEN` set. Create the environment and its
branch rule first ([The secret](#creating-the-environment-and-its-branch-rule)). The first deploy carries the secret
with it, since wrangler refuses to deploy a new Worker whose required secret is not set:

```sh
pnpm install --frozen-lockfile
pnpm run ci
umask 077
secret_file=$(mktemp)
secrets_json=$(mktemp)
openssl rand -hex 32 | tr -d '\n' > "$secret_file"
printf '{"STORE_PUBLISH_SECRET":"%s"}\n' "$(cat "$secret_file")" > "$secrets_json"
pnpm exec wrangler deploy --config wrangler.live.toml --secrets-file "$secrets_json"
gh secret set STORE_PUBLISH_SECRET --env store-publish --repo agency-agency/agency < "$secret_file"
rm -f "$secret_file" "$secrets_json"
pnpm exec wrangler secret list --config wrangler.live.toml        # expect STORE_PUBLISH_SECRET
curl -fsS https://store.agency.agency/v1/health                   # expect {"ok":true,"version":"0.1.0"}
curl -sS -o /dev/null -w '%{http_code}\n' https://store.agency.agency/index.json          # expect 404 until the first publish
curl -sS -o /dev/null -w '%{http_code}\n' -X PUT https://store.agency.agency/index.json   # expect 401 (503: the secret is not set)
```

then the first publish, which writes the index:

```sh
gh workflow run store-index.yml --repo agency-agency/agency
```

After it, `curl https://store.agency.agency/index.json` answers the index. A later deploy is
`pnpm exec wrangler deploy --config wrangler.live.toml`: it replaces the Worker's code, bindings, routes and settings
with the file's, and its secret stays.

## Running all of it on one machine

Nothing here touches Cloudflare or GitHub's secrets. From a checkout, with the workspace and the service installed:

```sh
scripts/with-node pnpm install --frozen-lockfile
scripts/with-node pnpm install --frozen-lockfile --dir services/store
scripts/with-node pnpm run build
```

Start the Worker on loopback with a local KV. It prints one JSON line on standard output once it answers:

```sh
export STORE_PUBLISH_SECRET=<at least 32 characters>
scripts/with-node pnpm -s --dir services/store dev > worker.out &
cat worker.out        # {"url":"http://127.0.0.1:<port>","state":"…","publish":"ready"}
URL=$(sed -n 's/.*"url":"\([^"]*\)".*/\1/p' worker.out | head -1)
```

`PORT` picks a port (the default takes a free one), `STORE_STATE_DIR` where the KV is kept, and SIGTERM stops it.
Before the first publish:

```sh
curl -i $URL/v1/health        # 200 {"ok":true,"version":"0.1.0"}
curl -i $URL/index.json       # 404 {"error":"not_found"}
curl -i $URL/sources.txt      # 200, an empty body
```

Make the index without writing it, then publish it. The scan reads the real organisation (leave `GITHUB_TOKEN` unset, or
set it to read more than GitHub's unauthenticated limit allows):

```sh
AGENCY_STORE_URL=$URL scripts/store-publish --dry-run --out index.json
AGENCY_STORE_URL=$URL scripts/store-publish --publish
curl -i $URL/index.json       # 200, cache-control: public, max-age=300, an etag
```

A second `--publish` says `store-index: the service already has this index; nothing to publish`. The service refuses
what is not valid:

```sh
curl -i -X PUT --data '{}' $URL/index.json                                   # 401 {"error":"unauthorized"}
curl -i -X PUT -H "authorization: Bearer $STORE_PUBLISH_SECRET" --data '{"format":2}' $URL/index.json
                                                                             # 400 {"error":"invalid_request","reason":"$.format must be 1"}
curl -i -X PUT -H "authorization: Bearer $STORE_PUBLISH_SECRET" --data 'some-package-name' $URL/sources.txt
                                                                             # 400 … "line 1: a package name, not a repository address: some-package-name"
```

Approve and remove work against the local service, with `AGENCY_STORE_URL` and the secret in the environment:

```sh
AGENCY_STORE_URL=$URL scripts/store-publish --approve OWNER/REPO      # a public repository that qualifies
curl $URL/sources.txt                                                 # https://github.com/OWNER/REPO
AGENCY_STORE_URL=$URL scripts/store-publish --remove OWNER/REPO
```

Point an agency at it, by setting `AGENCY_INDEX_URL` in the environment of the core before it starts (`http` is accepted
for a loopback address only), using the launcher as the [README](../README.md#build-from-a-checkout) builds it:

```sh
export AGENCY_INDEX_URL=$URL/index.json
alias agency="$PWD/scripts/with-node node --expose-internals $PWD/apps/cli/lib/bin.js"
agency &                                              # the core
agency plugin_market.list_plugins                     # lists agency-example-plugin, labelled first-party
agency plugin_market.install agency-example-plugin    # "changed": true, "application": "applied"
```

The tests that start the Worker are `pnpm --dir services/store run ci` (typecheck, the Worker under workerd, the
configuration checks and a dry run of the live bundle) and the runtime suite
`packages/agency/bundle/tests/chain/line-13-index.expected.e2e.ts`, run by `./check-runtime`.

## Pointing agency at another index

The environment variable `AGENCY_INDEX_URL`, set where the core starts, replaces the address for that core. A fork that
serves its own index changes the constant `AGENCY_INDEX_URL` in `packages/agency/repo-facts/src/agency-index.ts` and the
matching line of `packages/agency/bundle/cordis.patch.yml`. Both are described in
[store.md](store.md#where-the-index-is).

An agency built before the index moved to this address reads the old one,
`https://raw.githubusercontent.com/agency-agency/agency/main/store/index.json`, finds nothing there, and counts every
plugin as third-party until it is rebuilt with the new address.

## What does not exist

- A submission flow. A person cannot submit a plugin: someone who can run `scripts/store-approve` adds it, after
  reading the repository.
- A frontend. The service has no page, and the index is the document a frontend would read.
- Icon files. The index carries icons inline (`data:` addresses) or not at all.
- A deletion in the service. A document is replaced by a newer one, never removed; a kept copy can be made current again.
- Registry-published plugins as index sources, and release tarballs. A listed plugin is a Git repository at a version
  tag; a plugin whose code is built builds at install ([store.md](store.md#a-plugin-that-builds-at-install)). The
  registry enters the index only as the `package` member of a version of such a repository ([The `package` member](#the-package-member)).
