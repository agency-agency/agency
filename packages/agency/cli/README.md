# @agency-agency/cli

The client of a running agency core. It connects to the core's Unix socket, asks `commands.schema` which commands there are, turns the words on the command line into one command and its params, calls it, and prints the answer. It never starts a core.

Donors: the prototype's `packages/agency/cli` (nov-spike `0c1631b`) for the argument mapping and the flow; DSH's `JsonRpcLineTransport` (`841f76d3`) for the wire; tailscale for the not-running sentence, the exit code 1 for every error, and a call that ends on its reply. See the first lines of each file.

```ts
import { runClient } from '@agency-agency/cli'
process.exitCode = await runClient(process.argv.slice(2), { defaultProfile: 'name' })
```

- `agency <verb> [words] [--json] [--socket <path>] [--profile <name>]`. The verb comes first: the launcher hands a line to the client only when its first word is not a flag (`agency --profile <name>` starts a core). The socket is `--socket`, else `$AGENCY_CORE_SOCKET`, else the profile's (`--profile`, else the launcher's `defaultProfile`).
- A verb is a command name; a dotted name takes its words with a dot or with spaces (`settings.update` or `settings update`), and a dotted word must name a command to its end. Flags are the command's param names; a boolean is `--name` or `--no-name`.
- Exit 0 when the call answered. Exit 1 for every failure, and when an answer says its change did not apply (`application` other than `applied`).
- With no core (nothing at the socket path, nothing listening, or a file that is not a socket): `failed to connect to local agency core; it doesn't appear to be running` on stderr, exit 1.
- A notification a handler sends while the call is pending is written to stderr as it arrives; the reply ends the call. An interrupt (Ctrl-C) closes the connection, which aborts the handler's signal, and exits 1.
