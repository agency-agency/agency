---
description: "The agency core: what it is, its packages, how bin/agency-core boots it, and where the factory floor plugs in."
kind: "package-reference"
---

# The agency core (`packages/agency`)

Built overnight on 26 to 27 November 2026, on branch `agency-core/overnight-1127`. Nothing is pushed.

## What it is

The agency core is the smallest Cordis program that can grow into the agency. Plugins register commands in a single
command table. A local socket serves that table, and a generic command-line client learns its verbs from the
socket. Around that sit: the list of agencies on this machine, storage, and a generator for new plugins. Most of it
is lifted from DeepSeek Harness (DSH, `deepseek-ai/deepseek-harness@4b399c3`) or copied from this repository.
`LINEAGE.md` has a row for every lifted file.

The core sits beside the factory floor in this repository and changes none of it. `bin/agency` and the floor
packages are untouched. The only floor package the core imports is `@factory-floor/boot`, which it uses to serve a
profile.

## Packages

| Package | What it does |
|---|---|
| `@agency/error` | `AgencyError`, the error with a `code` (DSH `HarnessError`). |
| `@agency/atomic-write` | Replace a file atomically, and a file lock (DSH, near-verbatim). |
| `@agency/paths` | `~` expansion and the machine-level folders under `agency` (XDG, `AGENCY_HOME` overrides). Never a path inside a `.agency`. |
| `@agency/agencies` | `discoverAgencies`, the same walk the heartbeat does (from `dotfiles` `pkgs/scheduled`). The `agencies` service (`ctx.agencies`). The `agencies.ls` and `agencies.show` commands (subpath `@agency/agencies/commands`). |
| `@agency/commands` | The command table (`ctx.commands`) and its own `commands.ls` and `commands.schema`. |
| `@agency/rpc` | The socket protocol: newline-delimited JSON-RPC over a Unix socket, server and client, taken from this repository's `packages/control` with the floor taken out. `coreSocketPath` names the core's socket. |
| `@agency/commands-socket` | Serves `ctx.commands` on the core socket (`ctx.commandsSocket`). |
| `@agency/cmdline` | `ctx.cmdlineArgs`, `ctx.appExit`, `ctx.appReady` (DSH `boot/cmdline`), for a later one-shot mode. |
| `@agency/inventory` | The `tree` command: the running plugin tree as the Cordis Loader has it. |
| `@agency/storage` | The storage hub (`ctx.storage`) and the test suite every backend must pass (DSH). |
| `@agency/storage-json` | Storage in files you can read (DSH). |
| `@agency/storage-sqlite` | Storage in SQLite (DSH). |
| `@agency/storage-domain` | Typed tables over any backend (`ctx.storageDomain`, DSH). |
| `@agency/scaffold` | `plugin new`: writes a new plugin package in this repository's house style. |
| `@agency/cli` | The generic client (`runCli`) and `src/main.ts`, which `bin/agency-core` runs. |
| `@agency/bundle-core` | The patch that composes the core: nine rows (below). |

herdr-core stays where it was and keeps its names tonight: `@factory-floor/hc` (the `hc` service, `ctx.hc`) and
`@factory-floor/hc-client`. Tonight `ctx.hc` gained named methods for the rest of hc's schema. The new members are
`launch`, `input`, `keep`, `put`, `waits`, `exec`, `files`, `docs`, `machines`, `server`, `attach`, `stream` and
`program`. It also gained eight more named events (`hc/keep`, `hc/doc` and the others). Nine methods stay reachable
only through `ctx.hc.call`, each for a stated reason; `packages/hc/src/coverage.ts` lists them, and a spec fails when a
method has neither a named member nor a reason.

## How `bin/agency-core` boots the core

`bin/agency-core` runs `packages/agency/cli/src/main.ts` from source with node. It is a dev binary on no `PATH`.

1. Unless `AGENCY_FLOOR_HOME` is already set, `main.ts` sets it to `<XDG state home>/agency-core`, which is
   `~/.local/state/agency-core` by default. This keeps it apart from the live floor's home,
   `~/.local/state/agency-floor`.
2. `agency-core serve --profile <name|dir>` goes to the floor's own boot (`runServe` in `@factory-floor/boot`).
   Packages are found from `packages/agency/cli/package.json`, and the program calls itself `agency-core`.
   - A profile is a folder whose `package.json` names the bundle:
     `"agency": { "profile": { "bundles": ["@agency/bundle-core"] } }`. See
     `packages/agency/bundle-core/test/fixtures/profile`.
   - A bare name means `<home>/profiles/<name>`.
3. `@agency/bundle-core` composes these rows, in order: `logger`, `timer`, `commands`, `commands-socket`,
   `storage`, `storage-json` (files under `<home>/storages`), `agencies`, `agencies-commands`, `inventory`.
4. `commands-socket` listens at the core socket. That is `$AGENCY_CORE_SOCKET`, else
   `$XDG_RUNTIME_DIR/agency-core/core.sock`, else `<XDG state home>/agency/run/core.sock`.
5. Any other verb is a client call: `agency-core agencies ls`, `agency-core tree`, `agency-core commands ls`. The
   client connects to the socket, reads `commands.schema`, and turns its arguments into one call. It keeps no verb
   list of its own: a command that a plugin registers appears in the client at once. `--json` prints JSON, and
   `--socket` names another socket.
6. `agency-core plugin ls|add|remove` edits a profile (boot's `runPlugin`).
   `agency-core plugin new <name> [--kind service|function|bundle] [--dir <path>]` writes a new package.

`packages/agency/cli/test/e2e.spec.ts` does all of this end to end in a temp folder: it serves a profile, lists two
agencies, sees nine active rows, then stops on SIGTERM and checks that the socket is gone.

## Where the factory floor plugs in

The floor becomes one Cordis plugin, or a bundle of them, added as rows to a profile next to `@agency/bundle-core`.
It meets the core at these points, and only these:

- **Command table.** Inject `commands`, then register each verb as an effect:
  `ctx.effect(() => ctx.commands.register({ name: 'floor.status', summary, params, roles, stream, handler }))`.
  The socket and the client see it immediately and drop it when the plugin unloads. `roles` defaults to
  `['person']` (the role of anyone who connects), and `'*'` admits everyone. `register` refuses a name that is
  already taken.
- **The core socket.** `ctx.commandsSocket.identify(resolver)` lets the floor say who a connecting program is (for
  example, a worker's role) from its `hello`. `ctx.commandsSocket.path` is where the socket is.
- **Storage.** `ctx.storage` holds the backends. The core's profile has `storage-json` with its files under
  `<home>/storages`; `storage-sqlite` is there for a profile that wants it. For typed tables, add the
  `@agency/storage-domain` row and use `ctx.storageDomain`.
- **Agencies.** `ctx.agencies.list()`, `get(id)`, `of(path)` (the agency that holds a path) and `discover()` (with
  the problems it met). This is read-only: the core never writes inside a `.agency`.
- **herdr-core.** Add the row `{ id: hc, name: '@factory-floor/hc/service' }` to get `ctx.hc`; bundle-core has no hc
  row. Every terminal the floor starts goes through `ctx.hc` (`launch`, `input`, `waits`, `attach`, `stream`, ...).
  Its config names the core socket; by default hc's own default, the live core.
- **A second socket**, if the floor ever needs one: `@agency/rpc` (`createControlServer`, `ControlClient`).
- **New plugins:** `agency-core plugin new floor-<name> --kind service|function`.

## Deliberately absent

- **No scheduler.** There is no cron, timer or loop that starts work, and nothing reads `.agency/scheduled`.
  Scheduled workflows stay per agency, and the heartbeat on the NixOS side picks them up.
- **No factory floor.** There are no tickets, workers or brain here. The floor packages are untouched.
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
