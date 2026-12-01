# @cordis-accounts/mock-providers

Faithful local mocks. Nothing here talks to a real identity provider, and a sign-in through
these mocks never proves a live sign-in.

- **Mock Google (OIDC)** on `oauth2-mock-server` 9.3.0: discovery, JWKS (an RS256 key generated at start, never stored), code flow with PKCE and nonce, `/userinfo`, refresh.
- **Mock GitHub (OAuth 2 + REST)**, written by hand on hono: `/login/oauth/authorize`, `/login/oauth/access_token`, `/user`, `/user/emails`.
- **Mock npm registry** (read-only): serves the packument and tarball of each package it was given, with `dist.integrity` (sha512) and `dist.shasum` computed from the exact bytes it serves.

Every server binds loopback only (`127.0.0.1` by default; `::1`/`localhost` are also accepted, anything else throws before a socket opens). Synthetic people come only from `packages/contracts/fixtures/users.json` (`ada`, `bram`; they share one `@example.invalid` email on purpose).

## API

```ts
import { startMocks } from '@cordis-accounts/mock-providers';

const mocks = await startMocks({
  googlePort: 0, githubPort: 0, registryPort: 0,           // 0 = OS-assigned (default). the CLI example below uses 4810 / 4811 / 4820
  registry: { packages: [{ dir: '/path/to/plugin-folder' }] }, // or [{ tarballPath: '/tmp/x.tgz' }]; dirs are `pnpm pack`ed
  fail: null,                                              // or 'email_changed', or { github: 'email_null' }
});

mocks.google.issuer        // 'http://127.0.0.1:<port>' (also mocks.google.url)
mocks.google.clientId      // 'mock-google'   clientSecret 'mock'
mocks.github.url           // 'http://127.0.0.1:<port>'
mocks.github.clientId      // 'mock-github'   clientSecret 'mock'
mocks.registry.url         // 'http://127.0.0.1:<port>'
mocks.registry.packages    // [{ name, version, integrity, shasum, tarballUrl, size }]
mocks.setFail('wrong_state')            // both providers; mocks.setFail({ google: 'userinfo_500' }); null clears
mocks.setAutoPick('github', 'ada')      // authorize picks ada without showing the picker; null restores it
await mocks.stop()
```

The pieces also start on their own: `startMockGoogle(opts)`, `startMockGitHub(opts)`, `startMockRegistry(opts)`.
Each takes `{ port?, host?, users?, client?: { clientId, clientSecret }, fail?, codeTtlSeconds? }` (the registry takes `{ port?, host?, packages? }`).

### Better Auth wiring

| Provider | Setting |
|---|---|
| google | `discoveryUrl: ${mocks.google.issuer}/.well-known/openid-configuration`, `clientId: 'mock-google'`, `clientSecret: 'mock'`, `pkce: true`. The id_token `sub` is the account subject. |
| github | `authorizationUrl: ${mocks.github.url}/login/oauth/authorize`, `tokenUrl: ${mocks.github.url}/login/oauth/access_token`, `userInfoUrl: ${mocks.github.url}/user`, `clientId: 'mock-github'`, `clientSecret: 'mock'`. `String(user.id)` is the account subject. PKCE is accepted if sent (S256 or plain) and checked. |

The redirect URI must be a loopback `http(s)` URL; it is echoed back exactly, and the token request must repeat it (Google always; GitHub when sent).

## Picking the user

| Who | How |
|---|---|
| A browser (Playwright) | The authorize URL with no selection shows a picker. Click `a[data-user="ada"]` or `a[data-user="bram"]`. On GitHub the buttons show the GitHub identities `@ada-gh` (id 4100001) and `@bram-gh` (id 4100002); on Google they show the email and `sub`. |
| An HTTP-level test | Add `user=<key>` to the authorize URL the service redirected you to. Google also accepts `login_hint=<key or sub>`, and GitHub accepts `login=<github login>` (`login=ada-gh`). An unknown user gives 400. |
| A whole run (the demo) | `mocks.setAutoPick('google' \| 'github', 'ada')` makes authorize pick that user with no page. |
| A preview of the page | `GET /pick?user=ada&<authorize params>` renders the same picker with ada's button preselected (`aria-current="true"`, `autofocus`). It is a page, not a shortcut: the buttons still go through `/authorize`. |

Users are never selected by email: the two fixtures share one.

## What each endpoint returns

**Google.** `GET /.well-known/openid-configuration` gives `issuer`, `authorization_endpoint` (`/authorize`), `token_endpoint` (`/token`), `userinfo_endpoint`, `jwks_uri` (`/jwks`), `client_secret_post`/`client_secret_basic`. `POST /token` (authorization_code, refresh_token) answers `{ access_token, id_token, refresh_token, token_type: 'Bearer', expires_in, scope }`. The id_token is RS256-signed with `iss`, `aud` (client id), `sub`, `email`, `email_verified: true`, `name`, `picture` and the echoed `nonce`. `GET /userinfo` (Bearer access token) returns the same claims.

Errors: a reused, unknown or expired code gives `400 invalid_grant`. A wrong client id or secret gives `401 invalid_client`. A different `redirect_uri` gives `400 redirect_uri_mismatch`. A bad PKCE verifier gives 400. An unknown access token at `/userinfo` gives `401 invalid_token`.

**GitHub.** `GET /login/oauth/authorize?client_id&redirect_uri&state&scope` shows the picker, then redirects with `code` (20 hex) and the same `state`. `POST /login/oauth/access_token` takes form, JSON or query parameters, with client credentials in the body or Basic auth. It answers JSON when `Accept: application/json`, form-encoded otherwise: `{ access_token, token_type: 'bearer', scope: 'read:user,user:email' }`.

Errors use **HTTP 200 with an `error` field**, as GitHub does: `bad_verification_code` (reused, unknown or expired code, or a PKCE mismatch), `incorrect_client_credentials` and `redirect_uri_mismatch`. `GET /user` (`Authorization: Bearer|token <t>`) returns `{ login, id (number), node_id, avatar_url, name, email, type: 'User', ... }`. `GET /user/emails` returns `[{ email, primary, verified, visibility }]`, and it needs the `user:email` scope (404 otherwise). The service's mock config asks no scope, like the live GitHub App, so the service always meets that refusal. An unknown token gives `401 { message: 'Bad credentials' }`. `setProfile(key, { login, name, avatarUrl })` on the handle changes what `/user` shows for a user, as a rename on GitHub does; the numeric id stays.

**Registry.** `GET /<name>`, `/@scope%2fname` and `/@scope/name` return the packument (`name`, `dist-tags.latest`, `versions[v].dist.{tarball,integrity,shasum}`). `GET /<name>/-/<file>.tgz` returns the tarball. `GET /-/ping` returns `{}`. Writes get 405, and an unknown package gets 404.

Packing note: `pnpm pack` rewrites `workspace:*` to the workspace version (e.g. `@cordis-accounts/contracts: 0.1.0`). The registry serves only the packages it was given, so a real install of a packed plugin with workspace dependencies will fail on those dependencies. Keep the plugin free of workspace runtime dependencies, or hand the registry those packages too.

## `--fail` scenarios

| Scenario | Google | GitHub |
|---|---|---|
| `wrong_state` | the authorize redirect carries `<state>-mismatch` | same |
| `expired_code` | the token endpoint gives `400 invalid_grant` for a valid code | `bad_verification_code` |
| `userinfo_500` | `/userinfo` gives 500 | `/user` and `/user/emails` give 500 |
| `email_changed` | same `sub`, email `<key>-changed@example.invalid` | same numeric `id`, changed email |
| `email_null` | (no effect) | `/user.email` is `null`, while `/user/emails` still lists the primary email |
| `emails_forbidden` | (no effect) | `/user/emails` gives `403 Resource not accessible by integration`, as for a GitHub App without the e-mail permission |

## CLI

```sh
pnpm --filter @cordis-accounts/mock-providers run mocks -- --google-port 4810 --github-port 4811 --registry-port 4820 \
  --package /path/to/plugin-folder --fail github:email_null
```

It prints one JSON line with the URLs, then serves until SIGINT or SIGTERM. Ports also come from `CA_MOCK_GOOGLE_PORT`, `CA_MOCK_GITHUB_PORT` and `CA_MOCK_REGISTRY_PORT`.

## Proofs

- `pnpm --filter @cordis-accounts/mock-providers test` runs in CI.
- `pnpm --filter @cordis-accounts/mock-providers run proof:install` runs in the VM only. It does a real `pnpm add` from the mock registry into a temp dir, checks that the lockfile integrity equals the packument's, and imports the package.
