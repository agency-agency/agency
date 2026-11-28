---
description: "The floor's hc Cordis service: one connection to herdr-core, the named typed methods for its 36 methods, the shared terminal event feed, and typed errors for specs and runtime."
kind: "package-reference"
---

# @factory-floor/hc

The floor's view of herdr-core (`hc` 0.1.22): one connection to the core's unix socket (never starting it), the `HcPort` the domain code takes, its typed errors, the `floor.*` labels, the adapter over `@factory-floor/hc-client`, the one shared event feed, the named typed methods for every hc method (the facets), and the `hc` Cordis service (`@factory-floor/hc/service`, default export `HcService`). The service never starts a core; with none it stays active, `connected` is false, and it follows the core once one is up.

## Service (`@factory-floor/hc/service`)

`service.ts` default-exports `HcService` and nothing else; the row a profile names is `@factory-floor/hc/service`. After `ctx.plugin(HcService, config)` the service is `ctx.get('hc')` (an optional service read with `ctx.get`), and every registration is `ctx.effect(() => ...)`.

**Config** (`Config`; every field has a default or is optional):

| Field | Meaning |
| --- | --- |
| `transport` | `'socket'` (default): the core's unix socket, never starting a core. `'spawn'`: a command that reaches a remote core's `herdr-core connect`. |
| `socket` | The core socket; default as hc resolves it (`HC_SOCKET`, config.toml `socket`, `$XDG_RUNTIME_DIR/herdr-core/<session>.sock`). |
| `bin` | `spawn` only: the program reaching a remote core (ssh). Never this host's `herdr-core`. |
| `args` | `spawn` only: the program's arguments (`['connect']` by default). |
| `callerName` | hc's `caller` for `port` (`floor:<master id>` by policy); unset, hc's calls carry none. `portAs` gives another. |
| `timeoutMs` | Every call's least wait (default `10_000`; hc-client's per-method timeouts are longer where hc waits longer). |
| `silenceMs` | No event and no heartbeat for this long: the stream is dead (default `45_000`; hc's heartbeat is every 15 s). |
| `backoffMinMs`, `backoffMaxMs` | Reconnect backoff (defaults `250`, `5_000`). |
| `recheckMs` | After refusing an incompatible core, how long before looking again (default `30_000`). Calls stay refused until a compatible snapshot is in. |

**Members**:

- `port: HcPort` — the port over the connection, with hc caller `callerName`; `portAs(caller)` gives another caller's port.
- `portAs(caller: string | undefined): HcPort` — one port per caller; its calls carry that caller (`floor:<master id>` per actor).
- `call<M>(method, params?, options?): Promise<...>` — any hc method over `connection.call`; errors are `HcError { kind, uncertain, hint }`. While the floor refuses an incompatible core, every call is refused unsent as `HcError` `incompatible`, as the port and the facets are.
- `subscribe(on: HcFeedHandlers): () => void` — one consumer of the shared stream: `snapshot` once a core is followed and after every gap, `event` in between, `lost` when the stream goes; ends with the plugin that subscribed.
- `terminals(): HcTerminal[]` — the terminals as the shared stream has them, empty while no core is followed.
- `terminal(address: string): HcTerminal | undefined` — one terminal by address or name.
- `get state(): HcConnectionState` — whether the service follows a core, which, and why not.
- `get connected(): boolean` — whether a core is followed right now.
- `get endpoint(): string` — the socket (or spawn command) the floor reaches hc at.
- `get connection(): HcConnection` — the one `HcConnection` to the core; it reconnects on the next call after the line ends.

## Facets & Helpers

Named typed methods for the rest of hc's schema, each over the same connection, gate and caller as `port`:

- `launch(req: HcLaunchRequest): Promise<HcLaunchResult>` — `terminal.run` with its whole surface (`hc.launch`; `facets/launch.ts`).
- `input.keys(terminal, keys)` — `terminal.keys` (`hc.input`; `facets/input.ts`).
- `input.interrupt(terminal, timeoutS?)` — `terminal.interrupt` (`hc.input`).
- `keep(terminal, keep)` — `terminal.keep` (`hc.keep`; `facets/lifecycle.ts`).
- `put(terminal, name, data)` — `terminal.put`, one file of at most 8 MiB into the terminal's directory (`hc.put`).
- `waits.wait(terminal, opts?)` — `terminal.wait` (`hc.waits`; `facets/wait.ts`).
- `waits.children(parent, mode, timeoutS?)` — `terminal.wait` with `children: 'any' | 'all'` (`hc.waits`).
- `waits.screen(terminal, lines?)` — `terminal.read` (`hc.waits`).
- `exec(req: HcExecRequest): Promise<HcExecResult>` — `machine.exec`, one command to its end, bytes in and out (`hc.exec`; `facets/exec.ts`).
- `files.read(path, opts?)`, `files.write(path, data, opts?)`, `files.edit(path, edits, opts?)` — `file.read`, `file.write`, `file.edit` (`hc.files`; `facets/files.ts`).
- `docs.get(name, on?)`, `docs.set(name, value, version, on?)`, `docs.remove(name, version, on?)`, `docs.update(name, change, opts?)`, `docs.watch(names, on)` — `doc.get`, `doc.set`, `events.subscribe` (`hc.docs`; `facets/docs.ts`; `watch` ends with the plugin that opened it).
- `machines.list()`, `machines.connect(machine)` — `machine.list`, `machine.connect` (`hc.machines`; `facets/fleet.ts`; read-only: no add, rename or rm).
- `server.status()`, `server.discover()` — `server.status`, `rpc.discover` (`hc.server`; `facets/fleet.ts`; read-only: no stop or restart).
- `attach(terminal, opts, handlers): Promise<HcAttachment>` — `terminal.attach` as a typed channel; detaches when the plugin that opened it unloads (`hc.attach`; `facets/attach.ts`).
- `stream(filter, on): Promise<HcSubscription>` — `events.subscribe` with all four filters (`labels`, `terminal`, `children_of`, `docs`) on a channel of its own (`hc.stream`; `facets/stream.ts`).
- `runProgram(port: HcPort, spec: ProgramSpec): Promise<ProgramOutcome>` — `packages/hc/src/program.ts`: one program as a labelled terminal, to its end, in DSH's job words (`completed` / `failed` / `killed`), over `port`.

A handler given to `subscribe`, `stream`, `docs.watch` or `attach` that throws is logged (`an hc listener failed`), and the facet that called it goes on. The service also hands the connection that log as `onHandlerError`, so no consumer's throw ends the shared line.

## Events

All 16 Cordis events the feed tells, each right after the `hc/event` that carries it:

- `hc/event(event, terminal)` — every event of the shared stream after a snapshot, in order, with the terminal as it is after it.
- `hc/created(terminal)` — a terminal appeared.
- `hc/status(terminal, data)` — a program's OSC 7501 report replaced its status and records.
- `hc/turn(terminal, data)` — a turn ended; `data.state` is the word it ended on (null when the status cleared or the program exited).
- `hc/finished(terminal, data)` — a terminal's program ended.
- `hc/removed(address, last)` — a terminal's record was removed (`last` is the terminal as it was).
- `hc/missed(snapshot)` — a fresh snapshot replaced everything the stream had said (the first one, and every one after a gap).
- `hc/connection(state)` — the floor started or stopped following a core (`coreChanged`: a new core, whose addresses start again).
- `hc/lost(terminal, data)` — a kept terminal lost its program and awaits recovery as a shell.
- `hc/restarted(terminal)` — a kept terminal restarted with a fresh shell.
- `hc/keep(terminal, data)` — a terminal's keep-alive flag changed.
- `hc/title(terminal, data)` — a terminal's title changed.
- `hc/labels(terminal, data)` — a terminal's labels changed (with the matching record when it newly matches the filter).
- `hc/size(terminal, data)` — a terminal's grid size changed.
- `hc/foreground(terminal, data)` — a terminal's foreground process changed.
- `hc/doc(data, machine?)` — a stored document changed.

## Errors

`HcPortError` (`kind`, `hint`, `method`, `uncertain`) and its subclasses; `hcError(kind, message, options)` maps any hc `data.kind` to its class, else to `HcPortError`. `kind` is `HcErrorKind`, the closed list `HC_ERROR_KINDS`: every kind the 0.1.22 schema names (the typecheck fails when the schema adds one the list lacks), this side's own, and `unknown` for a kind a newer hc sends, whose word is then kept in the message. `portError(error, method)` turns what an hc-client call threw into the port's error. `uncertain` is true when the outcome is unknown (a timeout, or a lost connection after the request was written); such a call is never retried.

- `HcNameTaken` — a live terminal already has this name (`name_taken`).
- `HcBlocked` — the program shows a dialog (`permission`, `question` or `auth`); nothing was typed (`blocked`).
- `HcStatusMismatch` — a send's `if` did not hold; nothing was typed (`status_mismatch`).
- `HcFinished` — the terminal's program has ended (`finished`).
- `HcUnavailable` — the core is recovering the terminal, or cannot do this right now (`unavailable`).
- `HcNoCore` — no core listens on the socket (ENOENT or ECONNREFUSED); the floor never starts one (`no_core`).
- `HcLive` — `rm` of a terminal whose program still runs: kill it first (`live`).
- `HcNotFound` — no such terminal or machine (`not_found`).
- `HcUncertain` — the request may have been carried out; no answer came; never retried (`uncertain`).

## Coverage

Every one of hc's 36 methods (`packages/hc-client/schema/hc.openrpc.json`, hc 0.1.22) is accounted for exactly once: 27 through a named member (`via`) and 9 raw-only, reached through `ctx.hc.call` / `port.call` instead of a facet.

| Method | Via | Why |
| --- | --- | --- |
| `hello` | via `port.hello` | Handshake the port answers with |
| `server.status` | via `server.status` | The core's identity, version, pid, holders and counts |
| `server.stop` | rawOnly | Forbidden from an agent session by fleet policy; a session stops the core only raw, through `hc.call('server.stop')` |
| `server.restart` | rawOnly | Forbidden from an agent session by fleet policy; reached raw through `hc.call('server.restart')` |
| `terminal.run` | via `launch` | `terminal.run` with the full parameter and result surface |
| `templates.list` | via `port.templates` | The core's templates |
| `terminal.list` | via `port.list` | Live terminals (finished ones too with `all`) |
| `terminal.get` | via `port.get` | One terminal by address or name; `not_found` → undefined |
| `terminal.kill` | via `port.kill` | Hangup, then terminate, then kill |
| `terminal.rm` | via `port.rm` | Finished terminals only; a live one raises `HcLive` |
| `terminal.keep` | via `keep` | Keep a finished terminal, or stop keeping it |
| `terminal.label` | via `port.label` | Replace one label (`key: ""` removes it) |
| `terminal.read` | via `waits.screen` | The terminal's screen (`terminal.read`) |
| `terminal.attach` | via `attach` | `terminal.attach` as a typed channel |
| `terminal.send` | via `port.send` | Type text into a live terminal |
| `terminal.wait` | via `waits.wait` | Wait for a turn, exit, output or timeout |
| `terminal.keys` | via `input.keys` | Send keys to a terminal |
| `terminal.interrupt` | via `input.interrupt` | esc or ctrl+c; whether it stopped, exited or is still working |
| `terminal.put` | via `put` | One file of at most 8 MiB into the terminal's directory |
| `terminal.put_begin` | rawOnly | Between-cores chunked transfer protocol; the floor puts whole files with `put`, the chunk calls stay raw via `hc.call` |
| `terminal.put_chunk` | rawOnly | Between-cores chunked transfer protocol; stays raw via `hc.call` |
| `terminal.put_finish` | rawOnly | Between-cores chunked transfer protocol; stays raw via `hc.call` |
| `terminal.put_abort` | rawOnly | Between-cores chunked transfer protocol; stays raw via `hc.call` |
| `machine.exec` | via `exec` | One command to its end, bytes in and out |
| `file.read` | via `files.read` | Lines of a file on a machine |
| `file.write` | via `files.write` | Write a file on a machine |
| `file.edit` | via `files.edit` | Replace exact old text, found exactly once, in a file |
| `doc.get` | via `docs.get` | A stored document's value and version (`doc.get`) |
| `doc.set` | via `docs.set` | Create or replace a stored document (`doc.set`) |
| `events.subscribe` | via `stream` | `events.subscribe` with all four filters on a channel of its own |
| `machine.add` | rawOnly | Fleet topology is host-managed, not agency-managed; raw via `hc.call('machine.add')` |
| `machine.list` | via `machines.list` | The machines this core knows |
| `machine.connect` | via `machines.connect` | Connect to one known machine |
| `machine.rename` | rawOnly | Fleet topology is host-managed, not agency-managed; raw via `hc.call('machine.rename')` |
| `machine.rm` | rawOnly | Fleet topology is host-managed, not agency-managed; raw via `hc.call('machine.rm')` |
| `rpc.discover` | via `server.discover` | The core's OpenRPC schema (`rpc.discover`) |

### Raw-only methods

The 9 raw-only methods have no facet: the floor reaches them through `ctx.hc.call(method)` (`port.call`) on the shared connection, and only where policy allows:

- `server.stop`, `server.restart`: forbidden from an agent session by fleet policy; a session stops or restarts the core only raw.
- `terminal.put_begin`, `terminal.put_chunk`, `terminal.put_finish`, `terminal.put_abort`: the between-cores chunked transfer protocol; the floor puts whole files with `put` (`terminal.put`), so the chunk calls stay raw.
- `machine.add`, `machine.rename`, `machine.rm`: fleet topology is host-managed, not agency-managed.

## Testing

Level 1 unit specs (`test/*.spec.ts`, vitest) run with no core at all:

- `FakeHc` (`packages/hc/src/fake.ts`, over `fake-types.ts`, `fake-program.ts`, `fake-streams.ts` and `fake-waiters.ts`): an in-memory `HcPort` that keeps hc's rules — addresses never reused on one core, names only among live terminals, `blocked` checked before `if` (and `if` holds even under `force`), `turn` rising each time the status leaves `working`, `seq` rising per event and restarting with each core process. Specs drive the programs inside through `FakeTerminal` and script failures, core restarts, a dropped connection and a stalled subscriber (`missed`).
- `FakeHcCaller` (`packages/hc/src/fake-caller.ts`): an in-memory `HcCaller` answering doc, file, exec, machine, terminal, server and `rpc.discover` calls; everything else is `unavailable`.
- `scripted` (`packages/hc/test/scripted.ts`): an `HcCaller` that records every call and answers from a script, for the facets' parameter surface.

Under Vitest `liveCoreRefused` is true, so the live socket is never touched: a test process that asks for the user's own hc core is refused (`refusal.ts`).

Level 2/3 runtime specs (`*.rt.spec.ts`) run under `~/.local/bin/runtime-test` (`./check-runtime`): each calls `assertPrivateRuntime()` first, then `startTestCore()` for a private core of the fleet 0.1.22 binary in its own folder (`HC_SETTLE_MS=0`), boots the service socket-only with no core and follows the private core, and stops the core in `afterAll`, failing on any pid, socket or folder left behind.
