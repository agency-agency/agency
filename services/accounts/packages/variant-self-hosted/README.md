# Self-hosted account service

The consolidated service composes `domain`, `app` and `auth` on Node 24.9+ over one
SQLite database (`node:sqlite`). It exists for agency's own end-to-end tests: there is no
Postgres, no PGlite and no container image. All measured identity flows use local mock
providers. Nothing is deployed.

## Start a complete mock stack

After `pnpm install --frozen-lockfile`, run from the service root (services/accounts):

```sh
pnpm --filter @cordis-accounts/variant-self-hosted dev
```

It starts mock Google OIDC, mock GitHub OAuth, and the account service on
`http://127.0.0.1:4800`. `CA_PORT=0` selects a free port. One JSON startup line
reports the service and mock URLs. `CA_RUN_DIR` selects a private runtime tree;
its default is `.work/self-hosted/`. Use distinct trees for independent databases.
A synthetic auth secret is generated once in a mode-0600 runtime file unless
`CA_AUTH_SECRET` is set.
The database file persists in the runtime tree. The generated auth secret is reused on restart to preserve Better Auth sessions. SIGINT/SIGTERM close all listeners.

For mocks managed by a test runner, use the stable programmatic
`startServer({database: {path}, providers: mockProviders(...), secret, port: 0})`
API, or the CLI:

```sh
CA_SQLITE_PATH=.work/manual/accounts.sqlite \
CA_PROVIDERS=mock CA_AUTH_SECRET="$TEST_AUTH_SECRET" \
CA_MOCK_GOOGLE_ISSUER=http://127.0.0.1:4810 CA_MOCK_GITHUB_URL=http://127.0.0.1:4811 \
  pnpm --filter @cordis-accounts/variant-self-hosted start
```

The database's parent directory is created if it is missing; the file is mode 0600.

## Shared account behavior

`/api/auth/*` runs Better Auth, including provider callbacks and device-code approval.
`/v1/*` runs the shared app: accounts, provider links, devices, sessions, the plugin list, and the agencies, skills
and API keys an account syncs between its servers (`/v1/agencies`, `/v1/keys`). The routes are in
`packages/app/src/app.ts`. `GET /v1/health` is the readiness probe. The service pages mount here too.

Any GitHub user and any Google user can sign up. An account is keyed on Google's subject or
GitHub's numeric id, never an email. An unlink removes the auth identity before its domain
projection. The last link is refused. A newly signed-in unlinked identity creates a separate
account. Auth-initiated sign-out/revocation updates the domain's device/session projection.
`DELETE /v1/me` is the one deletion route: it removes the account's links, devices, sessions, plugin list,
agencies, skills, keys and events, and Better Auth's user, provider rows, sessions and device codes. Other accounts remain untouched.

A server's credential (the device-code grant's bearer) reads the account, reads and writes the plugin list, the
agencies, skills and keys (key values are ciphertext only, and no request body is logged), heartbeats (the
revocation check: it writes nothing, a server's presence is Tailscale's to tell) and signs its own server out, once its server has registered (before that it may only read `/v1/me` and
register), and it does no more when it comes as a cookie; every other change needs a browser session, and deleting the account,
linking or unlinking a sign-in or removing a server needs a browser sign-in within the last 10 minutes
(`session_not_fresh` otherwise). Sessions renew once a day while used and lapse after 180 days without use; device
codes live 15 minutes. A link that proves a sign-in another account holds offers to take that account over
(`/v1/me/takeover`) only when it holds no plugin entries, no devices and no agency, skill or key. Provider tokens are not stored.
`createSelfHostedService` limits nothing unless given a `rateLimiter` (behind a proxy every request has the proxy's
address); `MemoryRateLimiter` from `@cordis-accounts/app` is the in-memory one. `startServer` runs the clean-up of
expired device codes and old revoked-token rows once a day.
`CA_EVENTS_PATH` optionally appends opaque-id events as private JSONL evidence.

## Live adapter configuration

Live mode is implemented and tested with stubs/local JWKS only. It has never
signed into a real provider. Use `CA_PROVIDERS=live`, the four `CA_GOOGLE_*` /
`CA_GITHUB_*` client id/secret names in `packages/auth/README.md`, and
`CA_GITHUB_APP_TYPE=github-app` (default/recommended) or `oauth-app`. The operator chooses the registration
type. Callbacks are
`<CA_BASE_URL>/api/auth/callback/{google,github}`. No provider registration or
secret management command belongs to this mock launcher.
