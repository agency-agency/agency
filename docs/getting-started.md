# Getting started with the floor

The floor (`agency`) is a Cordis service on herdr-core. A Source records a **Trigger** (you said something, an Intent
file, a workflow node). The floor opens an **Eval**, and a rule decides it: no agent and no person stands in front of a
request. A request a rule admits becomes a **Ticket**. Each **Assignment** of a Ticket runs as a **worker**: an hc terminal that runs a **recipe** (the fake worker, a
shell, Claude Code). The worker reports `ready`, and the Ticket ends.

This page gives ten steps you can paste, each with what it prints. `scripts/demo` runs the same ten steps with the fake
recipe and prints `PASS` per step (see [Run the demo](#run-the-demo)). A command marked `# live only` is one the demo
does not run: it is interactive, it costs a real model turn, or it changes the live floor's unit or config. Expected
output is from a demo run on a private floor (26 Nov 2026). Ids differ on every run, and long ids are cut here with `…`.

## What runs where (NAS)

| What | Where |
|---|---|
| The unit | `factory-floor.service`, a user unit. It is linked, **not enabled**, so a reboot does not start it (DRAFT dotfiles PR #804). |
| What it runs | `~/mecattaf/factory-floor/bin/agency-service`, which is `agency serve --profile floor` from the **main checkout's source**. |
| The hc core | `hc-core.service` (hc 0.1.22). Socket `/run/user/1000/herdr-core/default.sock`. Workers are its terminals, not children of the floor. |
| Control socket | `/run/user/1000/agency-floor/floor.sock` (0600, in a 0700 directory). Every `agency` verb is one call on it. |
| Web | `127.0.0.1:3082`: the panel `/`, `/healthz`, `/api/floor/*`, and the chat page `/chat/`. On the Zenbook the panel tunnel carries the same port. |
| State | `~/.agency/state/master/factory-floor/`: `orchestrator.sqlite`, `briefs/`, `tokens/`, `mcp/`. It never touches the old `~/.agency/state/master/orchestrator.sqlite`. |
| Host config | `~/.config/agency/factory-floor/floor.jsonc` (0600): recipes, `defaultRecipe`, `cwd`, executor tunables, `standing`. Every block is explained in `packages/service/examples/floor.jsonc`. |
| Profile | `~/.local/state/factory-floor/profiles/floor/`: `package.json` (`agency.profile.bundles`: base, web, chat) and `cordis.patch.yml`. |
| Logs | `journalctl --user -u factory-floor`. |
| The CLI | `~/mecattaf/factory-floor/bin/agency`. It is not on PATH, and node is not either: without node on PATH, `bin/agency` starts one through `nix shell`. That takes 0.9 s per call instead of 0.5 s (measured). |

Before step 1, in a NAS shell (bash; in fish, run `bash` first):

```sh
FF=~/mecattaf/factory-floor
alias agency=$FF/bin/agency
cd $FF
```

Run `agency` with no arguments to get the ten-line "start here", and `agency --help` (or `agency <verb> --help`) for
every verb. `docs/cli.md` is the full reference. Exit codes follow hc: usage 2, not_found 3, unavailable 5,
invalid_params 6, blocked 9, conflict 10, forbidden 13.

## 1. Is it up?

```sh
systemctl --user status factory-floor   # live only
agency status
agency whoami
```

`agency status` is one screen: running or paused, whether herdr-core is connected, the Sources that are on with their
health, the counts of open Tickets and running workers, each held launch with why, and what needs you.

```text
state      running
hc         connected, core 6c0e891de46f7a9460b47ac347407adb (hc 0.1.22)
web        port 3082
sources
           direct unreported
           intent ready: 1 agency; 1 scoped intents; 1 new versions taken in
           scheduled ready: Read 0; superseded 0; invalid 0
           workflow ready: 0 runs under way, 0 nodes waiting for their tickets
tickets    0 open
workers    0 running
needs you  nothing
```

A held launch adds a `held` line with its reason; a Ticket that needs you adds a line under `needs you` with why; a part
that is not ready adds a `problem` line.

`agency whoami` prints `role person`. In a shell of your own the CLI is the floor's person. Inside a terminal the floor
launched, it is that worker.

No floor answers `agency: status: unavailable: no floor listens at …` (exit 5). Then run `systemctl --user start
factory-floor` and read `journalctl --user -u factory-floor -n 50`.

## 2. What can it run? (the estate)

```sh
agency status --estate
agency recipe ls
agency recipe check
agency recipe check fake
```

```text
paused   no
floor    0/3 in process, 3 idle
intents  /home/tom/.agency/intent (source off, read for this view only): 0 with no live Ticket, 0 worked on

RECIPE  HARNESS  CAP  RUNNING  IDLE  LIMIT  USE WHEN
fake    fake     4    0        3     floor  Drills and end-to-end proofs: a program that reports w…

no open Intent without a live Ticket
```

`recipe ls` lists `fake`, `shell` and `claude-haiku` on the live floor, with `DEFAULT yes` on `shell`. `recipe check`
prints `RECIPE OK PROBLEMS`, one row per recipe, and exits 1 when any recipe has a problem.

A floor booted before F34 (`dc1a35c`) answers `--estate` with `not_found: no control method estate` (exit 3). Restart
it at the current main to get the estate.

## 3. Ask for work

`agency say` records a Trigger as you, the floor's owner. A rule admits it: a typed request from the owner is explicit,
so the floor opens a Ticket with no decision to make, and the Ticket launches. The text below carries the fake worker's
`FAKE:hold` marker: the worker then stays `working` until it is typed one line (step 4).

```sh
agency say "change nothing. FAKE:hold until I say go" --recipe fake
agency ticket ls --open
TICKET=$(agency ticket ls --open --json | jq -r '.[0].id')
agency ticket show $TICKET
```

```text
TICKET                            STAGE    ASSIGNMENT                              REPORT  UPDATED                   TITLE
a335e99edeb4fc9e56d2429de5939e8c  working  af5cf4fa479ec0db617275add7878eb4 running  -       2026-11-26T02:09:34.570Z  change nothing. FAKE:hold until I say go

ticket      a335e99edeb4fc9e56d2429de5939e8c
title       change nothing. FAKE:hold until I say go
assignment  af5cf4fa479ec0db617275add7878eb4 running (1 in all)
worker      fl-change-nothing-a335e99e-a1 t1 running
recipe      fake
```

`--recipe` runs the request under that recipe instead of the floor's default. A request that no rule admits (a message
from someone who is not the owner, an unscoped Intent) is ignored, with the reason the rule recorded: `agency view held`
lists what was turned away in the last day, and why. Nobody decides a request, so there is no `eval` command.

**The same with a real Claude (haiku).** One turn, under the live recipe `claude-haiku`. Its cwd is
`/tmp/ff-overnight/real-claude-cwd-2` (see [Traps](#traps)).

```sh
agency say "Write the word PONG into a file named pong.txt in your current working directory, using the Write tool. Then call the orchestrator_report tool with state ready and summary: wrote pong.txt. Do nothing else." --recipe claude-haiku   # live only
```

C16 ran exactly this twice. Each Ticket ended `completed`, about 9 s after the request, on Claude's own
`orchestrator_report ready`.

## 4. Watch the worker, and let it finish

```sh
agency ps
WORKER=$(agency ticket show $TICKET --json | jq -r .binding.name)
agency read $WORKER --lines 8
agency attach $WORKER --read-only   # live only
agency send $WORKER 'go' --if working
agency ticket show $TICKET
agency ticket ls --limit 5
agency view recent --limit 12
agency ps --all
```

```text
WORKER                   ROLE    STATE    HC       TICKET                            RECIPE  ADDRESS
fl-demo-a335e99edeb4-a1  worker  running  working  a335e99edeb4fc9e56d2429de5939e8c  fake    t1

fake-worker ready terminal=t1 ticket=a335e99edeb4fc9e56d2429de5939e8c assignment=af5cf4fa479ec0db617275add7878eb4
HOLD working until one line arrives

TICKET                            STAGE  ASSIGNMENT                              REPORT  UPDATED                   TITLE
a335e99edeb4fc9e56d2429de5939e8c  ended  af5cf4fa479ec0db617275add7878eb4 ended  ready   2026-11-26T02:09:39.562Z  demo

seq  at                        type                ticket       thread                   run
7    2026-11-26T02:09:39.563Z  ticket.ended        a335e99e…    -                        -
6    2026-11-26T02:09:34.621Z  assignment.started  a335e99e…    -                        -
5    2026-11-26T02:09:34.570Z  ticket.created      a335e99e…    -                        -
4    2026-11-26T02:09:34.569Z  thread.subscribed   a335e99e…    direct:9cab077aee9591d8  -
3    2026-11-26T02:09:34.564Z  decision.recorded   -            direct:9cab077aee9591d8  -
2    2026-11-26T02:09:31.455Z  eval.started        -            direct:9cab077aee9591d8  -
1    2026-11-26T02:09:31.438Z  trigger.received    -            direct:9cab077aee9591d8  -
```

- `attach` puts this terminal on the worker's hc terminal; `--read-only` only watches. Ctrl+\ detaches and leaves the
  worker running.
- `send` types one line. With `--if working`, the floor types it only while hc shows the worker working. A worker
  blocked on a question refuses a send (exit 9) unless you add `--force`.
- After the worker's `agency report ready`, the Ticket is `ended` with report `ready`. The worker keeps its terminal
  until its turn ends, at most `executor.stopGraceSeconds` (5 s), then the floor stops it and removes the terminal. `agency ps --all` still lists it,
  with no hc terminal.
- Other views: `agency view needs-me`, `agency view running`, `agency view held` and `agency view parked`.
- To end a Ticket yourself: `agency ticket close <id> --reason canceled`. The reasons are `no-follow-on`,
  `superseded --target <t>`, `denied`, `canceled`, `escalation --target <who>` and `handed_off_to --target <t>`.

## 5. The panel

```sh
curl -s http://127.0.0.1:3082/healthz | jq .status
curl -s http://127.0.0.1:3082/api/floor/overview | jq keys
```

```text
"ok"
["needsMe","overview","status"]
```

Open `http://127.0.0.1:3082/` in a browser (on the Zenbook through the panel tunnel, or on the NAS). It is titled
`agency floor` and shows the Tickets and what needs you. The port is `web.port` in `agency status`.

## 6. The chat page

```sh
curl -s http://127.0.0.1:3082/chat/api/workers | jq .
```

It lists the live terminals of the core the floor follows, its workers among them. A fake worker in its stop grace (step
4) shows as:

```text
[{"worker":"fl-demo-5d7679b8197b-a1","id":"t1","harness":"fake-worker","cwd":"…/work/demo-5d7679b8197b","status":"done","turn":1,"seenTurn":null,"unseen":true,"bound":false}]
```

`bound: false` means there is no transcript to read: only a Claude worker (or another harness with a reader) is bound.
Once the terminals are gone, it prints `[]`.

- **Follow a worker.** Open `http://127.0.0.1:3082/chat/` while a `claude-haiku` Ticket from step 3 runs (live only).
  The index lists the worker. Its page, `/chat/<worker>`, shows the turns as Claude writes them. It lets you send,
  steer, queue and cancel, and it shows an approval card when Claude asks for a tool.
- **A hand-started Claude** in an hc terminal on the live core is adopted after its first prompt, and it gets
  `floor.chat.*` labels. This is eager adoption, on by default; Tom has not ruled on it. It is measured on a private
  core only (C13).
- **A worker that reports drops off the page.** The floor stops it after its own `ready` report, and with `removeEnded`
  (the default) its card goes `closed`, then `gone`.
  - From F25 (`8c48f2f`) and G1 (`47db498`) on, the worker first keeps running until its turn ends, at most
    `executor.stopGraceSeconds` (default 5), so Claude finishes writing that turn. A program with no OSC 7501 status
    (`dsh headless`) is not killed if it exits inside that time (I1).
  - A floor booted before that commit kills it about 0.6 s after the report, mid-turn, and the page never shows `done`.
    The live floor booted at `d4fa55c` does this until it is restarted.

## 7. A workflow

```sh
RUN=$(agency workflow start tests/e2e/fixture-3.workflow.js --recipe fake --args '{"tag":"tom"}' --cwd /tmp --json | jq -r .run_id)
agency workflow status $RUN
agency workflow trace $RUN
agency workflow ls
```

`workflow start` answers `{"run_id":"wf-…","state":"started","name":"e2e-fixture-3"}`. A few seconds later, `workflow
status` shows the run `completed`, with three nodes (a1, a2, b1). Each node is a Ticket that its run admitted: none
waits for anyone. `workflow trace` prints the run's journal. b1's reply is `{"a1":"alpha-tom","a2":"beta-tom"}`: the
first wave's replies reached the second. `--cwd` is the directory every node works in. `agency workflow abort <run>
--reason …` ends a run, and its open node Tickets stop.

## 8. Pause and resume

```sh
agency pause --reason 'trying pause'
agency status
agency resume --reason 'done trying'
```

`pause` prints `paused`, `agency status` shows `paused   yes`, and `resume` prints `running`. While paused, Sources still
record Triggers, but evaluation, launches and replies wait.

## 9. Add a recipe

A recipe is a block under `"recipes"` in `~/.config/agency/factory-floor/floor.jsonc`. Copy one from
`packages/service/examples/floor.jsonc` (fake, shell, claude, codex, dsh, opencode), give it a new name and keep `argv[0]`
absolute. A second fake recipe, for example:

```jsonc
"fake-two": {
  "harness": "fake",
  "argv": ["/nix/store/…-nodejs-24.18.0/bin/node", "/home/tom/mecattaf/factory-floor/packages/testkit/src/fake-worker.mjs", "{brief}"],
  "env": { "AGENCY_BIN": "/home/tom/mecattaf/factory-floor/bin/agency", "AGENCY_NODE": "/nix/store/…-nodejs-24.18.0/bin/node" },
  "reportsStatus": true,
  "use_when": "A second fake, to see a new recipe arrive.",
  "caveat": "Does no work."
}
```

Then load it, and check it:

```sh
agency recipe reload
systemctl --user restart factory-floor   # live only, and only on a floor booted without recipe.reload
agency recipe ls
agency recipe show fake-two
agency recipe check fake-two
```

- **`agency recipe reload`.** It reads `floor.jsonc` again and swaps the recipes and `defaultRecipe` at once; workers
  that run keep the argv they started with. It prints `reloaded <n> recipes from <path>`, then the default and the
  recipes `added`, `removed` and `changed`, and under `not reloaded` the blocks the file changed that only a restart
  reads (`standing`, `executor`, …). A file that does not load exits 6 (`invalid_params`) with its problems, and the
  floor keeps the recipes it had. A floor booted before this handler answers `not_found: no control method
  recipe.reload on this floor` (exit 3); there, the restart above is the way to load a new recipe.
- **A restart** takes a few seconds. It keeps the database and leaves running workers alone: the floor launches each
  worker with `outlive_parent`, so it lives on as an hc terminal, and the next boot adopts it (`boot adopted=1`,
  measured in F22's restart drill after a kill).
- **A file that does not parse** stops the start with exit 78. The unit does not restart after 78: fix the file, then
  run `systemctl --user start factory-floor`.

## 10. Stop it (and start it again)

```sh
systemctl --user stop factory-floor   # live only
systemctl --user start factory-floor   # live only
journalctl --user -u factory-floor -n 50   # live only
```

- **Stop.** `stop` sends SIGTERM. The floor exits 0 and removes its control socket. `agency status` then exits 5.
- **Start.** `start` boots the main checkout as it is at that moment, and prints `agency: serving profile floor (13 rows
  active, internals on)` to the journal.
- **The hc core is a separate unit** (`hc-core.service`). Stopping the floor leaves the core and its terminals running.
- **Never enabled.** Nothing starts the floor at boot until #804 is merged and `systemctl --user enable` is run.

## Run the demo

```sh
scripts/demo --private --transcript /tmp/demo.txt
scripts/demo --socket /run/user/1000/agency-floor/floor.sock --transcript /tmp/demo-live.txt   # live only
```

- **`--private`** runs inside `~/.local/bin/runtime-test`. It starts its own hc core and its own floor there, with
  bundle-chat added through `agency plugin add`. It runs steps 1 to 10: step 9 adds `fake-two` to its own
  `floor.jsonc`, and step 10 stops its floor with SIGTERM. Afterwards it checks that the real
  `/run/user/1000/{herdr-core,agency-floor}` did not change. It takes about 40 s.
- **`--socket PATH`** drives an existing floor as its person. That floor needs the `fake` recipe, must not be paused,
  and nobody decides its request: a rule admits it.
  - It makes one fake Ticket and one 3-node workflow, and pauses the floor for about a second.
  - Step 9 only reads the recipes there, and step 10 prints `SKIP`: the demo never edits a config or stops a floor it
    did not start.
  - `--private --as-live` runs that exact path on a private floor.
- **There is no default.** Plain `scripts/demo` exits 2 and asks for a target.

Each step prints one line (`PASS 3 say, admitted by rule: Trigger direct:… -> Ticket … (admitted by rule), worker …`), and the
run ends with `DEMO OK`. A failing step prints `FAIL <n> <step>: <why>`, followed by the log's tail, and the run exits
1.

## Traps

Measured tonight (F21, C12, C16). The first group is about real Claude workers.

1. **A fresh cwd stops on Claude's folder-trust dialog.** The worker shows `blocked:permission` "trust this folder" in
   `agency ps`, and `/chat/` shows no card. The dialog's cursor starts on "No, exit": Enter alone quits Claude. To
   answer it: `agency attach <worker>`, then Down, then Enter. Or run Claude in a directory the seat already trusts. The
   live `claude-haiku` recipe runs in `/tmp/ff-overnight/real-claude-cwd-2`, and the next NAS boot empties `/tmp`. After
   that, every `claude-haiku` Ticket fails to launch or stops on the dialog. Choosing a lasting cwd is Tom's decision.
2. **The seat's `auto` permission mode applies to workers.** `CLAUDE_CONFIG_DIR=/home/tom/.claude-work` brings its
   `settings.json` with `defaultMode: auto`. `--allowedTools` pre-approves tools; it does not restrict them, and in F21
   Bash ran with no card. The live recipe passes `--permission-mode default`, so approvals reach `/chat/` as cards.
3. **`--strict-mcp-config` does not keep Claude to one server.** The built-in `claude-in-chrome` and the plugin server
   `easel` start beside `orchestrator`.
4. **Workers write under `$HOME` (`/home/tom` on the live floor):**
   - native-messaging manifests in `~/.config/<browser>/NativeMessagingHosts/`;
   - `~/.local/share/applications/claude-code-url-handler.desktop`;
   - MCP logs under `~/.cache/claude-cli-nodejs/`;
   - in the config dir: the trust entry in `.claude.json`, and `history.jsonl`.
5. **`{brief}` comes right after the program** in a Claude argv. `--allowedTools` and `--mcp-config` take several values
   each, so a brief at the end is read as one more tool name, and Claude starts with no task.

The second group is about the floor itself.

6. **The live floor runs the main checkout's source.** A landing changes what the next `agency` call runs. The server
   keeps the code it booted until it restarts.
7. **`agency plugin` and `agency --dump-config` look for the profile under `~/.local/state/agency-floor` by default.** The
   unit's profile is under `~/.local/state/factory-floor`, so set `AGENCY_FLOOR_HOME=~/.local/state/factory-floor` for
   either command. A serving floor recomposes by itself when the profile's bundle list changes.
8. **`herdr-core ls --json` rows carry no labels.** Find a floor worker with `herdr-core ls --label floor.ticket=<id>`,
   then read its labels with `herdr-core get <address>`. `tests/e2e/live-smoke.sh --socket <floor.sock>` does that for
   one fake Ticket on a running floor (`--private` runs it on a core and floor of its own).
9. **No agent gates admission.** There is no brain and no `eval` command: rules admit a typed request from the owner, an
   Intent and a scheduled occurrence, and ignore the rest with the reason (`agency view held`). `standing` in `floor.jsonc`
   and `agency up` keep helpers a person or a worker types to (the commented `standing` block in
   `packages/service/examples/floor.jsonc`); they decide nothing.
