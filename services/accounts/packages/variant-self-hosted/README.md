# Self-hosted account service

The consolidated service composes `domain`, `app` and `auth` on Node 24.9+.
Both node:sqlite and Postgres use the same Kysely store. SQLite, PGlite and
real PostgreSQL have measured store, HTTP account and durable-service coverage.
All measured identity flows use local mock providers. Nothing is deployed.

## Start a complete mock stack

After `pnpm install --frozen-lockfile`, run one of these from the service root (services/accounts):

```sh
CA_DATABASE=sqlite pnpm --filter @cordis-accounts/variant-self-hosted dev
CA_DATABASE=pglite pnpm --filter @cordis-accounts/variant-self-hosted dev
# With an existing PostgreSQL database:
CA_DATABASE=postgres CA_DATABASE_URL=postgresql://accounts@127.0.0.1:5432/accounts \
  pnpm --filter @cordis-accounts/variant-self-hosted dev
```

Each starts mock Google OIDC, mock GitHub OAuth, and the account service on
`http://127.0.0.1:4800`. `CA_PORT=0` selects a free port. One JSON startup line
reports the service and mock URLs. `CA_RUN_DIR` selects a private runtime tree;
its default is `.work/self-hosted/`. Use distinct trees for independent databases.
A synthetic auth secret is generated once in a mode-0600 runtime file unless
`CA_AUTH_SECRET` is set.
Database files and signing keys persist in the runtime tree. The generated auth secret is reused on restart to preserve Better Auth sessions. SIGINT/SIGTERM close all listeners.

For mocks managed by a test runner, use the stable programmatic
`startServer({database, blobs, providers: mockProviders(...), secret, port: 0})`
API, or the CLI:

```sh
CA_DATABASE=sqlite CA_SQLITE_PATH=.work/manual/accounts.sqlite \
CA_PROVIDERS=mock CA_AUTH_SECRET="$TEST_AUTH_SECRET" \
CA_MOCK_GOOGLE_ISSUER=http://127.0.0.1:4810 CA_MOCK_GITHUB_URL=http://127.0.0.1:4811 \
  pnpm --filter @cordis-accounts/variant-self-hosted start
```

Create the parent database directory first. `CA_DATABASE=postgres` uses
`CA_DATABASE_URL`; `CA_DATABASE=pglite` uses `CA_PGLITE_DIR`. `CA_BLOBS=db` stores
opaque snapshot bytes in SQL; `CA_BLOBS=fs CA_BLOB_DIR=...` uses private local files.
Snapshot bytes are unencrypted and readable by the service operator.

## Docker and Compose

The image uses Node 24 and runs the service as `node` (UID 1000), with workspace
dependencies and the service-hosted web assets included. Build from the service
root. The Compose file starts the account service and PostgreSQL on a private
bridge network; only the account port is published, on `127.0.0.1:4800`.

```sh
docker build -f packages/variant-self-hosted/Dockerfile -t cordis-accounts-self-hosted:local .
cp packages/variant-self-hosted/.env.example packages/variant-self-hosted/.env
chmod 600 packages/variant-self-hosted/.env
# Fill CA_AUTH_SECRET and CA_POSTGRES_PASSWORD with independently generated values.
# Hex output from `openssl rand -hex 32` is suitable for each value.
docker compose --env-file packages/variant-self-hosted/.env \
  -f packages/variant-self-hosted/docker-compose.yml config --quiet
docker compose --env-file packages/variant-self-hosted/.env \
  -f packages/variant-self-hosted/docker-compose.yml up --build
```

Use the explicit `--env-file` even when launching from the service root (services/accounts).
Compose reads substitution values such as `CA_POSTGRES_PASSWORD` from that file;
the service's `env_file: .env` separately supplies its container environment.
That relative `env_file` path resolves beside the Compose file. Compose builds
the database URL from the password, so there is no second password to synchronize
in `.env`. Use a URL-safe password; a standalone CLI instead needs its own
`CA_DATABASE_URL`. The container listens on port 4800 even if a CLI-specific
`CA_PORT` value appears in `.env`.

For a read-only checkout, set `CA_ENV_FILE` to an absolute temporary file path
and pass that same path to `--env-file`. `CA_IMAGE` optionally selects the local
image tag (default `cordis-accounts-self-hosted:local`); a proof that already built
that image can run `up --no-build`. Both overrides leave the default paths intact.

Mock sign-in also requires the repository's mock Google and GitHub servers.
The base Compose file starts the service and database. For mock authorization,
the issuer URLs must resolve to loopback endpoints in both the client and service
network namespaces.

The named `accounts-data` volume holds `/data`, initialized by the image for UID
1000; `postgres-data` holds PostgreSQL's state. Rootless engines map those UIDs
through their own namespace. A pre-existing volume or host bind mount must already
permit that mapped account UID to write; image ownership cannot repair an
arbitrary mounted directory. The default Compose configuration uses named volumes.
Stop this stack with the same `--env-file` and `-f` arguments followed by `down`;
named volumes persist until explicitly removed.

The local qualification passed with Podman 5.8.4, Podman Compose 1.6.0, the image's
Node 24.21.0 and PostgreSQL 17.6. Both SQLite and Compose/Postgres passed scheduled
healthchecks, twelve web assets, synthetic Google sign-in and unsigned access.
The image runs as UID 1000 and includes `NOTICES.md` and `LICENSES/`.

## Real PostgreSQL qualification

With Node 24, pnpm and PostgreSQL 17 binaries on PATH, run from the service root
(`services/accounts`):

```sh
pnpm --filter @cordis-accounts/variant-self-hosted test:postgres
```

The launcher creates a disposable cluster in `.work/postgres-*/`, binds only
`127.0.0.1` on an available port, verifies its data-directory identity, then runs
the store and service conformance suites, the HTTP linking/isolation/deletion
matrix, restart persistence, and concurrency cases. Separate service instances
and connection pools compete to unlink providers, write snapshots with If-Match,
and rotate signing keys. Each suite creates and drops its own database. Teardown
uses bounded fast shutdown, removes cluster data, and retains `server.log` and
`result.json` in the runtime directory. All users and providers are synthetic.

A disposable PostgreSQL 17 service bound to loopback can supply
`CA_TEST_POSTGRES_URL` for the whole test run. Without that variable, ordinary tests
retain the SQLite/PGlite matrix and skip the dedicated PostgreSQL races. An
external test cluster may also supply this variable, using a loopback IP URL
without query parameters and a role allowed to create databases. The helper
never truncates the supplied database; it creates uniquely named test databases.

## Shared account behavior

`/api/auth/*` runs Better Auth, including provider callbacks and device-code approval.
`/v1/*` runs the shared app: accounts, provider links, devices, sessions, snapshots,
service tokens, key slots and the public service JWKS. The routes are in `packages/app/src/app.ts`.
`GET /v1/health` is the readiness probe. The service pages mount here too.

An account is keyed on Google's subject or GitHub's numeric id, never an email.
An unlink removes the auth identity before its domain projection. The last link
is refused. A newly signed-in unlinked identity creates a separate account.
Auth-initiated sign-out/revocation updates the domain's device/session projection.
The account deletion cascade removes its links, devices, sessions, snapshots,
blobs and reserved per-service key slots. Other accounts remain untouched.

Snapshot uploads always run integrity checks plus core's tree and secret lint.
They require If-Match; a stale head returns 412 and removes the losing upload blob.
Unchecked fixture uploads require the explicit programmatic `testHooks: true`;
no environment variable enables them.

## Durable service features

`CA_SERVICES` configures registered audiences and optional deletion webhook URLs:

```sh
CA_SERVICES='[{"name":"sync","deletionWebhookUrl":"http://127.0.0.1:4900/deleted"}]'
```

`CA_DELETION_WEBHOOK_URLS=sync=http://127.0.0.1:4900/deleted` remains accepted.
Deletion emits a JSON POST with `webhook-id`, `webhook-timestamp` and a short-lived
ES256 Bearer JWT restricted to the receiving service. Receivers deduplicate on
`webhook-id` and verify using `/v1/services/jwks.json`. The duplicate HMAC webhook
draft is retired; its old tables remain historical and are not delivered.

Sessions (version and user agent), two key slots per account/service, delivery
attempts, and the signing keyring are persisted. Pending deliveries retry on a
5-second Node timer; `webhookRetryIntervalMs: 0` lets tests drive `deliverDue()`.
`service.services.rotateSigningKeys()` atomically activates a new durable key.
Older public keys remain available to verify unexpired tokens across restarts.
Protect the database: the signing keyring contains private signing material.
`CA_EVENTS_PATH` optionally appends opaque-id events as private JSONL evidence.

## Live adapter configuration

Live mode is implemented and tested with stubs/local JWKS only. It has never
signed into a real provider. Use `CA_PROVIDERS=live`, the four `CA_GOOGLE_*` /
`CA_GITHUB_*` client id/secret names in `packages/auth/README.md`, and
`CA_GITHUB_APP_TYPE=github-app` (default/recommended) or `oauth-app`. The operator chooses the registration
type. Callbacks are
`<CA_BASE_URL>/api/auth/callback/{google,github}`. No provider registration or
secret management command belongs to this mock launcher.

## Unknowns and proposed defaults

Live sign-in, deployment and macOS onboarding remain
unproven. Real PostgreSQL qualification covers local synthetic traffic.
