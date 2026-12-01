<!-- Donor: README.md of cordis-accounts@bf7414f, which is not copied: it names machines and internal notes.
     This file is new and describes only what is in this folder. -->
# Account service

The hosted side of agency accounts: sign in with a GitHub account, devices, sessions, and the service features
the client uses. It is a web host, so it lives here beside the core and not in it: nothing under `packages/` or
`apps/` imports it, `scripts/check-boundary` does not scan it, and the Nix package does not include it. It is its
own pnpm workspace with its own lockfile.

Two variants share one app, one domain and one auth configuration:

- `packages/variant-cloudflare`: a Worker with D1, R2 and a Durable Object. Written for Cloudflare. It has run
  only locally (`wrangler dev --local`, tests in workerd and `wrangler deploy --dry-run`).
- `packages/variant-self-hosted`: Node 24 with SQLite, PGlite or PostgreSQL, and a Dockerfile and Compose file.

The other packages: `contracts` (the wire schemas and fixtures), `core` (profile tree validation, capture and
restore), `domain` (accounts, links, devices, snapshots and their store interface), `app` (the HTTP routes),
`auth` (Better Auth options, mock and live providers), `web` (the service pages) and `mock-providers` (local
stand-ins for GitHub, Google and an npm registry). Every package has its own README.

## The gate

From this folder, with Node 24.9 or newer and pnpm:

```sh
pnpm install --frozen-lockfile
pnpm run ci
```

`pnpm run ci` runs `tools/ci/check.sh`: the Node version check, `tools/ci/hygiene.sh` (no committed secrets, no
real sign-in endpoints, no real e-mail addresses), then typecheck, build and test in every package. The
PostgreSQL qualification is separate: `pnpm --filter @cordis-accounts/variant-self-hosted test:postgres`, with
PostgreSQL 17 on PATH.

## Deploying

Nothing here deploys itself, and no file holds a real host name, account id or secret. The Cloudflare
description is `packages/variant-cloudflare/wrangler.live.toml`, with placeholders (`accounts.example.com`, an
all-zero database id); the secret names are in `packages/variant-cloudflare/deploy/secrets.names`. Registering
the GitHub App, creating the database and the bucket, setting the secrets and deploying are the operator's.

## Licence

MIT, the `LICENSE` at the root of the repository. The files adapted from Brave keep their MPL-2.0 headers: see
`NOTICES.md` and `LICENSES/`.
