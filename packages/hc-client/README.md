---
description: "The herdr-core wire client: framed JSON-RPC over the core's unix socket, the event stream and its reducers, generated types for hc 0.1.22, and a test harness for a private core. No Cordis dependency."
kind: "package-reference"
---

# @factory-floor/hc-client

The herdr-core (`hc`) wire client: framed JSON-RPC 2.0, one message per line on the hc socket, the event stream and its reducers, generated types for hc 0.1.22, and a test harness for a private core. Pure wire client: no Cordis dependency; `@factory-floor/hc` (`ctx.hc`) wraps it.

## `HcConnection`

`HcConnection` opens one line to the core: `hello()` (the handshake: protocol generation, core identity, methods and features), `call(method, params, options)` for any hc method, and `open(method, params, handlers)` for the two streams (`terminal.attach`, `events.subscribe`). Per-method timeouts (`methodTimeoutMs`): waits get their `timeout` plus slack, a send without wait 70 s, everything else 10 s; a timed-out call ends the line only when nothing was heard since it was sent. The connection reconnects on the next call after the line ends. A channel handler (`onData`, `onClose`) that throws never ends the line: the error goes to the `onHandlerError` option, or without one is rethrown from a microtask, so it is not swallowed. Errors are `HcError { kind, uncertain, hint?, code? }`: `HcReplyError` is hc saying no (`data.kind`: `not_found`, `blocked`, `status_mismatch`, `name_taken`, …), always `uncertain: false`; a timeout, a line that ended, or an abort after the request was written is `uncertain: true` — read before any retry. Local kinds: `closed`, `timeout`, `bad_frame`, `bad_hello`, `no_core`, `live_core_refused`, `aborted`, `incompatible`.

## Transports

- `socketTransport(socket)` — the default transport: straight to the core's unix socket, never starting a core. With none listening, calls fail (`no_core`) and the next call connects again.
- `spawnTransport(bin, env)` — runs a command that reaches a remote core's `herdr-core connect`; this is what starts a core: use it only where that is intended.

## `coreSocket`

`coreSocket()` resolves where the core listens: `HC_SOCKET`, config.toml `socket`, else `$XDG_RUNTIME_DIR/herdr-core/<HC_SESSION|default>.sock`; socket paths are checked against the 107-byte limit.

## Events

- `openEventStream(hc, handlers, params?, credit?)` — the raw framed reader: `event(ev, seq)`, `resync(missed)`, `tooLong()`, and optionally `heartbeat(seq)` and `heard()`; result `{ seq, terminals, channel }`.
- `followEvents(hc, { snapshot(terminals, seq, hello), event(ev, seq), lost?(why) }, { params?, silenceMs? })` — subscribes, hands a snapshot, then only newer events; after any doubt (a bare resync, a closed channel, 45 s of silence, a line too long, the core gone) it calls `lost`, subscribes again with backoff and hands a fresh snapshot.
- `EventLines` — the herdr-app `EventLines` reducer of what a follower saw; `follower.table` is the terminals it knows.

## Compatibility

- `check(hello, uses, features, min)` — whether a core's hello can serve a client: protocol generation 1, version at least the minimum (`0.1.22`), every method in `uses`, every feature in `features`.
- `assertCompatible(hello)` — `check` as an `HcError` (`incompatible`) the caller can log and stop on.
- `FLOOR_USES` — what the floor calls on the core: `server.status`, `terminal.run`, `terminal.list`, `terminal.get`, `terminal.kill`, `terminal.rm`, `terminal.label`, `terminal.read`, `terminal.send`, `terminal.wait`, `terminal.keys`, `terminal.interrupt`, `events.subscribe`, `doc.get`, `doc.set`.
- `AGENCY_USES` — `FLOOR_USES` plus what the agency's own clients call: `terminal.keep`, `terminal.put`, `terminal.attach`, `machine.exec`, `file.read`, `file.write`, `file.edit`, `machine.list`, `machine.connect`, `rpc.discover`.

## Environment

- `launchEnv(env)` — the environment a started core runs in: this process's own variables stripped (`SERVER_ENV`, the askpass pair, what names the launching terminal), PATH and the core's own `HC_*`/`XDG_*` kept.
- `LAUNCH_BOUND` — names that name the launching terminal or session rather than the user: `HC_TERMINAL_ID`, `HC_TERMINAL_SOCKET`, `HC_SCOPE`, `SSH_TTY`, `SSH_CONNECTION`, `SSH_CLIENT`, the two variables of the pane multiplexer the fleet does not use, `STY`, `WINDOWID`.

## Generated types

- `schema/hc.openrpc.json` — the hc 0.1.22 OpenRPC schema (verbatim from herdr-core; it equals `rpc.discover` of the fleet binary).
- `HC_METHODS` — all 36 methods in schema order; `HcMethods` — each method with its params, result and the error kinds its schema lists; `HcMethod` — the union of method names. Regenerate with `scripts/with-node node packages/hc-client/scripts/gen-types.ts` (`--check` verifies).

## Testing (`@factory-floor/hc-client/testing`)

`@factory-floor/hc-client/testing` is the one helper for a test's own herdr-core: `assertPrivateRuntime()` (refuses outside `~/.local/bin/runtime-test`), `startTestCore({ bin?, env?, config? })` (a private core of the fleet binary under its own `/var/tmp/ff-hc-<pid>-<n>` folder, `HC_SETTLE_MS=0`; `core.connect()`, `core.hc(args)`, `core.stop()` → a `StopReport`), `isolatedHcEnv`, `isolationProblem`, `stopTestCores`, `corePids`, `testHcBin` (`FLOOR_TEST_HC_BIN`, else the fleet binary), `TEST_CONFIG`, `StopReport`, `stoppedCleanly`.

Runtime specs are `*.rt.spec.ts`, run with `./check-runtime`: each calls `assertPrivateRuntime()` first, then `startTestCore()`, starts its own core, and stops it in `afterAll`, failing on any process, socket or folder left behind. A core started by a test is never the user's live core: `liveCoreRefused` refuses it in any test process.
