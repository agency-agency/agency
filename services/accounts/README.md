<!-- Donor: README.md of cordis-accounts@bf7414f, which is not copied: it names machines and internal notes.
     This file is new and describes only what is in this folder. -->
# Account service

The hosted side of agency accounts: sign in with a GitHub or a Google account, devices, sessions and the
account's plugin list. It is a web host, so it lives here beside the core and not in it: nothing under `packages/` or
`apps/` imports it, `scripts/check-boundary` does not scan it, and the Nix package does not include it. It is its
own pnpm workspace with its own lockfile.

Two variants share one app, one domain and one auth configuration:

- `packages/variant-cloudflare`: a Worker with D1 and a Durable Object, `agency-accounts` on
  `https://account.agency.agency`. Its tests run locally (`wrangler dev --local`, workerd and
  `wrangler deploy --dry-run`).
- `packages/variant-self-hosted`: Node 24 with SQLite only, for agency's own end-to-end tests.

The other packages: `contracts` (the wire schemas and fixtures), `domain` (accounts, links, devices, the plugin
list and their store interface), `app` (the HTTP routes),
`auth` (Better Auth options, mock and live providers), `web` (the service pages) and `mock-providers` (local
stand-ins for GitHub, Google and an npm registry). Every package has its own README.

## The gate

From this folder, with Node 24.9 or newer and pnpm:

```sh
pnpm install --frozen-lockfile
pnpm run ci
```

`pnpm run ci` runs `tools/ci/check.sh`: the Node version check, `tools/ci/hygiene.sh` (no committed secrets, no
real sign-in endpoints, no real e-mail addresses), then typecheck, build and test in every package.

## Deploying

Nothing here deploys itself, and no file holds an account id or a secret. The Cloudflare description is
`packages/variant-cloudflare/wrangler.live.toml` (the Worker, its custom domain, its D1 database); the secret
names are in `packages/variant-cloudflare/deploy/secrets.names` and the GitHub App manifest is
`packages/variant-cloudflare/deploy/github-app.json`. Applying the migrations and deploying are the operator's:
the commands are in `packages/variant-cloudflare/README.md`, "Deploy".

## Licence

MIT, the `LICENSE` at the root of the repository. The files adapted from Brave keep their MPL-2.0 headers: see
`NOTICES.md` and `LICENSES/`.
