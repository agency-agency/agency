# @factory-floor/chat-line-hc

`LineHc`: chat-model's `HcLike` over hc's **plain** transport (line-delimited JSON-RPC 2.0, `hello {generation: 1}`,
no framing). It is Track A's hc path until the floor's hc service lands; C9's `hcAdapter(ctx.hc)` replaces it.

```ts
import { LineHc } from '@factory-floor/chat-line-hc'

const hc = new LineHc({ socket: process.env.HC_SOCKET! })   // throws kind 'refused' outside the sandbox
await hc.call('server.status')
const stop = hc.subscribe({ snapshot(terminals, seq) {}, event(ev) {}, lost(why) {} }, { params: { labels: { 'ff.floor': '1' } } })
```

Rules:
- **Explicit socket only.** It never resolves a socket, never spawns `hc`, never autostarts a core. The constructor
  refuses (`kind: 'refused'`) unless `HC_SANDBOX_ROOT` is set or `FF_CHAT_ALLOW_LIVE=1`. With only
  `HC_SANDBOX_ROOT`, it also refuses `default.sock`, `kitty-hc.sock` and any socket in a runtime dir that has a systemd
  user manager or a D-Bus socket (the live one).
- **One call per connection.** hc serves a plain connection one call at a time, so each call takes its own connection
  from a pool (4 by default). A call's timeout starts when its request is written; a call waiting for a connection is
  unwritten, so its wait running out is a definite failure.
- **Timeouts:** `terminal.send` 75 s, others 10 s. A waiting call (`terminal.wait`, or `wait: true`) whose hc
  `timeout` (seconds) is longer gets that plus 5 s.
- **Never retried.** A timeout, or a connection closed after the write, rejects with `uncertain: true`. An hc error
  reply rejects with `kind = data.kind`, `hint`, `code` and `uncertain: false`. Anything before the write (`no_core`,
  the hello) is `uncertain: false`.
- **Subscribe** runs on its own connection: the snapshot, then events in seq order (seq at or below the last snapshot
  dropped). `missed` is a new snapshot. A close, a non-JSON or oversize line, or 45 s with no line (hc's heartbeat
  is 15 s) calls `lost`, reconnects with backoff (200 ms doubling to 10 s) and delivers a fresh snapshot.

Checks:

```
scripts/with-node pnpm --filter @factory-floor/chat-line-hc run test     # specs against a scripted unix-socket core
NODE=$(nix shell nixpkgs#nodejs_24 nixpkgs#pnpm -c which node)
<overnight>/tools/hc-sandbox.sh -- $NODE packages/chat/line-hc/test/smoke.mjs   # a real private core: status,
#   one subscribe snapshot, a 7501 worker through chat-status, the real Terminal record vs HcTerminalLike
```

`test/contract/` is reserved for the fan-out's contract tests (Y29).
