# @factory-floor/chat-plugin

The `chat` Cordis plugin (plan P3 C9; orchestrator resolutions 15-17), headless since T7b. It builds one `ChatService`
(`@factory-floor/chat`) over the floor's `hc` service, provides it as `ctx.chat`, hooks the floor's launch seam, and adds
`chat.ls` and `chat.read` to the core's command table (`agency chat ls`, `agency chat read <worker> [--prompts n]
[--before cursor]`; for a person, a worker is refused). It imports no web page and no web server: `test/headless.spec.ts`
walks its module graph and fails if it reaches `chat-web`, `webserver`, `esbuild` or another harness's reader.

The page is a second plugin in the same package, `@factory-floor/chat-plugin/web` (named `chat-web`, injecting `chat`,
`store` and, to mount, `webServer`).

`@factory-floor/bundle-chat` is in `DEFAULT_BUNDLES`. It has two rows and requires nothing: when chat cannot start, the
floor keeps running and the launcher reports the row.

```yaml
- id: chat                       # on; approvals false (no page answers a card, and the floor's Claude recipe opens every permission)
  name: '@factory-floor/chat-plugin'
  config: { approvals: false }
- id: chat-web                   # off: a profile with bundle-web turns it on
  name: '@factory-floor/chat-plugin/web'
  disabled: true
```

## Row

```yaml
- id: chat
  name: '@factory-floor/chat-plugin'
  config: {}            # every key has a default
```

| Key | Default | Meaning |
|---|---|---|
| `stateDir` | `<store state dir>/chat` | The chat folder: the approval hub in `approvals/`, the page client in `client/` |
| `readers` | `[claude, codex]` | The harness readers, by id, in the order tried. An unknown id fails the row |
| `approvals` | `true` | The private per-launch approval hook (`--settings`) for Claude 2.1.286 or newer |
| `caller` | `floor:chat` | hc's ledger name for chat sends and label writes |
| `livePollMs` | `1000` | The live preview's screen read interval for a followed worker labelled `floor.chat.live=1`; 0 is off |

The `chat-web` row takes `stateDir` (as above, for the client), `base` (`/chat`), `client` (`true`: build the page client into
`<stateDir>/client` at start with chat-web's esbuild recipe; false serves chat-web's own `dist/client`, which is not
committed) and `allowedHosts` (`[]`: Host header values the page accepts besides the loopback names).

The plugin injects `hc`, `store` and `commands`. It is a function plugin (named `name`, `inject`, `Config`, `apply`; no default
export).

## What it does

- **hc.** `hcAdapter(ctx.hc)` gives chat code its `HcLike`: `call` is `ctx.hc.call` and `subscribe` is one consumer of
  the service's one shared stream. There is no second connection and no second subscription.
- **Launch.** A `floor/worker-launch` listener decorates each launch in place, then calls `next()`:
  - `ctx.chat.prepareLaunch` runs the harness reader (Claude: `--session-id <uuid>` right after `claude`) and the
    approval hub (`--settings <private file>` under `<stateDir>/approvals`);
  - the recipe's `harness` is passed on only when a reader has that id; a `node <script>` argv of such a harness is a
    wrapper, decorated after its script;
  - a recipe whose argv reads `{sessionId}` always leaves with `launch.binding.sessionId`, which the executor fills in.
    For a Claude recipe the plugin also puts the transcript path on the binding;
  - what the reader learned goes on `launch.binding` (`sessionId`, `transcriptPath`, `configDir`). The config dir is
    the launch env's `CLAUDE_CONFIG_DIR`, else `~/.claude`, so a recipe should set it;
  - a failure of its own is logged and the launch runs undecorated. The executor's own failure (from `next`) is not
    caught.
- **Bind.** On `floor/worker-started` the plugin calls `ctx.chat.bind(worker, ref)` with the ref of that launch, or,
  for a worker the floor resumed, the ref its WorkerView carries. `bind` writes the chat labels through
  `terminal.label`.
- **Forget.** On `floor/worker-ended` the approval hub forgets the requests the worker still held.
- **Web.** `mountChat(ctx.webServer, ctx.chat)` registers the one prefix route `/chat`, with the web server's default
  auth (anonymous on loopback); the route goes with the web server.

## Not done here

- The launch on a wrapper never reads the wrapped agent's version, so a `node fake-claude.mjs` launch gets no approval
  hook (the hub needs a version). A real `claude` argv0 does.
- The plugin keeps no index of hand-started sessions (C13).

## Specs

| File | What |
|---|---|
| `test/hc-adapter.spec.ts` (3) | call passthrough with options, errors unchanged, one subscription per subscribe |
| `test/plugin.spec.ts` (16) | exports, one subscription and dispose, unknown reader; the waterfall: Claude argv0, approvals on and off, `{sessionId}` for Claude and for a harness with no reader, a node wrapper, a shell launch untouched, a throwing decorate, the executor's failure; bind on worker-started (launched and resumed), no bind when nothing is known; forget on worker-ended |
| `test/floor.rt.spec.ts` (1, runtime) | the whole floor on a private core (`./check-runtime`): bundle-base, bundle-web and bundle-chat, a `fake-claude` recipe as `--session-id {sessionId}`; a person's accept launches it through the waterfall, the chat labels and the binding (`ps`) carry the session, and the page's send gets the answer onto the page |
| `test/compose.spec.ts` (1) | `bin/agency serve` with `bundle-chat`, a store, a stand-in hc row and the web server on port 0: `/chat/api/workers` is 200, the page carries the CSP, its client script is served |
