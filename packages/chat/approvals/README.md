# @factory-floor/chat-approvals

The approval hub for the chat page (plan P3 C5). It lets a person answer a worker's Claude Code permission dialog
from a card at `/chat/<worker>`. It does so through a hook in a **private, per-launch `--settings` file**. Nothing is
installed in anyone's own Claude settings, and the hub never allows anything by itself.

Ripped from Ovis `741a7f1d` (MIT): `server/approvals/{hub,relay,claude}.ts`, `server/claude-settings-file.ts` and
two functions of `shared/agent-catalog.ts`. The headers, `LINEAGE.md` and `third_party/ovis/NOTICE.md` say what
changed.

## How it works

```
floor executor ──prepareLaunch──▶ ChatApprovals.decorateLaunch(plan, {worker})
                                   argv: claude --settings <dir>/<sha256>.json …        (0600, O_EXCL|O_NOFOLLOW)
claude ──PermissionRequest hook──▶ <node> bin/approval-relay.mjs --socket <dir>/hub.sock --launch-file <dir>/<digest>.key
relay ──one sealed JSON line────▶ ApprovalHub (unix socket in a 0700 folder) ── held ──▶ cards(worker) → ApprovalCard
person presses allow/deny ──────▶ answer(worker, id, decision) ──sealed answer──▶ relay prints it ──▶ Claude
hc status leaves blocked ───────▶ release(worker, reason): held ≥ 3 s go back to the terminal with no decision
```

- **The race.** Claude's own terminal dialog and the hook race, and the first answer wins (Ovis measured this on
  2.1.330). Any failure means no decision, and the dialog stands. Failures include no hub, a wrong key, an unknown
  launch, an event the adapter does not take, a command the card cannot show whole or as it is, and a crash.
- **The key.** Each launch gets a 32-byte key in `<dir>/<sha256hex(key)>.key` (0600). It is passed by file, never in
  argv, because Claude writes hook argv into its transcript.
- **The wire.** One JSON line each way:
  - request: `{launch: sha256hex(key), nonce, sealed}`
  - answer: `{sealed}`
  - `sealed` is `base64(iv12 ‖ AES-256-GCM ‖ tag16)`.
  - The sealing key is `HMAC-SHA256(key, "factory-floor approvals seal")`.
  - The AAD is `JSON.stringify([side, nonce])`.
- **Limits.** `LINE_MAX` 2 MiB, `EVENT_MAX` 256 KiB, `GRACE_MS` 3 s, `HELD_MS` 10 min, `LAUNCHES_MAX` 256,
  `CARD_BODY_MAX` 12 000 characters.
- **The socket path.** It is `<dir>/hub.sock` when that is 100 bytes or fewer. Otherwise it is
  `$XDG_RUNTIME_DIR/ff-approvals-<sha256(dir)[0:16]>/hub.sock`, in a folder made 0700. When neither fits, the launch
  gets no hook.
- **The relay** (`bin/approval-relay.mjs`) is plain JavaScript that imports only `node:` built-ins.
  - The hook runs it in exec form (no shell) as `<absolute process.execPath> <absolute relay path>`.
  - It refuses to act when `process.execArgv` or `NODE_OPTIONS` carries `--require`, `-r`, `--import`, `--loader` or
    `--experimental-loader`.
  - Node reads no project file by itself, so a project folder cannot add a preload. A spec plants a `.env`, a
    `node.config.json` and a `package.json` to check this.
  - On any failure it prints nothing on stdout. A usage error exits 1, never 2, because Claude reads a hook's exit 2 as
    a deny.
  - `src/hub.ts` imports the relay's wire functions, so there is one copy of the crypto.

Claude's hooks in the settings file:
- `PermissionRequest` with matcher `^(?:Bash|Monitor|Edit|Write|WebFetch|mcp__.+)$` asks.
- `UserPromptSubmit` and `Stop` tell turns (`onTurn`).
- `PostCompact(manual)`, `SessionStart(clear)` and `UserPromptExpansion` tell commands (`onCommand`), with a 10 s
  timeout. `clear` means a new session id, so rebind the transcript.
- Hooks already in an inline `--settings '{…}'` in argv are kept and merged. A `--settings <file>`, or two of them,
  cannot be merged, and that launch gets no hook.
- `CLAUDE_HOOK_MIN_VERSION` is 2.1.286. An older or unknown version gets no hook.

Cards:
- Bash shows the command, under Claude's description.
- Write shows the path, then the content.
- Edit shows the path and a `-`/`+` diff.
- WebFetch shows the URL and the prompt.
- An `mcp__*` tool shows its name and arguments.
- Monitor is left to the terminal.
- The allow answer is
  `{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}`.
- A deny adds `interrupt: true` and the message `The user declined this command in factory-floor.`

## Use (ChatService C7, the plugin C9, the e2e runs C10–C12)

```ts
import { ChatApprovals } from '@factory-floor/chat-approvals'

const approvals = new ChatApprovals({
  dir: join(stateDir, 'approvals'),                     // the hub's own folder: it clears stale .json/.key in it
  onChange: (worker) => emit({ type: 'approvals', approvals: approvals.cards(worker) }),
  onCommand: (worker, c) => { if (c.name === 'clear') rebind(worker) },
  onTurn: (worker, t) => {},                            // optional: a turn signal independent of OSC 7501
})
plan = await approvals.decorateLaunch(plan, { worker })          // in prepareLaunch; never throws, returns plan on any failure
approvals.cards(worker)                                          // ApprovalCard[] for ChatSnapshot.approvals
approvals.answer(worker, id, 'allow' | 'deny')                   // false: no such held request (404/409 to the page)
approvals.release(worker, 'status left blocked')                 // on an hc status event blocked -> anything else
approvals.forget(worker)                                         // terminal finished or gone
approvals.stop()                                                 // fiber dispose
```

- `decorateLaunch` reads the version with `<argv[0]> --version` under the launch env. The read is cached for 10 min
  per program and PATH, and it is done only when `basename(argv[0])` is the harness.
- A wrapper launch passes `argStart` and an explicit `version`. For example,
  `node fake-claude.mjs …` is `{harness: 'claude', argStart: 2, version: '2.1.331'}`.
- The lower level is `ApprovalHub` and `claudeApprovals`:
  - `launchArgs(kind, worker, args, version)`, where `args` excludes the program;
  - `hold`, `held`, `settle`, `release`, `shown`, `forget` and `stop`.
- `shown(worker, dialog)` stays for a screen-aware caller. The floor reads no screens.

## Checks

```
scripts/with-node pnpm --filter @factory-floor/chat-approvals run typecheck
scripts/with-node pnpm --filter @factory-floor/chat-approvals run test     # 77 specs, about 10 s; spawns relay children
```

- The specs make folders under `/tmp`, never `$TMPDIR`, so a long TMPDIR cannot push a socket to the runtime-folder
  fallback.
- The specs never point the fallback at the real `$XDG_RUNTIME_DIR`.
- `test/ovis-port/` is reserved for the fan-out unit Y18 (the settings-file and hub-wire abuse ports).

## Known limits

- **Release on leaving `blocked` is an inference.** It is unmeasured until C12. The grace keeps a request that
  arrived within 3 s of the status change.
- A restart of the hub (floor restart, or an HMR reload of the chat plugin) clears its keys. The hooks of workers
  launched before the restart then get no decision, so their terminal dialogs stand.
- A hook relay inherits Claude's environment. A preload in `NODE_OPTIONS` runs before the relay can refuse. The relay
  then prints nothing itself, but it cannot unprint what the preload printed. The floor launches workers without
  `NODE_OPTIONS`.
- `decorateLaunch` runs the agent's own `--version` once per cache period. It was not checked tonight that
  `claude --version` writes nothing in its config folder.
- Codex app-server approvals (`hold`) are not built (stretch C15).
