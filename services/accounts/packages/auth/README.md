# Account authentication

Both hosting variants use `createAuthOptions` with either `mockProviders` or
`liveProviders`. Mock mode remains the measured provider mode. No real provider
sign-in or provider registration has been performed.

Anyone with a GitHub or a Google account may sign up: there is no allow-list and no waitlist.

`liveProviders` reads these names from the variant's environment bindings:

| Name | Purpose |
| --- | --- |
| `CA_GOOGLE_CLIENT_ID`, `CA_GOOGLE_CLIENT_SECRET` | Google Web OAuth client; asks for the scopes `openid` and `profile` only |
| `CA_GITHUB_CLIENT_ID`, `CA_GITHUB_CLIENT_SECRET` | GitHub App or OAuth App OAuth client |
| `CA_GITHUB_APP_TYPE` | `github-app` (default) or `oauth-app` |

GitHub App registration is recommended; the operator chooses the registration
type. App mode omits OAuth scopes, and the App has no permissions
(`packages/variant-cloudflare/deploy/github-app.json`): GitHub then refuses
`/user/emails`, which Better Auth's GitHub provider tolerates. OAuth App mode
requests `read:user user:email`. Both use the same authorization code flow and
key the login on GitHub's numeric `id`, never `login` or email. The mock GitHub
config asks no scope either, so the mock refuses `/user/emails` too.
See [GitHub's scope rules](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps).

Callbacks stay `<CA_BASE_URL>/api/auth/callback/google` and
`<CA_BASE_URL>/api/auth/callback/github`. `CA_BASE_URL`, `CA_AUTH_SECRET` and
`CA_PROVIDERS=live` belong to the hosting variant's configuration.

The pinned Better Auth 1.7.29 Google authorization-code callback decodes its
ID token by default. Our callback explicitly calls its exported
`verifyGoogleIdToken` before reading claims: RS256 signature against Google's
JWKS, issuer, client audience, required expiry and issuance claims, expiry and
one-hour maximum age, with the library's 30-second clock tolerance. Direct
ID-token sign-in retains Better Auth's verifier. This follows
[Google's ID token validation requirements](https://developers.google.com/identity/openid-connect/openid-connect#validatinganidtoken).

`test/google-jwks.test.ts` exercises the real callback with generated signing
keys and a loopback JWKS server. It refuses bad signatures, unknown keys,
issuer/audience mismatch, expired/future tokens and missing required claims,
and accepts a rotated local JWKS key. Token exchanges are stubs and every
other network request is refused. This proves local verification, not live
Google sign-in.

Each provider callback hands the identity it proved to the `onProfile` hook:
the subject, the name and avatar the provider shows, and the GitHub login,
never an e-mail address. The services refresh a linked identity there, and hold
a new one (`PendingIdentities`, at most 100) until Better Auth creates its link.

Better Auth's unique user-email column always contains a random opaque
`@example.invalid` placeholder. Only the provider subject resolves an existing
account. Email matches never merge accounts; after unlinking, signing in with
that provider creates a distinct account. There is no option to restore
provider-email identity matching.
