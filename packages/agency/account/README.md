# @agency-agency/account

The agency account plugin. It registers three verbs on the command table of a running core: `login`, `logout` and `status`. The client prints what `tailscale login`, `tailscale logout` and `tailscale status` print (the printing is in `packages/agency/cli/src/account.ts`). Everything works without an account; the plugin makes no outbound request until a person runs `login`.

Donor: Tom's `cordis-accounts` host plugin at `8072e55` (`packages/host-plugin/src`), with the web routes, the browser-extension seam, the restore engine and the dsh probe cut, plus the files of its `contracts` and `platform` packages the plugin needs. Every file says in its first lines which donor file it is, and what changed.

| Verb | What it asks of the host | Streamed | Answer |
|---|---|---|---|
| `login` | watch the state, then start the device-code sign-in; ends when the state is `device-registered`. The call ending (Ctrl-C) stops the wait only: the sign-in stays pending, as tailscale's does, until it is approved, denied, expires, or `logout` withdraws it | yes: one notification `{ state, url }` with the address to open, then the end | the state, or the failure (`already-signed-in`, `service-unreachable`, `The sign-in request was denied.`, ...) |
| `logout` | revoke the device at the service (a service failure never blocks it) and delete the record | no | nothing |
| `status` | read the state (a misconfigured plugin answers the state `error` with `host-misconfigured`, as the donor's route did) | no | `{ state, account, device, signin, lastError }`, never the token |

- Row: name `cordis-accounts`, injects `commands`, `authorization`, `credentials`. Its config is `serviceUrl` (default `http://127.0.0.1:4800`, nothing of agency.agency), `clientId`, `heartbeatMs`, `requestTimeoutMs`, `agencyHome`, `hostVersion`, `domicileSocketPath`, `declarePlatform`.
- The session is the credentials record `cordis-accounts/session` (a grant), in `<home>/.credentials.yaml`, which the credentials provider writes at mode 0600. The home is the core's home: `AGENCY_HOME`, else `~/.agency/core`. The settings file `cordis-accounts.settings.json` at the root of that home can override `serviceUrl`.
- API keys are never read: the plugin touches one credential key.
- Tests run with `scripts/with-node node_modules/.bin/vitest run --config packages/agency/account/shim/vitest.config.ts packages/agency` until the root has the path for the package and `pnpm install` has put `zod` 4.6.7 in the workspace (`shim/` is then removed).
