# Cloudflare variant (local mock mode)

From the service root (`services/accounts`), after the frozen workspace install, start the faithful mock providers,
apply the local D1 migrations, and run the Worker on loopback with one command:

```sh
CA_PROVIDERS=mock pnpm --filter @cordis-accounts/variant-cloudflare dev
```

The service is `http://127.0.0.1:8787`. `GET /v1/health` is the readiness check: once it answers, the launcher
prints one JSON line on standard output (`variant`, `mode`, `url`, `database`, `state`, `google`, `github`);
wrangler's own output goes to standard error. Wrangler runs with `--local`; D1 and the device poll Durable
Object remain local. Nothing is deployed. Arguments after `dev` go to `wrangler dev`: with `--test-scheduled`,
`GET /__scheduled?cron=0+4+*+*+*` runs the daily clean-up.

This runs the local entry, `wrangler.toml` (`main = "src/dev-worker.ts"`): the Worker of `src/worker.ts` with the
mock providers as well, the mock ones by default. It is never deployed. The live entry, `wrangler.live.toml`
(`main = "src/worker.ts"`), has the live providers only: it answers nothing, pages included, unless
`CA_PROVIDERS` is `live` and every secret of `deploy/secrets.names` is set, and its error names the missing secret.

`PORT` changes the service port; `PORT=0` takes a free loopback port. `CA_STATE_DIR` changes the state directory (relative paths resolve
from this package); the default is `.work/cloudflare-8787` at service root (services/accounts). A generated auth
secret is kept in a mode-0600 `.dev.vars` inside that directory and reused across restarts.
Stop with Ctrl-C; the launcher shuts down its providers too. The defaults for the mock Google and
GitHub ports are 4810 and 4811, overridden by `CA_MOCK_GOOGLE_PORT` and `CA_MOCK_GITHUB_PORT`.
Set both `MOCK_GOOGLE_ISSUER` and `MOCK_GITHUB_URL` to reuse already-running loopback mocks.

Live-mode adapters accept `CA_PROVIDERS=live` (`CA_MODE` is a compatibility alias in the local entry only),
`CA_GOOGLE_CLIENT_ID`, `CA_GOOGLE_CLIENT_SECRET`, `CA_GITHUB_CLIENT_ID`, and
`CA_GITHUB_CLIENT_SECRET`; Google asks for the scopes `openid` and `profile` only. `CA_GITHUB_APP_TYPE=github-app` (default) or `oauth-app` selects the
registered GitHub application type. They are tested with stubs only; this mock launcher refuses
live mode.

Verification commands:

```sh
pnpm --filter @cordis-accounts/variant-cloudflare test
pnpm --filter @cordis-accounts/variant-cloudflare bundle-check   # the local entry
bash packages/variant-cloudflare/scripts/deploy-dry-run.sh        # the live entry, as a deploy builds it
```

The agency proof suites of line 10 run against this Worker with `AGENCY_ACCOUNTS_VARIANT=cloudflare` (see
`packages/agency/bundle/tests/service.ts` at the repository root).

## Deploy

The live description is `wrangler.live.toml`: the Worker `agency-accounts` on the custom domain
`account.agency.agency`, the D1 database `agency-accounts`, observability on, workers.dev and Version (preview) URLs
off. The secrets are the bindings named in `deploy/secrets.names`, which the config also requires: a deploy refuses to
go out while one is not set on the Worker (set one with `pnpm exec wrangler secret put <NAME> --config
wrangler.live.toml`). The GitHub App is registered from `deploy/github-app.json`. With a Cloudflare API token in
`CLOUDFLARE_API_TOKEN`, from this folder, in this order:

```sh
pnpm exec wrangler d1 migrations list agency-accounts --remote --config wrangler.live.toml   # expect 0002_account_sync.sql (and, on a first deploy, 0001_initial.sql) unapplied
pnpm exec wrangler d1 migrations apply agency-accounts --remote --config wrangler.live.toml
pnpm exec wrangler secret list --config wrangler.live.toml                                    # expect the names in deploy/secrets.names
pnpm exec wrangler deploy --config wrangler.live.toml
pnpm exec wrangler d1 migrations list agency-accounts --remote --config wrangler.live.toml   # expect nothing left to apply
curl -fsS https://account.agency.agency/v1/health                                             # expect "mode":"live"
```

A deploy over an existing Worker of that name replaces its code, bindings, plain-text variables, routes, cron
triggers, observability and workers.dev and Version URL settings with this file's; its secrets stay.

`migrations/0001_initial.sql` is the fresh migration (the Better Auth tables, then the `ca_*` tables). It
expects an empty database; from the first deploy on, migrations are only ever added. `0002_account_sync.sql` adds
the `account_*` tables of the synced agencies, skills and keys (`packages/domain/src/sync.ts`). Apply it before the
deploy that carries it: that Worker's sync routes, account deletion and takeover check read those tables, and answer
with a D1 error until they exist. The tables are new, so the Worker deployed before can run over them.

Both configs bind `RATE_LIMIT` (`[[ratelimits]]`, 20 requests a minute per client address, an IPv6 address counted
by its /64, for each of device-code requests, user-code lookups and sign-in starts). `wrangler.live.toml` also has
the daily cron (`[triggers]`, `0 4 * * *`) whose `scheduled` handler removes expired device codes and records and
revoked-token rows older than a session lives, and agencies, skills and keys whose account is gone; each device
code issued also removes a few expired codes and records.
