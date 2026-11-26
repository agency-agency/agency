# @factory-floor/chat-web

The bare `/chat/<worker>` debug page over a `ChatApi` (plan P3 C8, HTTP surface §3.3). No design work: system fonts,
one small stylesheet, vanilla DOM. In build order: Render (Words, read-only), Follow (SSE), Send (a textarea, the Send
button, the pending list, Interrupt), Approvals (a card with Allow and Deny). It marks the worker seen when the page
is visible and scrolled to the end.

## Server

```ts
import { createChatHandler, mountChat } from '@factory-floor/chat-web'
const handler = createChatHandler(api, { base: '/chat' })      // (req, res) => Promise<void>
const dispose = mountChat(ctx.webServer, api)                  // registers the one prefix route /chat
```

Options: `base` (default `/chat`), `assetsDir` (default this package's `dist/client`), `heartbeatMs` (15 000),
`indexPollMs` (2 000; the index stream's poll of a ChatApi without `followWorkers`), `allowedHosts` (Host values
accepted besides the loopback names), `log`.

| Route | What |
|---|---|
| `GET /chat/` | the index (C13): every worker as a link with its status, blocked kind and unseen mark. Order: blocked, done unseen, working, idle, then unknown and closed. Server-painted, then kept live by `client/index.ts` (the manifest's `index` entry) |
| `GET /chat/api/events` | the index's SSE (C13): `event: ready`, then `WorkersEvent`s: all cards, each changed card, `gone`. From `ChatApi.followWorkers`; a ChatApi without it is polled every `indexPollMs` |
| `GET /chat/<worker>` | the page: a `#chat` shell with `data-base` and `data-worker`; CSP of §3.3, `X-Frame-Options: DENY` |
| `GET /chat/_/<asset>` | a flat file name from `dist/client` (hashed names are cached immutable); anything else 404 |
| `GET /chat/api/workers` | `WorkerCard[]` |
| `GET /chat/api/<worker>/snapshot?before=&limit=` | `ChatSnapshot`; a stale cursor is 409 `history_changed` |
| `GET /chat/api/<worker>/events` | SSE: `event: ready` first (`resync: true` after a Last-Event-ID), then one `data:` per `ChatEvent`; a conversation event has `id: <rev>`; `: hb` every 15 s; `gone` ends the stream |
| `POST /chat/api/<worker>/send` | `{text, clientId, mode?}` → the `SendReceipt`; empty or over `CHAT_MESSAGE_MAX` is 400 `refused` (`EMPTY_PROMPT`, `PROMPT_REFUSED`) |
| `POST /chat/api/<worker>/interrupt`, `/seen` | `{ok: true}` |
| `POST /chat/api/<worker>/cancel` | (C14) `{clientId}` → `{ok: true}` when a `queued` or `held` send was taken back; 409 `not_cancellable` when it was typed, settled or unknown; 503 `unavailable` for a ChatApi without `cancel` |
| `POST /chat/api/<worker>/approvals/<id>` | `{decision: 'allow' \| 'deny'}` → `{ok: true}` |

`<worker>` is the WorkerCard's `worker` (the hc terminal name) or its `id` (the address).

Guards, in order:
- every request: a loopback peer and a loopback Host (`127.x`, `localhost`, `[::1]`, or `allowedHosts`), else 403;
- API reads and POSTs: an absent or same-origin `Origin`, and `Sec-Fetch-Site` absent, `same-origin` or `none`, else 403;
- POSTs: `x-ff-chat: 1` (403), `content-type: application/json` (415), a body of 64 KiB or less (413, declared or
  streamed), a JSON object (400).

Error mapping (`errorStatus`) reads an error's `code` (or an hc error's `kind`, or the class name):
`history_changed` 409, `unknown_worker` / `unknown_approval` / `not_found` 404, `bad_request` 400, `unavailable` 503,
anything else 500 `internal` (logged, message not sent). `HistoryChangedError`, `UnknownWorkerError` and `ChatError`
are exported for ChatService to throw.

## The rev contract (for ChatService, C7)

Every `conversation` event carries `rev` = the previous rev + 1, and `ChatSnapshot.rev` is the rev of the last
change folded into the snapshot. The page drops an event with `rev <= state.rev`, applies `rev = state.rev + 1`, and
on a larger rev marks itself stale and refetches the snapshot. It also refetches after every SSE reconnect.

## Client

- `client/` is the browser half (DOM, its own `tsconfig.client.json`, kept out of the workspace program so no other
  package sees the DOM lib). `build.mjs` bundles it with esbuild 0.28.2 into `dist/client` (ESM, splitting, hashed
  names, `manifest.json`). Words is its own chunk; its Wasm compiles under `'wasm-unsafe-eval'`. If Words cannot load,
  prose is shown as plain text and the page says so.
- `src/client/` is the pure logic, covered by Node specs: `reducer.ts` (`applyEvent`, `applyEarlier`, the page's own
  sends), `rows.ts` (one Row per turn), `view.ts` (the words the page shows), `work-blocks.ts` and `chat-rows.ts`
  (ripped from Ovis), `words-options.ts`, `markdown-html.ts`, and `index-page.ts` (the index order, its words, the
  `WorkersEvent` reducer and payload check; the server's first paint uses the same order).
- `client/index.ts` is the index page's script. It is a second esbuild entry, so the worker page's bundle does not
  grow. It keeps one row per worker and moves a row only when its rank changes. The tab title counts the blocked
  workers plus the unseen finishes. Opening a worker's page and reading to the end posts seen, which writes `herdr.seen`.
- Only assistant prose goes through Words, and only through the formatted path (`createDomRenderer` in the page,
  `createHtmlRenderer` in Node) with `WORDS_OPTIONS`: never core `renderToHtml`, never `allowedHtml`. Tool input and
  output, thinking, prompts, notices and approval bodies are `textContent`.
- A settled turn that ended on commentary (a stopped partial answer, or one cut at the output limit) shows that
  text as its answer, not folded as "1 step" (`settledParts` in `rows.ts`, M1); a live turn keeps it in the open work
  block. A notice names its source only when its text does not already say it: the stop mark reads `Stopped`
  (`noticeLine`).
- The CSP's `style-src 'self'` blocks Words' inline `style` attributes: table alignment is lost, and math and code
  highlighting are off for that reason (20 Nov row 2.19).
- **Steer, queue and cancel (C14, `src/client/controls.ts`).** Send reads Queue while the worker works (mode auto
  waits for the turn to end); Steer sends at once into the running turn (Ctrl+Shift+Enter; Ctrl+Enter is Send) and is
  off while the worker is blocked. The pending list has Cancel on `queued` and `held` items and Send again on `held`
  ones (a re-press with the same clientId); a cancelled text comes back into an empty box. Interrupt asks first
  (Stop it / Keep going, 8 s), then POSTs interrupt; its line reads Stopped only when a stop mark shows that was not
  there at the confirm (the user-role turn whose lone part is the `stopped` notice), or when the worker went idle and
  the newest turn is one. When the worker instead settles on a newer answer with no stop mark (nothing was running:
  I2 measured haiku putting its command in the background while OSC 7501 still said working), the line says so
  (`data-phase="ended"`); a new send clears any interrupt line. The page's buttons are driven in a real browser on a
  private floor by `tests/e2e/chat-browser.sh` (`test/browser/chat-buttons.mjs`). Selectors: `button.steer`, `button.interrupt-confirm`, `button.interrupt-keep`,
  `.stop-note[data-phase]`, `li.send[data-mode='steer'] .item-actions button.act.{resend|cancel}`.
- A send's box is cleared only once the server took it. A POST that fails after it may have reached the server leaves
  the send `uncertain` ("may have been sent, not retried"); the page never retries it.

## Dev server

```
node packages/chat/web/bin/chat-web-dev.mjs --fixture [--port 3182] [--step-ms 400]
```

`dist/client` is not committed. A server that mounts the page builds it first when `manifest.json` is missing:
`const { buildClient } = await import('@factory-floor/chat-web/build')` then `await buildClient({ quiet: true })`
(what `chat-web-dev` does); without a build the page still answers, with a "not built" notice.

Serves `FixtureChatApi` (`src/dev/fixture-api.ts`, also exported as `@factory-floor/chat-web/fixture`) on
`127.0.0.1`; port 3082 is refused. It builds the client first when `dist/client/manifest.json` is missing. Workers:
`demo` (a paged Claude-shaped conversation with tools, a notice and a compaction), `busy` (blocked on an approval) and
`plain` (no transcript). On `demo`, a send plays a scripted exchange; `say hello` gets a canned answer, and
`run echo hi` raises an approval card first. C14: a Steer send walks through `agent-queued`; a send to `busy` is held
(Send again, Cancel); Interrupt on a working or blocked worker adds the Stopped notice.

## Checks

```
scripts/with-node pnpm --filter @factory-floor/chat-web run build
scripts/with-node pnpm --filter @factory-floor/chat-web run typecheck   # both halves
scripts/with-node pnpm --filter @factory-floor/chat-web run test
```
