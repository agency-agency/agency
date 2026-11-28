# @factory-floor/chat-e2e

End-to-end runs of the chat packages (plan P3 C10, and C11's page-level run in `page/`). The package is private and
nothing in the floor imports it.

- `fake-claude.mjs` is a deterministic stand-in for Claude Code. It has no dependencies, uses no model and never
  executes a command.
- `run-packages.mjs` joins the chat packages against a real, private hc core with fake-claude as the worker.
- `page/run-page.mjs` puts ChatService and the `/chat` page in front of the same kind of core and drives it over HTTP,
  then in a headless Chromium (see "The page-level run" below).

## Run it

These runs need a private herdr-core and two variables: `HC_SANDBOX_ROOT` (a scratch folder) and `HC_SOCKET` (the
core's socket, `$XDG_RUNTIME_DIR/$HC_SESSION.sock`, inside the private runtime). Save this as `hc-private`, make it
executable, and put `runtime-test --` in front of it (`runtime-test` is the wrapper the README describes; it gives the
run a private `/run/user`). It starts a core, runs the command it is given, then stops the core and removes the folder:

```
#!/usr/bin/env bash
set -euo pipefail
root=$(mktemp -d /var/tmp/hc-chat-XXXXXX)
mkdir -p "$root"/{home,state,config/herdr-core,logs}
export HC_SANDBOX_ROOT=$root HC_SESSION=hc-chat HOME=$root/home XDG_STATE_HOME=$root/state XDG_CONFIG_HOME=$root/config
export HC_SOCKET=$XDG_RUNTIME_DIR/hc-chat.sock
herdr-core server start >/dev/null
trap 'herdr-core server stop >/dev/null 2>&1; rm -rf "$root"' EXIT
"$@"
```

```
cd /path/to/agency                 # the checkout root, or a worktree
NODE=$(nix shell nixpkgs#nodejs_24 nixpkgs#pnpm -c which node)
runtime-test -- ./hc-private $NODE packages/chat/e2e/run-packages.mjs
#   optional: --report <path>   writes a copy of report.json outside the sandbox root (the root is removed unless --keep)
```

The run lasts about 12 s. It prints `run-packages: all passed: 14/14 steps in … ms; report …`, then its timings.

**Known state, 28 Nov 2026.** `run-packages.mjs` passes (14/14 steps). `page/run-page.mjs` and `real/run-real.mjs --fake`
stop at their first send step (`say hello`, `pong`): the send is delivered, but the answer never reaches the page (the
check `the reducer never saw a rev gap (not stale)` fails; with `--no-browser`, the step times out after 20 s waiting
for the answer). The same runs fail the same way on the tree this repository started from, so it is not new. Its
cause is not known.

Exit codes:
- 0: every step passed.
- 1: a step failed. The steps after it are skipped, so one cause shows once.
- 2: it refused to run.

It refuses before it opens any socket when any of these holds:
- `HC_SANDBOX_ROOT` or `HC_SOCKET` is unset;
- the socket is `default.sock` or `kitty-hc.sock`;
- pid 1 is not bwrap;
- `XDG_RUNTIME_DIR` has a systemd user manager or a D-Bus socket;
- the socket is outside the private runtime dir.

hc-client adds its own guard on top: with `HC_SANDBOX_ROOT` set it refuses the user's default core (`live_core_refused`).

The report goes to `$HC_SANDBOX_ROOT/logs/report.json`. It holds:
- every step and check;
- the timings;
- each `terminal.send` (text, `if`, outcome);
- the pending-state path of each prompt;
- the hc status timeline;
- what the hub was told;
- the decoded journal's event counts.

fake-claude logs what it did to `logs/fake-claude.log`. Everything in both files is fake content.

The run uses `node --experimental-transform-types`: chat-approvals has constructor parameter properties, and Node's
default type stripping refuses them. The launcher re-runs itself with that flag when the node it was given only
strips types.

Package specs (no hc core), which `./check` runs too:

```
scripts/with-node pnpm --filter @factory-floor/chat-e2e run test        # fake-claude over pipes, the sandbox gate
scripts/with-node pnpm --filter @factory-floor/chat-e2e run typecheck
```

## What each step proves

The run wires the packages the way ChatService (C7) will:
- hc-client (`connectHc` + `hcLikeOf` from `@factory-floor/chat/hc-like`, the floor's one hc client) on `$HC_SOCKET`;
- a `StatusModel` (C4) fed from `events.subscribe`;
- `claudeReader` (C2) for the launch, the binding and the decoder;
- `ChatApprovals` (C5) for `--settings` and the held cards;
- a `SendQueue` (C6) for every prompt.

A status that leaves `blocked` calls `approvals.release`, as the C5 handoff says.

| Step | What it proves |
|---|---|
| core | `server.status` answers 0.1.22 to hc-client (framed transport), on the sandbox session's socket |
| subscribe | the first snapshot seeds the model (an empty core, seq 0) |
| launch | `claudeReader.decorateLaunch` puts `--session-id <uuid>` right after argv0. The ref names `<CLAUDE_CONFIG_DIR>/projects/<projectDir(cwd)>/<uuid>.jsonl`. The version gate runs `claude --version` (a shim that execs fake-claude) and gets 2.1.331, writing nothing. `approvals.decorateLaunch` adds `--settings <hub file>`. The file's PermissionRequest hook runs the relay in exec form (`<node> approval-relay.mjs --socket … --launch-file …`), and the file is 0600 in the hub folder |
| run | `terminal.run` starts it. `terminal.label` writes `floor.chat.harness`, `floor.chat.session` and `floor.chat.config`, and `locate` by those labels gives the launch's transcript |
| idle | 7501 `app=claude-code` gives the card idle, harness claude, turn 0 |
| say hello | One `SendQueue` press, one `terminal.send` (`if: idle`). hc shows working, then its `turn` event, then done. The transcript decodes to `user/message` "say hello" (typed, origin human) whose `textKey` equals the send's key, then `assistant/message` "hello" and `turn/end` completed. C1's projection gives a user card and an assistant card. The pending item goes sending, accepted, delivered (by `textKey` evidence; Claude echoes no client id). The hub is told of the turn's start and end (UserPromptSubmit, Stop) |
| locate by pid | With no labels, the foreground pid's `CLAUDE_CONFIG_DIR` (from `/proc/<pid>/environ`), `sessions/<pid>.json` and its procStart (field 22) find the same transcript |
| seen | `markSeen` writes `herdr.seen` through hc, and the card goes from done to idle with `seenTurn` equal to the turn |
| allow | "run echo hi" gives a held card (Bash, "Bash command", body `echo hi`) while hc reports blocked, kind permission. `answer(allow)` frees the relay. The status leaves blocked for working (nothing left to release), and the transcript gets `tool/call` Bash and `tool/result` "ran: echo hi" |
| deny | `answer(deny)` gives the `tool/result` "denied: The user declined this command in factory-floor." (an error), then the stop mark, and `turn/end` interrupted. The command never ran. The word goes blocked to idle; the card shows done, because the turn is past the seen turn |
| terminal answer | The card is held past the hub's 3 s grace, then the dialog is answered in the terminal (`terminal.keys y enter`). The status leaves blocked and `approvals.release` frees exactly the one held request; the hub logs it. The transcript gets "ran: echo maybe" |
| sends | Exactly one `terminal.send` per prompt (4 in all), with no `force`, caller `floor:chat` and `wait: false`. `if: idle` is sent when the 7501 word was idle and left out when it was done (the queue's `wordOf`). All four prompts were delivered |
| close | `terminal.kill` gives closed (`finished` killed, not exited) and no held card. The config dir then holds only the transcript (the session file went with the process) and no `settings.json`. HOME holds only the config and project dirs. The hook files are only in the hub folder. The subscription never dropped |

Measured on a NixOS host (26 Nov 2026, hc 0.1.22, node 24.18.0), times from one run:

| What | Time |
|---|---|
| `say hello`, from the press to delivered | about 1070 ms (hc's young-terminal settle and its 200 ms paste gap) |
| settle allow, to the status leaving blocked | about 20 ms |
| settle deny, to the status leaving blocked | about 20 ms |
| terminal answer, to the status leaving blocked | about 35 ms |

## The page-level run (C11)

```
NODE=$(nix shell nixpkgs#nodejs_24 nixpkgs#pnpm -c which node)
runtime-test -- ./hc-private $NODE packages/chat/e2e/page/run-page.mjs
#   optional: --out <dir>      copies C11-report.json, C11-approval.png, C11-page.png and C11-page.dom.html there
#             --no-browser     the HTTP steps only
```

It lasts about 9 s and ends with `run-page: all passed: 14/14 steps`. The exit codes and the sandbox gate are
run-packages's (it reuses `sandboxRefusal`).

What it joins:
- `ChatService` (C7) over hc-client (`connectHc` + `hcLikeOf`, X1) on `$HC_SOCKET`, with `createClaudeReader` and `chatApprovals({ runtimeDir: null })`
  in `$HC_SANDBOX_ROOT/state/chat`.
- `createChatHandler` (C8) on `node:http`, bound to `127.0.0.1` port 0 (never 3082).
- fake-claude launched as a wrapper: `prepareLaunch({ harness: 'claude', argv: [node, fake-claude.mjs], argStart: 2,
  version: '2.1.331', ... })`, then `terminal.run`, then `bind(name, binding)`.
- Every `terminal.send` is counted on the way to hc.

After the launch the run uses HTTP only, as the page does. The SSE stream is folded by the page's own reducer
(`fromSnapshot` and `applyEvent` from `@factory-floor/chat-web/client-logic`).

| Step | What it proves |
|---|---|
| core, client, serve | hc 0.1.22 answers; the client bundle is built (or already there); the server is on 127.0.0.1 with an ephemeral port |
| launch | `--settings <0600 hub file>` and `--session-id <uuid>` after the wrapper; the binding names the transcript; `bind` writes the three chat labels (`CHAT_LABELS`) |
| workers | `GET /chat/api/workers`: the card goes idle, harness claude, turn 0; the snapshot binds it (`claude-jsonl`) |
| page | `GET /chat/<worker>`: 200 with exactly the plan's CSP, `X-Frame-Options: DENY`, nosniff, `#chat`; its hashed script is served |
| follow | the SSE stream opens with `ready`; the snapshot seeds the reducer |
| say hello | `POST send` takes it; conversation events (one `replace` when the transcript first opens, then only `append` or `patch-last`; both turns may land in that replace, depending on when the follower first reads the file) with rev = previous + 1 and SSE id = rev; the reducer is never stale; the user and assistant turns; pending sending, accepted, delivered; worker events working, then done |
| approval | `run echo hi` gives an `approvals` event with the Bash card and a blocked (permission) card; `POST approvals/<id>` allow is 200; the card list empties; the tool part reads `ran: echo hi`, state ok; a second answer is 404; on the open transcript the new turns come as `append` or `patch-last`, never a `replace` |
| seen | `POST seen`; `terminal.get` shows `herdr.seen` = turn; a worker event shows idle, seen = turn |
| guards | no `x-ff-chat`: 403; a foreign Origin: 403; `text/plain`: 415; a foreign Host: 403; an unknown worker: 404; none of them sends |
| browser | headless Chromium (the newest `/nix/store/*-chromium-1*`, or `FF_E2E_CHROMIUM`) over the DevTools protocol on a pipe, viewport 1100x1400. The page renders the conversation, with the answer through Words. Typing in the composer and clicking Send gives one `terminal.send`, `li.send.delivered` and the answer. A `run` shows `article.approval` with Allow and Deny (screenshot `C11-approval.png`); clicking Allow gives the tool result. The page writes `herdr.seen` itself. No exception, no console error, no CSP violation. The DOM is dumped (`C11-page.dom.html`) and the page photographed (`C11-page.png`) |
| sends | one `terminal.send` per prompt (4), no `force`, caller `floor:chat`; every prompt delivered, none uncertain |
| close | `terminal.kill` shows closed over SSE; the config dir holds only the transcript; no `settings.json` under HOME |

The browser is driven over the protocol, not by `--dump-dom --screenshot --virtual-time-budget`. C8 measured two
problems with those flags: the virtual time budget never runs out while the page's EventSource is open, and
`--dump-dom` dumps the skeleton before the async render. With `--remote-debugging-pipe` the browser listens on no port.
If no Chromium is found, or it cannot start, the browser step is skipped and the run says so. The HTTP steps still
decide the exit code.

`test/page.spec.ts` covers the SSE parser, the Chromium finder and the gate, with no core and no browser.

## fake-claude

```
fake-claude [--session-id <uuid>] [--settings <file|json>]... [--version]
```

- Claude Code 2.1.33x's shapes (the reader-claude fixtures):
  - `<configDir>/sessions/<pid>.json` (`kind: interactive`, `procStart`);
  - JSONL in `<configDir>/projects/<projectDir(cwd)>/<session>.jsonl`: user, assistant text and tool_use blocks (one
    record per block), user tool_result, the stop mark, system `turn_duration`.
- OSC 7501 with `app=claude-code`, at these points:

  | When | Report |
  |---|---|
  | at start | idle |
  | on a prompt | working |
  | while a permission dialog stands | blocked, kind permission |
  | at a turn's end | done |
  | after an interrupt | idle |

- Raw stdin, and bracketed paste is turned on (DECSET 2004), so hc pastes the text and sends Enter after its gap.
- Prompt grammar:
  - `say <text>` answers `<text>`.
  - `run <cmd>` asks for the Bash tool. The matching PermissionRequest hooks run with Claude's hook event on stdin,
    in exec form (no shell) or shell form, and the fake draws its own dialog at the same time.
    - A hook allow gives `ran: <cmd>`.
    - A hook deny gives `denied: <message>`, and the stop mark when it says `interrupt`.
    - Exit 2 is a deny.
    - No hook output, or `{}`, leaves the dialog standing. Then `y` and Enter allows, and `n` and Enter (or Esc)
      denies.
    - The hook gets up to 60 s.
    - A hook still open when the dialog was answered is left alone, as Ovis measured on 2.1.330.
  - Anything else gets a one-line help answer.
- Keys:
  - Esc interrupts a running turn.
  - ctrl+c or ctrl+d on an empty prompt exits.
  - SIGHUP (hc's kill) removes the session file and exits 0.
- UserPromptSubmit and Stop hooks are told. SessionStart runs with source `startup`.
- `FAKE_CLAUDE_STEP_MS` (default 300) is the pause before each answer, and `FAKE_CLAUDE_LOG` names a trace file. The
  screen stays quiet while idle, because hc's first send to a young terminal waits for its output to settle.

## The real-Claude run (C12)

```
NODE=$(nix shell nixpkgs#nodejs_24 nixpkgs#pnpm -c which node)
E2E_CLAUDE_CONFIG_DIR=/path/to/claude-config runtime-test -- ./hc-private $NODE packages/chat/e2e/real/run-real.mjs
#   optional: --out <dir>   copies C12-report.json and measured.md there
#             --fake        the same steps against fake-claude: no model, no tokens, nothing under the account's config directory
```

**This spends subscription tokens.** It launches one real Claude Code (`claude --model haiku --permission-mode default
--strict-mcp-config`, decorated by `prepareLaunch`) with `CLAUDE_CONFIG_DIR` set to the account that `E2E_CLAUDE_CONFIG_DIR` names (an absolute path; with none, the run
refuses with exit 2), given only in `terminal.run`'s env. A hard counter refuses a sixth prompt. Most steps get one attempt; the approval step gets two.
It lasts about 17 s. The sandbox gate is `sandboxRefusal` (exit 2, `test/real.spec.ts`).

| Step | What it proves |
|---|---|
| preflight | hc 0.1.22; a new, empty cwd (`/tmp/agency-real-claude-cwd`, else `-2`, `-3`, ...); `claude` on the sandbox PATH; `settings.json` hashed; no `CLAUDE_CONFIG_DIR` in the core's env |
| serve, launch | as C11, with the real program: the version gate reads `claude --version` and adds `--settings`; `--session-id` comes first; `bind` writes the `floor.chat.*` labels |
| ready | Claude's folder-trust dialog has its cursor on **"No, exit"** (2.1.331): the run moves it to "Yes, I trust this folder" (`down`), checks the screen, then presses `enter`. Ready when hc shows 7501 `idle` |
| pong | `Reply with the single word PONG.`: the answer arrives over SSE; the send is reconciled to delivered |
| approve | `echo ff-approval-probe` first. Claude runs that read-only command without asking, so the second attempt is `touch ff-approval-probe.txt`. The card arrives, then `POST allow`; the status leaves blocked; the tool part is ok; the file exists |
| deny | `touch ff-deny-probe.txt`: the card arrives, then `POST deny`; the tool part is an error; the file does not exist; Claude stops ("Interrupted") |
| seen, sends | `herdr.seen` = turn; one `terminal.send` per prompt, none forced, all delivered |

At the end `terminal.kill`, then `measured.md`: whether `--session-id` was honoured, which hooks fired, the 7501 words,
allow/deny to leaving blocked, the delivery paths, `settings.json hash unchanged: yes|no`, and whether `.claude.json`
was written (mtime only; its content is never read). Screens are read with `lines: 0` only (never scrolled) and
e-mail addresses are redacted from the copies kept in the report.

## Not covered here

- **Real Claude Code** is the real-Claude run's (C12, above). It still does not cover a real Claude's queued prompts,
  or a dialog answered in the terminal while a card is held.
- **Prompts queued while working.** fake-claude only replays them after the turn as ordinary prompts. It writes no
  `queued_command` attachment and no `queue-operation`.
- **Not exercised:**
  - `/clear`, compaction, subagents, the Monitor, Edit, Write, WebFetch and MCP tool cards;
  - `terminal.interrupt` through the queue;
  - an hc reconnect;
  - the alert scheduler.
- **The service's follower.** `src/follower.ts` is a 50 ms poll of one file. ChatService (C7) owns the real follower.
- **No ChatService, no page and no HTTP** in `run-packages`. The page-level run (C11) covers those. It does not
  cover Load earlier, Deny or Interrupt by click, or an SSE reconnect in the browser.
