# @factory-floor/chat

`ChatService` (plan P3, C7) implements chat-model's `ChatApi` over one hc core. It joins five parts: the harness
readers, a transcript follower per followed worker, the OSC 7501 status model, the send queue and the approval hub.
The package is framework-free, with no Cordis import. The Cordis plugin (C9) builds one service and provides it as
`ctx.chat`. `bin/chat-dev.mjs` serves the service behind the `/chat` page on 127.0.0.1.

## Use

```ts
import { ChatService, defaultReaders } from '@factory-floor/chat'
import { chatApprovals } from '@factory-floor/chat/approvals'   // needs node --experimental-transform-types

const chat = new ChatService({
  hc,                                   // an HcLike: hcLikeOf(connectHc()) on its own, hcAdapter(ctx.hc) in the floor (C9)
  readers: defaultReaders,              // claude, codex, dsh, opencode
  approvals: chatApprovals(),           // the hub in <stateDir>/approvals; null (the default) means no hub
  stateDir,
})
mountChat(ctx.webServer, chat)          // @factory-floor/chat-web
const { argv, env, binding } = await chat.prepareLaunch({ argv, cwd, env, worker: name })   // never throws
// terminal.run …
if (binding) await chat.bind(name, binding)                                                  // never throws
await chat.close()                      // on fiber dispose: subscription, followers, timers, hub
```

Options:

| Option | Default | Meaning |
|---|---|---|
| `hc` | none | The core. Without one, the service serves only `files`. |
| `readers` | `[]` | The harness readers, tried in order (`defaultReaders` is `[claude, codex, dsh, opencode]`). |
| `approvals` | none | A port (`decorateLaunch`, `cards`, `answer`, `release`, `forget`, `stop`), or a factory given the service's hooks. |
| `stateDir` | `''` | The service's own folder. `chatApprovals()` puts the hub in `<stateDir>/approvals`. |
| `caller` | `'floor:chat'` | hc's ledger name for sends. |
| `files` | `[]` | Workers served from a transcript file alone: read-only, with sends refused (chat-dev `--file`). |
| `follow` | `pollMs` 500, `watch` true, `windowBytes` 16 MiB, `lingerMs` 30000, `relocateMs` 2000 | Follower tuning. The specs turn the watch off and poll fast. |
| `alerts`, `onAlert` | Ovis timing | AlertScheduler options. Every alert also goes to the worker's pages as an `alert` event. |
| `send` | 75 s | SendQueue `timeoutMs` and `timers`. |

## How the parts join

**Status.** `hc.subscribe` feeds chat-status's `StatusModel`:
- a snapshot seeds the model, and events apply to it;
- `lost` shows every worker `unknown` and holds new sends;
- the next snapshot brings hc back, and nothing held is then sent on its own.

The model's changes feed:
- `feedAlerts`;
- the send queue: `status`, then `reconnect` on `restarted` or `lost`, and `gone` on `removed`;
- the hub: a status leaving `blocked` calls `release`, and `finished` or `removed` calls `forget`;
- the pages: `worker` and `gone` events.

**Binding.** A worker is bound lazily, on its first snapshot or follow. The service tries these in order:
1. the launch's own ref (`prepareLaunch` or `bind`);
2. the reader named by the `floor.chat.harness` label;
3. the first reader whose `detect` takes the terminal (the 7501 `app`, or the foreground or launch argv).

Then it calls that reader's `locate(probe)`, which reads the `floor.chat.session` and `floor.chat.config` labels first,
then the foreground pid. The probe's pid is hc's foreground pid. A worker with no transcript still has a card
(`bound: false`) and can be sent to. While a page follows it, locate is retried every `relocateMs` and on its status
changes.

The service binds again when:
- a new terminal takes the worker's name;
- the terminal is `restarted`;
- the approval hook tells `SessionStart(clear)`. Locate then skips the session label, which names the session that
  ended, and the new session is written to the labels.

**Following.** There is one `TranscriptFollower` per worker. Every page shares it, and it stops `lingerMs` after the
last page leaves.
- The first load is the last 16 MiB, from the first line boundary in that window. After that only appended bytes are
  read, by a poll every 500 ms, sped up by `fs.watch`.
- A missing file is waited for: Claude writes its transcript at the first prompt.
- Truncation and rotation (another dev or inode at the path) start over with a new decoder and a new projector, so a
  new history id answers old cursors with 409.
- Older bytes are decoded only when a page asks for them. A page that reaches the first turn held makes the follower
  decode the chunk before the window, renumber its seqs below the window's, and prepend it. Nothing older than a
  /clear is ever prepended.
- The file is opened read-only, and reads never interleave (one serial chain).

**Revs (C8's contract).** Each `conversation` event has rev = the previous rev + 1. `ChatSnapshot.rev` is the rev of
the last change folded into its page. The page is cut and the rev read in one step.
- A (re)opened file, a missing file and a cleared history are each sent as a `replace` that carries **the newest page
  only**. The page shows a page, and a whole window can be megabytes, more than the SSE writer's 4 MiB queue.
- A `prepend` from an older-chunk load is not sent: it widens what the server holds, not what a page shows.

**Send evidence.** The follower's `user/message` and `inbox/op enqueue` events go to `SendQueue.observe` with their
`textKey` and time. Two rules keep one prompt from settling two sends of the same text:
- Claude's enqueue and the queued prompt it becomes count once. A queued prompt whose textKey matches an earlier
  enqueue gives no second piece of evidence.
- An event id that was already used (a follower re-reading the file after its linger) is skipped.

**The rest.**
- `send`: `SendQueue.enqueue`. The receipt comes back at once (`queued`, `sending` or `held`), and later states arrive
  as `pending` events.
- `answer`: the hub. An unknown id is `ChatError('unknown_approval')`, which the page answers with 404.
- `markSeen`: chat-status's `markSeen` write through `terminal.label`.
- `interrupt`: `SendQueue.interrupt`.

## One hc client (`hcLikeOf`)

Chat talks to hc only through `@factory-floor/hc-client` (orchestrator resolution 15). `hcLikeOf(connection, {follow?})`
(subpath `@factory-floor/chat/hc-like`, also in the index) turns an `HcConnection` into chat-model's `HcLike`:
`call` is `connection.call`, whose errors are `HcError {kind, uncertain, hint}`; `subscribe` is `followEvents`, which
hands a snapshot, then newer events with their `seq`, and after any gap calls `lost`, subscribes again with backoff
and hands a fresh snapshot. `follow.params` is the `events.subscribe` filter. chat-dev `--socket` and chat-e2e use
it on a connection of their own; the floor's chat plugin adapts `ctx.hc` instead, which wraps the same client.

## Launch (ctx.chat, plan §3.3)

`prepareLaunch({harness?, argv, cwd, env, worker, argStart?, version?})` does three things:
- the reader's `decorateLaunch` adds `--session-id <uuid>` for Claude;
- the hub's `decorateLaunch` adds the private `--settings` for Claude 2.1.286 or newer;
- it returns `{argv, env, binding}`.

For a wrapper (`node fake-claude.mjs …`), pass `harness: 'claude'`, `argStart: 2` and `version`. The reader then sees
`claude` in the agent's place. `bind(worker, ref)` records the ref and writes `floor.chat.harness`, `floor.chat.session` and
`floor.chat.config` through `terminal.label`. Neither call ever throws into the caller: on failure the input comes back
and the failure is logged.

## Adoption: workers the floor did not launch (C13, `src/adopt.ts`)

A person can start an agent by hand in any terminal of the core (Mod+Enter, then `claude`). It has no
`--session-id`, no private `--settings` and no `floor.chat.*` labels. The service still binds it:
- `adopt()` asks each reader that takes the worker as hc shows it (7501 `app`, foreground argv, launch argv) with hc's
  foreground pid. Then it asks with each process of the foreground job below that pid, nearest first, at most 16.
  The job comes from hc-client's `jobProcessesBelow`, which reads /proc, keeps to the same process group and starts
  no process. hc's `foreground` names only the job's first process, so under `sh -c`, a launcher script or npx the
  agent is below it. Claude's locate then reads the agent's own `sessions/<pid>.json`.
- Once a transcript is found, the service writes `floor.chat.*` through `terminal.label`. It does this only when the
  labels do not already say that session (`labelsToWrite`), so a floor-launched worker's labels are left alone. Any
  later reader of the core, or this service after a restart, then binds from the labels.
- Adoption runs lazily when a page opens, as binding always did. It also runs eagerly, with no page: when a terminal is
  created or changes, or hc reports a new process in front, and a reader takes what runs there (no /proc read before
  that). Attempts are spaced by 250 ms. A change inside that gap gets one deferred try, so a quick turn is not missed.
  `adopt: {eager: false}` turns the eager path off, and `adopt: {jobs}` replaces the /proc walk in specs.
- A new agent in front of an adopted terminal is adopted afresh, skipping the old session label. Adopted means the
  service wrote the labels itself. This covers a person who quit `claude` and typed it again. Only a program a reader
  knows by its argv counts here, not the sticky 7501 app.
- A Claude started by hand is found only once its transcript exists, which is after its first prompt. Before that its
  card shows `bound: false`, and sends to it still work.

## The index stream (`followWorkers`, C13)

`followWorkers(onEvent)` is the index page's one subscription (`GET /chat/api/events`):
- first `{type: 'workers', workers}`, every card;
- then `{type: 'worker', worker}` for each card that changed (status, turn, seen, binding);
- `{type: 'gone', worker}` when a terminal is removed.

A snapshot or a lost connection to hc sends one whole list, not each card. A `herdr.seen` written by any client
(this page's POST seen, or the Herdr app) comes back as hc's labels event, so the index loses its unseen mark
everywhere at once.

## chat-dev

```
node packages/chat/service/bin/chat-dev.mjs --file <transcript> --harness claude|codex|dsh [--worker file] [--port 3182]
node --experimental-transform-types packages/chat/service/bin/chat-dev.mjs --socket "$HC_SOCKET" [--state-dir <dir>] [--port 3182]
```

- `--file` is the plan's minimal end state. It serves one worker (`file` unless `--worker` names another) at
  `/chat/file`, read-only and following, and sends answer `refused: unavailable`. It needs no hc and runs under plain
  `node` (type stripping).
- `--socket` serves a core's workers through hc-client (`connectHc` and `hcLikeOf`). It refuses unless
  `HC_SANDBOX_ROOT` is set (a private core's run, as `packages/chat/e2e/README.md` shows; hc-client's own guard also
  refuses the user's default core there) or a person set `FLOOR_ALLOW_LIVE_HC=1`.
- `--state-dir` adds the approval hub. It needs the floor's run mode, because chat-approvals has a constructor
  parameter property.
- The server binds 127.0.0.1 only and refuses port 3082. It builds the client when `dist/client` has no manifest.

## The live preview (N3, opt-in since N3b; `src/live.ts`, `src/live-redact.ts`)

While a page follows a **working** Claude worker that **opted in**, `LiveTail` reads its visible screen through hc
(`terminal.read`, `lines: 0`) every `livePollMs` (the chat plugin's key, 1,000 ms; 0 turns it off everywhere) and hands
the page the answer drawn there as a `live` event (and `snapshot.live`). It goes when the transcript lands the turn.

- **The opt-in is the worker label `floor.chat.live`** (1, on, true or yes). Set it with
  `hc label <terminal> floor.chat.live=1`; `floor.chat.live=` takes it back, and the page clears its preview at once.
  The label is read live from the hc subscription, so no restart is needed. Without it no `LiveTail` exists and the
  screen is never read. Chat never writes this label.
- **Every preview text is redacted, then capped**, before it leaves the service: `redactLive` masks known secret shapes
  with `[redacted]` and keeps the last 2,000 characters (`maxChars`), cut at a line start. It catches **known shapes
  only**: `sk-ant-…`, `ghp_`/`gho_`/`ghu_`/`ghs_`/`ghr_`, `github_pat_…`, `AKIA`/`ASIA` key ids, Slack `xox?-…`,
  `Bearer <value>`, values of `…key=`, `…secret=`, `…token=`, `…password=`, `…pass=`, `…passphrase=` (and
  `name: "value"`), PEM private key blocks (also half drawn, or with only their END line on screen), and runs of 32+
  token characters that mix upper case, lower case and digits. A value the screen hard-wrapped (a prefixed token, an
  assignment's or a bearer value, a long run, an open quoted value) is followed onto the next line's leading run of
  token characters; a wrapped value with a space in it is not followed past the space. **A value still being drawn**
  (FXR): an open quote runs to the line's end; on the text's last line a sensitive name's value is masked with no
  digit or length test, and so is a trailing mixed run of 20+ characters; and `LiveTail` keeps every line it masked
  masked on later polls while the line starts the same way. So the first characters of a value can still show for one
  poll before the rule can know it is one (the first 19 of an unprefixed token; a prefix not yet complete), and a
  secret of any other shape (a short password in prose, a token whose prefix scrolled off and whose rest is short) is
  shown.
- **The transcript turns are not redacted.** The turn that replaces the preview a few seconds later shows the text as
  Claude wrote it. The filter makes the preview no less private than that turn; it does not make the page private.
- The raw screen text stays inside `LiveTail` (the change test and the landed match). It is never stored or logged;
  the `live:` log line holds counts only, with the number of spans redacted.

## Labels

`bind` writes chat-model's `CHAT_LABELS` (`floor.chat.harness`, `floor.chat.session`, `floor.chat.config`), the
namespace every reader's `locate` reads first (orchestrator resolution 16). The read bit is the shared `herdr.seen`.
Sends carry `caller: 'floor:chat'` (`CHAT_CALLER`). This package re-exports `CHAT_LABELS` and `SEEN_LABEL`.
`CHAT_LABELS.live` (`floor.chat.live`) is the live preview's opt-in: chat reads it (`liveOptedIn`) and never writes it.

## Specs

| File | What |
|---|---|
| `test/follower.spec.ts` (10) | window and line boundary, appends and split lines, a missing file, truncation and rotation (new history id, stale cursor 409), a file gone and back, older chunks paged back to byte 0, read-only, stop |
| `test/service.spec.ts` (30) | cards, unknown worker, name or address, label and pid binding, unbound worker, revs, the shared and lingering follower, a late transcript, rotation, the file worker, send and delivered, the enqueue dedupe, the re-read dedupe, the held working → done report, lost, never-retry, seen, interrupt, alerts, gone, the approvals port (cards, answer, release, forget, the /clear rebind, stop), prepareLaunch and bind |
| `test/approvals.spec.ts` (5) | the real hub and relay: `--settings` in `<stateDir>/approvals`, allow, deny, release on leaving blocked, SessionStart(clear) rebind |
| `test/hc-like.spec.ts` (2) | `hcLikeOf` over a stand-in `HcConnection`: calls with their timeout, errors keep kind and uncertain; subscribe params, snapshot, newer events with seq, lost and a fresh snapshot after a gap, stop closes the stream |
| `test/adopt.spec.ts` (12) | `adopt()`: the foreground first; the job walk under a wrapper, nearest first; an agent known by its program alone; only the labelled harness; a throwing locate; `maxProcesses`; `labelsToWrite`. The service: adoption on page open with one label write; eager adoption with no page; adoption after the first record; one deferred try after the gap; a floor-launched worker's labels left alone; a new agent adopted afresh. `followWorkers`: the whole list, each change, seen written here or elsewhere, lost and snapshot as whole lists, gone |
| `test/adopt.rt.spec.ts` (1, runtime) | `./check-runtime packages/chat/service/test/adopt.rt.spec.ts`: a private core, one fake-claude launched the floor's way and one by hand under `sh -c`; the page sends to the hand-started worker, which is adopted (pid below `sh`), labelled and shown; the index puts its unseen finish first; POST seen writes `herdr.seen` = turn and the index hears it back |
| `test/live.spec.ts` (12) | `LiveTail` over a scripted host (reads while working, changes only, the landed clear, the hold, failures, redacted text out and raw text for the landed match, the cap); the service over FakeHc: no `terminal.read` without the `floor.chat.live` opt-in, the opt-in added and taken back live, a token on the screen masked in the event and the snapshot |
| `test/live-redact.spec.ts` (21) | `redactLive`: each token shape, PEM (whole, half drawn, END only), bearer, the assignment forms, long mixed runs; what it leaves alone (prose, hashes, paths, code); hostile cases (a hard wrap, escape sequences, zero-width and full-width prefixes, half-drawn tokens, back-to-back secrets, a 400 KB run); the cap after redaction |
| `test/dev.spec.ts` (3) | chat-dev `--file` served and followed over HTTP, 3082 and bad arguments refused, `--socket` refused outside the sandbox |
