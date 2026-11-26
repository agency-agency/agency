# @factory-floor/hc-client

The herdr-core (`hc`) wire client: framed JSON-RPC over the core's unix socket, the event stream and
its reducers, status rules, generated types for hc 0.1.22, and a test harness for a private core. No
Cordis dependency; `ctx.hc` (`packages/hc`, F11) wraps it. Lineage: `LINEAGE.md` (Ovis `741a7f1d`,
herdr-core `v0.1.22`, herdr-app `3e6d564`).

## Connecting

```ts
import { connectHc, followEvents, HcError } from '@factory-floor/hc-client'

const hc = connectHc()            // HC_SOCKET, config.toml `socket`, else $XDG_RUNTIME_DIR/herdr-core/<HC_SESSION|default>.sock
const hello = await hc.hello()    // { version, core: {id, name}, methods, features }
const t = await hc.call('terminal.run', { argv: ['sh'], labels: { 'floor.id': 'm1' }, no_parent: true })
await hc.call('terminal.send', { terminal: t.address, text: 'hi' }, { timeoutMs: 75_000, signal })
```

- The default transport (`socketTransport`) **never starts a core**. With none listening, calls fail with
  `HcError` kind `no_core` and the next call connects again. `spawnTransport(bin, env)` runs
  `herdr-core connect`, which does start one: use it only where that is intended.
- Errors: `HcError { kind, uncertain, hint?, code? }`. `HcReplyError` (a subclass) is hc saying no
  (`data.kind`: `not_found`, `blocked`, `status_mismatch`, `name_taken`, …), always `uncertain: false`.
  A timeout, a line that ended or an abort after the request was written is `uncertain: true`: read
  before any retry. Local kinds: `closed timeout bad_frame bad_hello no_core live_core_refused aborted incompatible`.
- Timeouts are per method (`methodTimeoutMs`): waits get their `timeout` plus slack, a send without wait
  70 s, everything else 10 s. A timed-out call ends the line only when nothing was heard since it was sent.
- `assertCompatible(hello)` (compat.ts): generation 1, version ≥ 0.1.22, every method in `FLOOR_USES`.

## Events

- `followEvents(hc, { snapshot(terminals, seq, hello), event(ev, seq), lost?(why) }, { params?, silenceMs? })`
  subscribes, hands a snapshot, then only newer events; after any doubt (a bare resync, a closed channel,
  45 s of silence, a line too long, the core gone) it calls `lost`, subscribes again with backoff and
  hands a fresh snapshot. `follower.table` is the herdr-app `EventLines` reducer of what it saw.
- `openEventStream(hc, handlers, params?, credit?)` is the raw Ovis reader; `EventLines` the reducer;
  `coreModel({ firstTurn?, labels? })` turns snapshot and events into `CoreChange`s (a turn decides done) and keeps
  each terminal's facts (`terminal(address)`, `terminals()`: `CoreTerminal`), with hc's seq and the subscription's label
  filter; `terminalShown` and `terminalAgent` read one. chat-status's `StatusModel` is a view over it.
- Status rules: `agentStatusOf` (error is `unknown`, never done), `shownStatusOf` / `shownStatusOfWord`
  with the shared `herdr.seen` label (`SEEN_LABEL`), `reportedFacts`, `paneAgent`, `keyBytes`.

## The chat track's `HcLike` (P3)

`HcLike.call` is `hc.call` (cast the method name); its errors already carry `kind` and `uncertain`.
`HcLike.subscribe(h)` is:

```ts
const subscribe = (h) => {
  const f = followEvents(hc, {
    snapshot: (terminals, seq) => h.snapshot(terminals.map((t) => ({ ...t, id: t.address })), seq),
    event: (ev, seq) => h.event({ ...ev, ...(seq !== null ? { seq } : {}) }),
    lost: (why) => h.lost?.(why),
  })
  return () => f.stop()
}
```

## Tests against a real core

`@factory-floor/hc-client/testing`: `assertPrivateRuntime()` (refuses outside `~/.local/bin/runtime-test`),
`startTestCore({ bin?, env?, config? })` (a private core of the fleet binary under `/var/tmp/ff-hc-<pid>-<n>`,
`HC_SETTLE_MS=0`; `core.connect()`, `core.hc(args)`, `core.stop()` → a `StopReport`), `isolatedHcEnv`,
`isolationProblem`, `stopTestCores`, `corePids`, `testHcBin` (`FLOOR_TEST_HC_BIN`, else
`/etc/profiles/per-user/tom/bin/herdr-core`). Runtime specs are `*.rt.spec.ts` and run with
`./check-runtime`.

`test/conformance/` ports herdr-core's own behaviour tests `m0`, `m3`, `m4` and `m5` (v0.1.22) to that harness:
the protocol, status and events, send/keys/interrupt and wait, as the pinned binary does them, driven through
this client. Each test gets a core of its own and fails on any process left after the stop. A binary bump
must keep them green: `./check-runtime packages/hc-client/test/conformance/`. The cases not ported are listed
at the end of each file with the reason.

Regenerate the types after a schema bump: copy herdr-core's `schema/hc.openrpc.json` into `schema/`, then
`scripts/with-node node packages/hc-client/scripts/gen-types.ts` (`--check` verifies).
