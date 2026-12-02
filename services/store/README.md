<!-- Donor: services/accounts/packages/variant-cloudflare/README.md and services/accounts/README.md (this repository, at
     d531ba1): what the folder is, how to run and check it locally, and the deploy commands in order. -->
# Store service

agency's index, served from Cloudflare: the Worker `agency-store` at `https://store.agency.agency`, with the Workers KV
namespace `agency-store`. It holds two documents and nothing more, `index.json` (the index agency reads) and
`sources.txt` (the approved third-party repositories). How the index is made, published and approved, and how agency
reads it, is in [docs/store-index.md](../../docs/store-index.md).

Nothing in the service decides what is listed. The publisher, `scripts/store-publish`, makes the index from the
repositories of the `agency-agency` organisation and the approved list (and, for a plugin named `@agency-agency/<x>`, adds
the `package` member of each version the npm registry holds, [docs/store-index.md](../../docs/store-index.md#the-package-member)),
and writes both documents here with the secret;
`.github/workflows/store-index.yml` runs it every hour and on request, and `scripts/store-approve` changes the approved
list through that workflow (docs/store-index.md, "How a first-party plugin gets listed" and "How a third-party plugin
gets listed").

Like `services/accounts`, it sits beside the core and not in it: nothing under `packages/` or `apps/` imports it, the
Nix package does not include it, and it is its own pnpm workspace with its own lockfile. It imports two lifted files
from the repository unchanged: the index validator (`packages/util/plugin-market-index/src/index.ts`) and the
generator's reading of a source list (`apps/plugin-market-generator/src/sources.ts`). `wrangler.toml`,
`wrangler.live.toml`, `vitest.config.ts` and `tsconfig.json` point their own imports at this package's `semver` and at
the validator's source, so this folder needs no install or build of the root workspace.

## Routes

| route | answer |
|---|---|
| `GET /index.json` | the current index, `application/json`, `cache-control: public, max-age=300`, `etag` its SHA-256. Before the first publish: 404 `{"error":"not_found"}`. |
| `GET /sources.txt` | the current list, `text/plain; charset=utf-8`, `cache-control: no-store`. Before the first write: empty. |
| `PUT /index.json`, `PUT /sources.txt` | with `Authorization: Bearer <STORE_PUBLISH_SECRET>` only. A document that is not valid is refused and nothing changes. |
| `GET /v1/health` | `{"ok":true,"version":"0.1.0"}`. |

The service stores the index as it is given and checks it with the lifted validator of DSH's index format, which ignores members it
does not define, so the `package` member of a version passes through a PUT and comes back from a GET unchanged; the service neither reads
nor checks it.

No other route, no page. Every refusal is JSON, `{"error":"<code>"}`:

| status | `error` | when |
|---|---|---|
| 401 | `unauthorized` | a PUT without the bearer, or with another one (`www-authenticate: Bearer`) |
| 503 | `not_configured` | a PUT while the Worker has no `STORE_PUBLISH_SECRET` of at least 32 characters |
| 413 | `payload_too_large` | a document over 25 MiB, Workers KV's largest value (`"limit":"bytes","max":26214400`) |
| 400 | `invalid_request` | not UTF-8; for the index, not JSON or not a format-1 index; for the list, a line that is not a repository address. `reason` says which, in the validator's words |
| 503 | `storage_unavailable` | Workers KV failed; the current document stays current |
| 405 | `method_not_allowed` | another method on one of the four paths (`allow` names them) |
| 404 | `not_found` | any other path |

An accepted PUT answers 200 `{"ok":true,"document":"index.json","changed":true,"kept":"<key>","sha256":"<hex>","bytes":<n>}`;
a document byte-equal to the current one answers `"changed":false` and writes nothing.

### What is kept

Every accepted document is kept under its own key and never deleted or overwritten by the service; the current one is
a pointer.

| key | value |
|---|---|
| `kept/index.json/<time>/<sha256>` | an accepted index, its exact bytes. `<time>` is when it was accepted, ISO 8601 UTC with milliseconds, so a listing is in time order |
| `kept/sources.txt/<time>/<sha256>` | an accepted list |
| `current/index.json`, `current/sources.txt` | the key of the current one |

To read a kept version back and put it back, from this folder, signed in to wrangler (or with `CLOUDFLARE_API_TOKEN`):

```sh
pnpm exec wrangler kv key list --binding STORE --config wrangler.live.toml --remote --prefix kept/sources.txt/
pnpm exec wrangler kv key get current/sources.txt --binding STORE --config wrangler.live.toml --remote
pnpm exec wrangler kv key get 'kept/sources.txt/<time>/<sha256>' --binding STORE --config wrangler.live.toml --remote
pnpm exec wrangler kv key put current/sources.txt 'kept/sources.txt/<time>/<sha256>' --binding STORE --config wrangler.live.toml --remote
```

The last command points `current` at the kept copy: nothing is copied and nothing is deleted. The same works for
`index.json`, which the next publish replaces anyway. Workers KV is eventually consistent: another location can answer
the previous document for up to a minute.

## Locally

From this folder, with Node 24.9 or newer and pnpm (in this repository, `../../scripts/with-node` puts them on the
PATH):

```sh
pnpm install --frozen-lockfile
pnpm run ci            # typecheck, the Worker's tests in workerd, the config checks and a dry run of the live bundle
```

From the repository root the same is `pnpm install --frozen-lockfile --dir services/store` and
`pnpm --dir services/store run ci`. Nothing contacts Cloudflare.

To run the Worker on loopback with a local KV:

```sh
STORE_PUBLISH_SECRET=<at least 32 characters> pnpm dev
```

Once it answers, it prints one JSON line on standard output, `{"url":"http://127.0.0.1:<port>","state":"…","publish":"ready"}`;
wrangler's own output goes to standard error. `PORT` picks the port (0, the default, takes a free one),
`STORE_STATE_DIR` where the KV is kept (default `.work/store-<port>` here). Without `STORE_PUBLISH_SECRET` the Worker
refuses every PUT with 503. The secret goes to wrangler in a 0600 file under the state folder, never in arguments or
output; wrangler's start-up version check and miniflare's fetch of `request.cf` data are off, so it asks nothing of the
network. Stop it with Ctrl-C or SIGTERM. Arguments after `dev` go to `wrangler dev`.

`bash scripts/deploy-dry-run.sh` builds the live Worker as a deploy would, into `.work/live-bundle`, without contacting
Cloudflare.

## Deploy

The live description is `wrangler.live.toml`: the Worker `agency-store` on the custom domain `store.agency.agency`, the
KV namespace `agency-store` (`7e16053066c14d3297e6cb5c1801037d`, an identifier, not a secret), observability on,
workers.dev and Version (preview) URLs off. The one secret is `STORE_PUBLISH_SECRET` (`deploy/secrets.names`), which
the config also requires: a deploy refuses to go out while it is not set on the Worker. The same value is the secret
`STORE_PUBLISH_SECRET` of the GitHub environment `store-publish` of `agency-agency/agency`, which the publish workflow
sends. It is the environment's and not the repository's: the environment allows deployments from `main` only, so a
workflow started from another branch cannot read it. How the environment and its branch rule are created, and the
secret moved or changed, is in [docs/store-index.md](../../docs/store-index.md#the-secret).

With a Cloudflare API token in `CLOUDFLARE_API_TOKEN`, from this folder, and the environment created with its branch rule
(the two `gh api` commands of [docs/store-index.md](../../docs/store-index.md#creating-the-environment-and-its-branch-rule)).
The first deploy carries the secret with it
(wrangler refuses to deploy a new Worker whose required secret is not set, and says to do it this way); the value goes
to the Worker and to the repository from a 0600 file and is never printed or put in an argument:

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

Then the first publish, which writes the index (the service answers 404 on `/index.json` until it has run):

```sh
gh workflow run store-index.yml --repo agency-agency/agency
```

A later deploy is `pnpm exec wrangler deploy --config wrangler.live.toml`: it replaces the Worker's code, bindings,
routes, observability and workers.dev and Version URL settings with this file's, and its secret stays.

To change the secret:

```sh
umask 077
secret_file=$(mktemp)
openssl rand -hex 32 | tr -d '\n' > "$secret_file"
pnpm exec wrangler secret put STORE_PUBLISH_SECRET --config wrangler.live.toml < "$secret_file"
gh secret set STORE_PUBLISH_SECRET --env store-publish --repo agency-agency/agency < "$secret_file"
rm -f "$secret_file"
```

`wrangler secret put` reads the value from standard input when that is not a terminal. A publish that runs between the
two `put`s is refused (401) and changes nothing.
