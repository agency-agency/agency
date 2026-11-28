# The chat page: an operator's guide

The chat page shows one worker's conversation as its harness wrote it, follows it live, sends to it, and answers its
permission dialogs. The code is in `packages/chat/web` (the page and its HTTP API) and `packages/chat/service`
(`ChatService`, which the page talks to).

## Opening it

**On the floor.** The profile must list `@factory-floor/bundle-web` and `@factory-floor/bundle-chat` (the default profile
lists the second), and turn bundle-chat's page row on in its `cordis.patch.yml` (`- id: chat-web` / `disabled: false`;
add `- id: chat` / `config: { approvals: true }` for the permission cards). The page is then served by the floor's own web
server:

- `http://127.0.0.1:3082/chat/` is the index: every worker as a link, ordered blocked first, then done-unseen,
  working, idle, unknown and closed.
- `http://127.0.0.1:3082/chat/<worker>` is one worker. `<worker>` is the hc terminal name (`fl-readme-a1`) or its
  address (`t7`).

The index lists the floor's workers and also agent terminals a person started by hand on the same core, once they
are adopted.

**Without a floor.** `chat-dev` serves the same page on 127.0.0.1. It refuses port 3082, which belongs to the live
floor. Use 3182:

```sh
node packages/chat/service/bin/chat-dev.mjs --file <transcript> --harness claude --port 3182
node --experimental-transform-types packages/chat/service/bin/chat-dev.mjs --socket "$HC_SOCKET" --port 3182
node packages/chat/web/bin/chat-web-dev.mjs --fixture --port 3182
```

- `--file` serves one worker (`/chat/file`) from a transcript, read-only and following. Sends answer
  `refused: unavailable`. It needs no hc.
- `--socket` serves a core's workers. It refuses unless `HC_SANDBOX_ROOT` is set (a private core's run, as `packages/chat/e2e/README.md` shows) or a
  person set `FLOOR_ALLOW_LIVE_HC=1`. Add `--state-dir <dir>` for the approval hub.
- `--fixture` serves three canned workers, `demo`, `busy` and `plain`, with no hc and no transcript.

## Status words

Status comes only from OSC 7501, the reports a harness writes to its terminal, carried by hc's events. The page never
guesses from a title, a screen or the foreground process.

| Word | Meaning |
|---|---|
| `working` | The harness said it is in a turn. A `working` → `idle`/`done` report is held as `working` until hc's `turn` event: a turn decides done. |
| `done` | A turn finished, and nobody has read it: the turn is newer than the terminal's `herdr.seen` label |
| `idle` | Resting between turns, and read |
| `blocked` | Waiting on a person: `permission`, `question` or `auth` (the card's `blockedKind`) |
| `unknown` | The program never reported, or reported a word the page does not know. `error` is shown as `unknown`, never as `done`. While hc is disconnected, every worker shows `unknown`. |
| `closed` | The terminal finished |

**Turn and seen.** hc counts the finished turns of each terminal. Opening a worker's page, with the page visible and
scrolled to the end, posts seen. That writes `herdr.seen` = the turn through `terminal.label`, and `done` turns into
`idle`.

## Sending

Each press of Send, Steer or Queue is one item with its own `clientId`. Each item gets at most one `terminal.send`,
ever.

| State | Meaning |
|---|---|
| `queued` | Waiting for the worker's one send slot, or for its working turn to end |
| `held` | Never sent and back with you, after a block, a disconnect, a reconnect or an interrupt. Press Send again to send it. |
| `sending` | Its one `terminal.send` is in flight |
| `accepted` | hc typed it |
| `agent-queued` | Typed into a working Claude, and its transcript shows it in Claude's own queue |
| `delivered` | The worker's transcript shows the message. Only transcript evidence sets this. |
| `uncertain` | A timeout, or a lost connection after the write: it **may have been sent** |
| `refused` | Definitely not typed (blocked, finished, an empty or over-long text, …). A retry is a new press. |

**Why `uncertain` is never retried.** A text typed twice into an agent is two instructions, and some cannot be
undone. When the floor cannot tell whether hc typed it, it says so and stops. You decide: read the transcript, and
press again only if it did not arrive.

The other controls:
- **Steer** (Ctrl+Shift+Enter) sends at once into a running turn. It is off while the worker is blocked.
- **Cancel** takes back a `queued` or `held` item.
- **Interrupt** asks first, then calls hc's `terminal.interrupt`. Its line reads Stopped only on evidence in the
  transcript.

## Approval cards

When the floor launches Claude Code (2.1.286 or newer) with `bundle-chat` in the profile, the launch gets a private
`--settings` file whose `PermissionRequest` hook relays each permission dialog to the page as a card with Allow and
Deny.

- **The card is additive.** Claude's own dialog in the terminal always stands. The two race, and the first answer wins.
- **Any failure means no decision**: no hub, a wrong key, an unknown launch, an event the card cannot show whole, a
  crash. The dialog then waits in the terminal as usual.
- **Release.** When hc's status leaves `blocked` because someone answered in the terminal, cards held at least 3 s go
  back with no decision.
- **Scope.** Nothing is installed in anyone's own Claude settings. The hub never allows anything by itself.
  Hand-started sessions that the page adopted have no hook, so their dialogs show only in the terminal.

## The live preview (opt-in)

A Claude worker writes a text block to its transcript only when the block ends, so a long answer shows nothing until
then. A worker labelled `floor.chat.live=1` shows the answer while it streams, in a box with a dashed border under the
running turn ("live · from the terminal screen, not yet in the transcript"). It updates once a second, is plain text and
read-only, and goes when the turn lands.

- Turn it on for one worker: `hc label <terminal> floor.chat.live=1`. Off again: `hc label <terminal> floor.chat.live=`.
  It takes effect at once. Unlabelled workers are never read.
- The text is masked before it reaches the page: known token shapes, `…key=` and `…password=` values, bearer values and
  private keys show as `[redacted]`, and the box keeps the last 2,000 characters. **Known shapes only**: anything else
  shows as it is, and so does the landed turn, which is never masked.
- `livePollMs: 0` in the chat plugin's row turns the preview off for every worker.

## What the page never does

- It never scrapes the screen, except for the live preview of a worker that opted in (below).
- It never writes a transcript: readers open files read-only.
- It never installs a global hook.
- It never retries an uncertain send, and never sends held text by itself.
- It never serves a non-loopback peer.

## Troubleshooting

| Symptom | Cause, and what to do |
|---|---|
| The page says "not built" | `dist/client` has no manifest. The chat plugin builds the client into `<stateDir>/chat/client` at start (`client: true`). `chat-dev` and `chat-web-dev` build it when it is missing. Restart them, or run `scripts/with-node pnpm --filter @factory-floor/chat-web run build`. |
| A worker stays `unknown` | Its program never wrote OSC 7501, or wrote `error`. Check the harness: Claude reports as `app claude-code`. The example's `shell`, `codex` and `dsh` recipes say `reportsStatus: false`. |
| A card has no turns (`bound: false`) | No transcript yet. Claude writes its file at the first prompt. Otherwise the reader looked in the wrong config dir: set `CLAUDE_CONFIG_DIR` in the recipe's `env` (the default is `~/.claude`). |
| A send sits in `held` | The worker was blocked, hc disconnected, or you interrupted. Nothing was typed. Answer the block, then press Send again. |
| A send is `uncertain` | See above. Read the conversation. If the text is not there, press again: a new press is a new item. |
| API calls answer 403 | The request was not loopback, or not same-origin. Open the page through `127.0.0.1` (or the panel tunnel), or add the Host to the plugin's `allowedHosts`. POSTs also need the header `x-ff-chat: 1`. |
| The page reloads its history (409 `history_changed`) | The transcript was replaced, truncated or cleared (`/clear`). The page fetches a fresh snapshot by itself. |
| A worker vanished after its Ticket ended | The floor stopped and removed its terminal (`executor.removeEnded`, once its turn ended, at most `stopGraceSeconds` after its report). Set `"keep": true` on the recipe to keep its terminals. |
