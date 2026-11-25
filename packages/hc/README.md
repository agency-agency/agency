# @factory-floor/hc

The floor's view of herdr-core (`hc`): the `HcPort` the domain code takes, its typed errors, the `floor.*` labels,
the adapter over `@factory-floor/hc-client`, the one shared event feed, and the `hc` Cordis service.

| Entry | What |
|---|---|
| `@factory-floor/hc` | `HcPort` and records, errors (`HcBlocked`, `HcNoCore`, `HcUncertain`, …), labels, `createHcPort`, `HcFeed`, types `HcService`, `HcServiceConfig` |
| `@factory-floor/hc/service` | the `hc` service (default export): the row a profile names |
| `@factory-floor/hc/fake` | `FakeHc`, the in-memory `HcPort` for specs |

## The `hc` service

Row: `{ id: hc, name: '@factory-floor/hc/service', config: { socket?, callerName? } }`. It never starts a core. With
none, it stays active, `ctx.hc.connected` is false, and it follows the core once one is up.

- `ctx.hc.port`: the `HcPort` (hc caller `callerName`); `ctx.hc.portAs('floor:<master id>')` for another caller.
- `ctx.hc.call(method, params?, opts?)`: any hc method (`HcConnection.call`); errors are `HcError {kind, uncertain, hint}`.
- `ctx.hc.subscribe({ snapshot(terminals, seq), event(ev), lost?(why) })`: one consumer of the shared stream; returns
  the unsubscribe, and ends with the plugin that subscribed.
- `ctx.hc.state` (`{connected, core, coreChanged, why, since, endpoint}`), `ctx.hc.terminals()`, `ctx.hc.terminal(address)`.
- Cordis events: `hc/event(event, terminal)`, `hc/created(terminal)`, `hc/status(terminal, data)`,
  `hc/turn(terminal, data)`, `hc/finished(terminal, data)`, `hc/removed(address, last)`, `hc/missed(snapshot)` (every
  snapshot: `why: 'start'` first, then after each gap), `hc/connection(state)` (on each change of `connected`).

A core stopped and started again with the same state directory keeps its core id (measured on 0.1.22): its terminals
are gone, yet `coreChanged` is false. Reconcile from `hc/missed`, not from the core id alone.

## The chat track's `HcLike` (P3 §3.2)

```ts
const hcLike = (hc: HcService): HcLike => ({
  call: (method, params, opts) => hc.call(method as HcMethod, params as never, opts) as Promise<never>,
  subscribe: (h) => hc.subscribe(h as HcFeedHandlers),
})
```

Terminals carry `address`, as `HcTerminalLike` does; events carry `seq`; errors carry `kind` and `uncertain`.
