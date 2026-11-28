---
description: "The agency core: what it is, its packages, how bin/agency boots it, and where the factory floor plugs in."
kind: "package-reference"
---

# The agency core (`packages/agency`)

## What it is

The agency core is the smallest Cordis program that can grow into the agency. Plugins register commands in a single
command table. A local socket serves that table, and a generic command-line client learns its verbs from the
socket. Around that sit: the list of agencies on this machine, storage, and a generator for new plugins. Most of it
is lifted from DeepSeek Harness (DSH, `deepseek-ai/deepseek-harness@4b399c3`) or copied from this repository.
`LINEAGE.md` has a row for every lifted file.

The core and the factory floor are one program with one binary, one socket and one profile. The core knows nothing of
work: the floor registers its commands in the core's table and adds its own rows. [`docs/seam.md`](../../docs/seam.md)
says where one ends and the other begins. The floor package the core imports is `@factory-floor/boot`, which it uses to
serve a profile.

## Packages

| Package | What it does |
|---|---|
| `@agency/error` | `AgencyError`, the error with a `code` (DSH `HarnessError`). |
| `@agency/atomic-write` | Replace a file atomically (optionally durable): the one writer in the tree (DSH, near-verbatim). The one directory lock is `holdDirectory` in `@factory-floor/store`. |
| `@agency/paths` | `~` expansion and the machine-level folders under `agency` (XDG, `AGENCY_HOME` overrides). Never a path inside a `.agency`. |
| `@agency/agencies` | `discoverAgencies`, the same walk the heartbeat does. The `agencies` service (`ctx.agencies`). The `agencies.ls` and `agencies.show` commands (subpath `@agency/agencies/commands`). |
| `@agency/commands` | The command table (`ctx.commands`) and its own `commands.ls` and `commands.schema`. |
| `@agency/rpc` | The socket protocol: newline-delimited JSON-RPC over a Unix socket, server and client, taken from this repository's `packages/control`, which now imports it. `controlSocketPath` names the one socket and `workerSocketPath` the workers' socket beside it; `ENV` names the environment the program and its workers share. |
| `@agency/commands-socket` | Serves `ctx.commands` on the core socket (`ctx.commandsSocket`). |
| `@agency/cmdline` | `ctx.cmdlineArgs`, `ctx.appExit`, `ctx.appReady` (DSH `boot/cmdline`), for a later one-shot mode. |
| `@agency/protocols` | The read side of an agency's `.agency/protocols/`: `protocol ls`, `protocol show`, `protocol proposals`, `receipt check`, each given an agency id. Reads files, follows no link, writes nothing. |
| `@agency/inventory` | The `tree` command: the running plugin tree as the Cordis Loader has it. |
| `@agency/storage` | The storage hub (`ctx.storage`) and the test suite every backend must pass (DSH). |
| `@agency/storage-json` | Storage in files you can read (DSH). |
| `@agency/storage-sqlite` | Storage in SQLite (DSH). |
| `@agency/storage-domain` | Typed tables over any backend (`ctx.storageDomain`, DSH). |
| `@agency/scaffold` | `plugin new`: writes a new plugin package in this repository's house style. |
| `@agency/plugin-market-index` | The plugin store index: format 1 validator, Git index addresses, exact install targets (DSH, near-verbatim). A library: no service, not in the default profile. |
| `@agency/plugin-check` | `checkPlugin(dir, { entry })`: is the plugin behind one export subpath well formed (name, injections, typed config, owned disposal, no forbidden runtime), read the way the Cordis 4.1.0 loader takes it; activation is opt-in. A library. |
| `@agency/cli` | The generic client (`runCli`, streaming commands included) and `plugin new`; `bin/agency` (packages/cli) calls both. |
| `@agency/bundle-core` | The patch that composes the core: ten rows (below). |

herdr-core stays where it was and keeps its names tonight: `@factory-floor/hc` (the `hc` service, `ctx.hc`) and
`@factory-floor/hc-client`. Tonight `ctx.hc` gained named methods for the rest of hc's schema. The new members are
`launch`, `input`, `keep`, `put`, `waits`, `exec`, `files`, `docs`, `machines`, `server`, `attach`, `stream` and
`program`. It also gained eight more named events (`hc/keep`, `hc/doc` and the others). Nine methods stay reachable
only through `ctx.hc.call`, each for a stated reason; `packages/hc/src/coverage.ts` lists them, and a spec fails when a
method has neither a named member nor a reason.

## How `bin/agency` boots the program

There is one binary, `bin/agency`. It runs `packages/cli/src/main.ts` from source with node (a dev binary on no `PATH`).
The core and the floor are one program with one socket and one profile.

1. `agency serve --profile <name|dir>` goes to the floor's own boot (`runServe` in `@factory-floor/boot`). Packages are
   found from `packages/cli/package.json`. The home is `$AGENCY_FLOOR_HOME`, else `~/.local/state/agency-floor`, for
   the core and the floor alike.
   - A profile is a folder whose `package.json` names the bundles:
     `"agency": { "profile": { "bundles": ["@agency/bundle-core"] } }` is the core alone (see
     `packages/agency/bundle-core/test/fixtures/profile`). A new profile lists `@agency/bundle-core`,
     `@factory-floor/bundle-base` (the floor) and `@factory-floor/bundle-chat` (the chat service, its page row off), and
     no web bundle (boot's `DEFAULT_BUNDLES`).
   - A bare name means `<home>/profiles/<name>`.
2. `@agency/bundle-core` composes these rows, in order: `logger`, `timer`, `commands`, `commands-socket`,
   `storage`, `storage-json` (files under `<home>/storages`), `agencies`, `agencies-commands`, `protocols`, `inventory`. The floor's
   bundle adds `store`, `hc`, `orchestrator`, `control` and the rest, and no second `logger` or `timer`.
3. `commands-socket` listens at the one socket: `$AGENCY_FLOOR_SOCKET`, else
   `$XDG_RUNTIME_DIR/agency-floor/<profile>.sock`. The floor's `control` row adds its methods to `ctx.commands` and its
   identities to `ctx.commandsSocket.identify`, and opens `<profile>.worker.sock` beside it with `ctx.commandsSocket.listen`:
   the same server code, its own resolvers, no implicit person, and only the `worker` role.
4. A verb of the floor's own table (`agency ticket ls`) is rendered by `packages/cli`. Any other word is a client call:
   `agency agencies ls`, `agency tree`, `agency commands ls`. The client connects to the socket, reads `commands.schema`,
   and turns its arguments into one call. It keeps no verb list of its own: a command that a plugin registers appears in
   the client at once. A streaming command prints its answer and then each notification until the program closes it
   or the reader interrupts. `--json` prints JSON, and `--socket` names another socket.
5. `agency plugin ls|add|remove` edits a profile (boot's `runPlugin`).
   `agency plugin new <name> [--kind service|function|bundle] [--dir <path>]` writes a new package.

`packages/agency/cli/test/e2e.spec.ts` does this end to end in a temp folder, with the core's bundle alone: it serves a
profile, lists two agencies, sees ten active rows, then stops on SIGTERM and checks that the socket is gone.

## Where the factory floor plugs in

The floor is a bundle of Cordis plugins (`@factory-floor/bundle-base`), added as rows to a profile next to
`@agency/bundle-core`. It meets the core at these points, and only these:

- **Command table.** Inject `commands`, then register each verb as an effect:
  `ctx.effect(() => ctx.commands.register({ name: 'floor.status', summary, params, roles, stream, handler }))`.
  The socket and the client see it immediately and drop it when the plugin unloads. `roles` defaults to
  `['person']` (the role of anyone who connects), and `'*'` admits everyone. `register` refuses a name that is
  already taken.
- **The core socket.** `ctx.commandsSocket.identify(resolver)` lets the floor say who a connecting program is (for
  example, a worker's role) from its `hello`: the caller a resolver returns may carry `hello`, the object the `hello`
  call answers (a worker's Ticket, Assignment and recipe), and every command sees the whole caller. A thrown
  `ControlError` refuses the connection. `ctx.commandsSocket.path` is where the socket is, and `listen({ path, roles,
  identify })` serves the same table on a second path for its own resolvers. A `CommandError` carries `data` and
  `uncertain` to the caller as a `ControlError` does.
- **Storage.** `ctx.storage` holds the backends. The core's profile has `storage-json` with its files under
  `<home>/storages`; `storage-sqlite` is there for a profile that wants it. For typed tables, add the
  `@agency/storage-domain` row and use `ctx.storageDomain`.
- **Agencies.** `ctx.agencies.list()`, `get(id)`, `of(path)` (the agency that holds a path) and `discover()` (with
  the problems it met). This is read-only: the core never writes inside a `.agency`.
- **herdr-core.** Add the row `{ id: hc, name: '@factory-floor/hc/service' }` to get `ctx.hc`; bundle-core has no hc
  row. Every terminal the floor starts goes through `ctx.hc` (`launch`, `input`, `waits`, `attach`, `stream`, ...).
  Its config names the core socket; by default hc's own default, the live core.
- **The wire**: `@agency/rpc` (`createControlServer`, `ControlClient`, the environment names, the launch tokens) is the one
  control library; the floor keeps no copy.
- **New plugins:** `agency plugin new floor-<name> --kind service|function`.

## Deliberately absent

- **No scheduler.** There is no cron, timer or loop that starts work, and nothing reads `.agency/scheduled`.
  Scheduled workflows stay per agency, and the heartbeat on the NixOS side picks them up.
- **No tickets or workers in the core.** The factory floor is the other half of the program: it adds them as rows next to
  the core's ([`docs/seam.md`](../../docs/seam.md)).
- **Nothing that starts an agent.** There is no ACP, node-pty or child_process. Terminals come only from herdr-core
  through `ctx.hc`.
- **No number that limits how many things run at once:** none in source, config defaults or tests. One exception is
  left for you to decide: every `packages/agency/*/vitest.config.ts` keeps this repository's test pool size
  (`maxWorkers: 2`, as every package here has). The plugin generator no longer writes it.
- **No writes inside any `.agency`.**
- **No web, MCP or browser surface.**

## Tests

- `./check` runs three steps:
  - lineage, which compares the lineage headers with `LINEAGE.md`;
  - the workspace typecheck;
  - every unit spec.
- Unit specs touch only `mkdtemp` folders.
- Runtime specs (`*.rt.spec.ts`, and the end-to-end spec) run only inside `~/.local/bin/runtime-test`. For example,
  `packages/hc/test/facets.rt.spec.ts` starts its own private herdr-core 0.1.22 and never reaches the live one.
