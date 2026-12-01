# Cloudflare variant (local mock mode)

From the service root (`services/accounts`), after the frozen workspace install, start the faithful mock providers,
apply the local D1 migrations, and run the Worker on loopback with one command:

```sh
CA_PROVIDERS=mock pnpm --filter @cordis-accounts/variant-cloudflare dev
```

The service is `http://127.0.0.1:8787`. `GET /v1/health` is the readiness check. Wrangler runs with
`--local`; D1, R2 and the device poll Durable Object all remain local. Nothing is deployed.

`PORT` changes the service port. `CA_STATE_DIR` changes the state directory (relative paths resolve
from this package); the default is `.work/cloudflare-8787` at service root (services/accounts). A generated auth
secret is kept in a mode-0600 `.dev.vars` inside that directory and reused across restarts.
Stop with Ctrl-C; the launcher shuts down its providers too. The defaults for the mock Google and
GitHub ports are 4810 and 4811, overridden by `CA_MOCK_GOOGLE_PORT` and `CA_MOCK_GITHUB_PORT`.
Set both `MOCK_GOOGLE_ISSUER` and `MOCK_GITHUB_URL` to reuse already-running loopback mocks.

`CA_SERVICES` is a JSON array of registered service audiences, for example
`[{"name":"sync"}]`; a service may add `deletionWebhookUrl`. The shared `/v1/services`,
`/v1/service-tokens`, `/v1/keys` and JWKS routes use D1-backed records. Key slots, sessions,
webhook retries and ES256 signing keys survive Worker recomposition and local restarts. Signing
key rotation is an operator action through `ServiceFeatures.rotateSigningKeys()`, with the old
public keys retained for token verification. The configured one-minute cron runs `deliverDue()`;
locally, trigger the scheduled handler through Wrangler's `/cdn-cgi/local/scheduled` route.

Live-mode adapters accept `CA_PROVIDERS=live` (`CA_MODE` is a compatibility alias),
`CA_GOOGLE_CLIENT_ID`, `CA_GOOGLE_CLIENT_SECRET`, `CA_GITHUB_CLIENT_ID`, and
`CA_GITHUB_CLIENT_SECRET`. `CA_GITHUB_APP_TYPE=github-app` (default) or `oauth-app` selects the
registered GitHub application type. They are tested with stubs only; this mock launcher refuses
live mode. Provider registrations, real sign-in, deployment and macOS qualification remain pending.

Verification commands:

```sh
pnpm --filter @cordis-accounts/variant-cloudflare test
pnpm --filter @cordis-accounts/variant-cloudflare bundle-check
```
