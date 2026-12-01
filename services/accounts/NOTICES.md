# Notices

This file lists third-party material in cordis-accounts: files adapted from donor source (each keeps the upstream
license header), and the third-party packages the workspace depends on directly. Everything not listed as adapted is
original to cordis-accounts.

## This repository's own license

The service is licensed as the whole project is: MIT, the `LICENSE` at the root of the repository. The files adapted
from Brave remain under MPL-2.0 whatever else is chosen, as MPL-2.0 requires.

## Brave (brave/brave-core), MPL-2.0

Donor: `https://github.com/brave/brave-core` at commit `84e90897bda2c9ef179c108ebe735ff066d93cf6`,
`components/brave_account/resources/` (Copyright (c) 2024-2026 The Brave Authors). License text:
[`LICENSES/MPL-2.0.txt`](LICENSES/MPL-2.0.txt) (copied from the donor's `LICENSE`).

What was taken: page and dialog structure and flow (entry dialog, logged-out row, account row switching to details,
details + account actions, deletion dialog with a typed confirmation keyword). What was not taken: OPAQUE, password,
OTP, email-verification, email-alias and password-strength pieces, Lit, Leo components and strings. Google/GitHub
sign-in replaces email/password. Each file below is MPL-2.0 and carries the MPL header.

| Our file | Adapted from (donor path under `components/brave_account/resources/`) | What changed |
|---|---|---|
| `packages/web/public/signin.html` | `brave_account_dialog.html.ts`, `brave_account_entry_dialog.html.ts` | plain HTML; Continue with Google / Continue with GitHub instead of create / sign-in with email |
| `packages/web/public/index.html` | `brave_account_page.html`, `brave_account_row.html.ts`, `brave_account_deletion_dialog.html.ts` | plain HTML; holds the account root and deletion dialog root |
| `packages/web/src/browser/signin.ts` | `brave_account_entry_dialog.ts`, `brave_account_entry_dialog.html.ts`, `brave_account_logged_out_row.html.ts` | plain DOM; provider buttons POST `/api/auth/sign-in/social` |
| `packages/web/src/browser/details.ts` | `brave_account_row.html.ts`, `brave_account_details.ts`, `brave_account_details.html.ts` | plain DOM; display name, id hint, links, devices, sessions, notices instead of email + password |
| `packages/web/src/browser/deletion-dialog.ts` | `brave_account_deletion_dialog.ts`, `brave_account_deletion_dialog.html.ts` | plain DOM; lists device / snapshot / link / session counts |
| `packages/web/public/styles.css` | `brave_account_row_common.css`, `brave_account_details.css`, `brave_account_dialog.css` | consolidated row, dialog and details layout with Agency colors |
| `packages/web/src/generated-assets.ts` | compiled assets from the MPL-headed web files listed above | portable asset map generated from the same source for Workers; headers retained |

## Third-party packages (present)

Direct, non-workspace dependencies declared in a `package.json` of this workspace today. Licenses are read from each
installed package's own `package.json`. These packages are installed from npm by `pnpm install`; none is vendored.
Their transitive dependencies carry their own notices inside `node_modules`.

| Package | Version | License | Used by | Kind |
|---|---|---|---|---|
| `hono` | 4.13.16 | MIT | `packages/app`, `packages/mock-providers`, `packages/variant-self-hosted`, `packages/variant-cloudflare` | runtime |
| `@hono/node-server` | 2.1.6 | MIT | `packages/mock-providers`, `packages/variant-self-hosted`; `packages/app` | runtime; dev in `packages/app` |
| `oauth2-mock-server` | 9.3.0 | MIT | `packages/mock-providers` | runtime (local mock Google/GitHub only) |
| `jose` | 6.2.15 | MIT | `packages/domain`, `packages/mock-providers`, `packages/app`, `packages/auth` | runtime; dev in `packages/app` and `packages/auth` |
| `zod` | 4.6.7 | MIT | `packages/contracts` | runtime |
| `typescript` | 6.0.3 | Apache-2.0 | `packages/web` (serves compiled browser modules), root | runtime / dev |
| `ajv` | 8.20.0 | MIT | `packages/contracts` | dev (schema tests) |
| `ajv-formats` | 3.0.1 | MIT | `packages/contracts` | dev (schema tests) |
| `jsdom` | 30.1.3 | MIT | `packages/web` | dev (page tests) |
| `@types/jsdom` | 30.0.0 | MIT | `packages/web` | dev |
| `html-validate` | 11.18.0 | MIT | `packages/web` | dev (page tests) |
| `vitest` | 4.1.11 | MIT | root, `packages/app`, `packages/domain`, `packages/variant-self-hosted`, `packages/variant-cloudflare` | dev |
| `@types/node` | 24.19.2 | MIT | root | dev |
| `better-auth` | 1.7.17 | MIT | `packages/auth`, `packages/variant-self-hosted`, `packages/variant-cloudflare` | runtime (identity); license text [`LICENSES/MIT-better-auth.txt`](LICENSES/MIT-better-auth.txt), from `LICENSE.md` at tag `v1.7.17` (`e3ae9e1c9dac173725d4fbfd7b5a0a8bbd2859ea`) of `better-auth/better-auth` |
| `kysely` | 0.28.17 | MIT | `packages/auth`, `packages/variant-self-hosted`, `packages/variant-cloudflare` | runtime (database layer for better-auth) |
| `@better-auth/kysely-adapter` | 1.7.17 | MIT | `packages/variant-self-hosted` | runtime (node:sqlite Kysely dialect shipped with better-auth) |
| `@electric-sql/pglite` | 0.5.14 | Apache-2.0 | `packages/variant-self-hosted` | runtime (embedded Postgres for tests and single-host installs) |
| `kysely-pglite-dialect` | 1.4.0 | MIT | `packages/variant-self-hosted` | runtime (Kysely dialect for PGlite) |
| `pg` | 8.23.1 | MIT | `packages/variant-self-hosted` | runtime (Postgres driver) |
| `@types/pg` | 8.21.0 | MIT | `packages/variant-self-hosted` | dev |
| `@cloudflare/vitest-plugin` | 1.4.11 | MIT | `packages/variant-cloudflare` | dev (workerd tests) |
| `@cloudflare/workers-types` | 5.20261031.1 | MIT OR Apache-2.0 | `packages/variant-cloudflare` | dev (types) |
| `wrangler` | 4.156.0 | MIT OR Apache-2.0 | `packages/variant-cloudflare` | dev (local dev and dry-run bundle; never deploys) |

`@electric-sql/pglite` is Apache-2.0; it is used as a library and no PGlite source is copied, so no NOTICE file
from it is reproduced here.

`typescript` is Apache-2.0; it is used as a tool and library and no TypeScript source is copied, so no NOTICE file
from it is reproduced here.

