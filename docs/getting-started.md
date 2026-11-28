# Getting started with the floor

The floor (`agency`) is a Cordis service on herdr-core. A Source records a **Trigger** (you said something, an Intent
file, a due scheduled item, a workflow node). A rule admits it as a **Ticket**: no agent and no person decides. Each
**Assignment** of a Ticket runs as a **worker**: an hc terminal that runs a **recipe** (the fake worker, a shell, Claude
Code). The worker reports `ready`, and the Ticket ends.

This page gives ten steps you can paste, each with what it prints. `scripts/demo` runs the same steps with the fake
recipe and prints `PASS` per step (see [Run the demo](#run-the-demo)). Ids differ on every run, and long ids are cut
here with `…`. Output was taken from a run of the demo on a private floor on 28 Nov 2026.

## What runs where

| What | Where |
|---|---|
| The floor | `bin/agency-service`, which is `agency serve --profile floor` run from this checkout's source. Run it by hand, or from a user unit of your own. |
| The hc core | A herdr-core you start (`herdr-core server start`, hc 0.1.22). The floor follows `$XDG_RUNTIME_DIR/herdr-core/default.sock`, or `HC_SOCKET`, and never starts a core. Workers are its terminals, not children of the floor. |
| Control socket | `$XDG_RUNTIME_DIR/agency-floor/floor.sock` (0600, in a 0700 directory). Every `agency` verb is one call on it. |
| Web | Off in the default profile. A profile that lists `@factory-floor/bundle-web` serves the panel `/`, `/healthz` and `/api/floor/*` on `127.0.0.1:3082` (the `FACTORY_FLOOR_PORT` variable overrides the port), and `bundle-chat`'s `chat-web` row (off) adds `/chat/`. |
| State | `~/.agency/state/master/factory-floor/`: `orchestrator.sqlite`, `briefs/`, `tokens/`, `mcp/`. |
| Host config | `~/.config/agency/factory-floor/floor.jsonc`: the owner, recipes, `defaultRecipe`, `cwd`, executor tunables. Every block is explained in `packages/service/examples/floor.jsonc`. |
| Profile | `$AGENCY_FLOOR_HOME/profiles/floor/` (default home `~/.local/state/agency-floor`): `package.json` (`agency.profile.bundles`) and `cordis.patch.yml`. |

For a first try without touching anything of yours, run `scripts/demo --private`: it starts a core and a floor of its
own inside `runtime-test`. To follow the steps by hand, start your own, as the [README](../README.md#start-it-and-the-first-commands)
shows, with the `fake` recipe's HOST paths filled in (steps 3 and 4 name it and hold its worker on a marker), then, in a
shell at the root of the checkout:

```sh
alias agency=$PWD/bin/agency
```

Run `agency` with no arguments to get a short "start here", and `agency --help` (or `agency <verb> --help`) for every
verb. [`cli.md`](cli.md) is the full reference. Exit codes follow hc: usage 2, not_found 3, unavailable 5,
invalid_params 6, blocked 9, conflict 10, forbidden 13.

## 1. Is it up?

```sh
agency status
agency whoami
agency commands ls
agency tree
agency agencies ls
```

`agency status` is one screen: running or paused, whether herdr-core is connected, the Sources that are on with their
health, the counts of open Tickets and running workers, each held launch with why, and what needs you:

```text
state      running
hc         connected, core 747d6d4c68fdd88de82748aa7bb2fa74 (hc 0.1.22)
web        port 44095
sources
           direct unreported
           intent ready: The core finds no agency, so no Intent directory is read
           scheduled ready: Read 0; superseded 0; invalid 0
           workflow ready: 0 runs under way, 0 nodes waiting for their tickets
tickets    0 open
workers    0 running
needs you  nothing
```

A held launch adds a `held` line with its reason; a Ticket that needs you adds a line under `needs you` with why; a part
that is not ready adds a `problem` line.

`agency whoami` says `role person` (use `--json` for the object). In a shell of your own the CLI is the floor's person.
Inside a terminal the floor launched, it is that worker.

`agency commands ls` prints the one command table, the core's commands (`commands.*`, `agencies.*`, `tree`) and the
floor's (`status`, `say`, `ticket.*`, `workflow.*` …) together, and `agency tree` prints the plugin rows the program
composed, each with its package and phase (`active`, or `disposed` for a row that is switched off):

```text
id                 name                                       enabled  phase     error
include            cordis:include                             true     active    -
logger             @deepseek-ai/cordis-plugin-logger-console  true     active    -
timer              @deepseek-ai/cordis-plugin-timer           true     active    -
commands           @agency/commands                           true     active    -
commands-socket    @agency/commands-socket                    true     active    -
…
source-github      @factory-floor/floor/sources/github        false    disposed  -
```

`agency agencies ls` lists the agencies on the machine: folders that hold a `.agency/` folder, the home folder's first.

No floor answers `agency: status: unavailable: no floor listens at …` (exit 5): start one.

## 2. What can it run? (the estate)

```sh
agency status --estate
agency recipe ls
agency recipe check
agency recipe check fake
```

```text
paused   no
floor    0 in process
intents  source on: 0 with no live Ticket, 0 worked on

RECIPE  HARNESS  RUNNING  USE WHEN
fake    fake     0        Drills, proofs and scripts/demo: a program that r…

no open Intent without a live Ticket
```

`recipe ls` lists each recipe and marks the default one (`DEFAULT yes`). `recipe check` prints `RECIPE OK PROBLEMS`, one
row per recipe, and exits 1 when any recipe has a problem.

## 3. Ask for work

`agency say` records a Trigger as the floor's owner (the `owner` of `floor.jsonc`). The rule admits it as a Ticket, so
nothing waits for a decision. `--recipe` runs it under that recipe instead of the floor's `defaultRecipe`. The text below
carries the fake worker's `FAKE:hold` marker: the worker then stays `working` until it is typed one line (step 4).

```sh
agency say "change nothing. FAKE:hold until I say go" --recipe fake --json
TICKET=$(agency ticket ls --json | jq -r '.[0].id')
agency ticket show $TICKET
```

```text
{
  "trigger": "direct:73a70199b94c08f9",
  "thread": "direct:73a70199b94c08f9",
  "received": "stored"
}
ticket      d7a6dc58e039c284e23c122048631c57
title       change nothing. FAKE:hold until I say go
assignment  840c41e84a51aad199a4c3c730a892f8 running (1 in all)
worker      fl-change-nothing-fa-d7a6dc58-a1 t1 running
recipe      fake
…
```

The Ticket's title is the first line of what you said. A request that no rule admits (a message that is not the owner's
own words, an Intent with no "Done means" section) is ignored, and its Decision says why: `agency view held` lists what
was turned away in the last day, and why. Nobody decides a request, so there is no `eval` command.

**The same with a real Claude.** The example's `defaultRecipe` is `claude`, Claude Code with every permission open (see
[`recipes.md`](recipes.md)): fill its HOST path and account, then say it again without `--recipe`. Its folder must be one
the account already trusts, or sit below one (see [Traps](#traps)).

## 4. Watch the worker, and let it finish

```sh
agency ps
WORKER=$(agency ticket show $TICKET --json | jq -r .binding.name)
agency read $WORKER --lines 8
agency attach $WORKER --read-only
agency send $WORKER 'go' --if working
agency ticket show $TICKET
agency ticket ls --limit 5
agency view needs-me
agency view recent --limit 12
agency ps --all
```

```text
WORKER                            AGENCY  ROLE    STATE    HC       TICKET                            RECIPE  ADDRESS
fl-change-nothing-fa-d7a6dc58-a1  master  worker  running  working  d7a6dc58e039c284e23c122048631c57  fake    t1

fake-worker ready terminal=t1 ticket=d7a6dc58e039c284e23c122048631c57 assignment=840c41e84a51aad199a4c3c730a892f8
HOLD working until one line arrives

TICKET                            AGENCY  STAGE  ASSIGNMENT                              REPORT  UPDATED                   TITLE
d7a6dc58e039c284e23c122048631c57  master  ended  840c41e84a51aad199a4c3c730a892f8 ended  ready   2026-11-28T00:32:50.416Z  change nothing. FAKE:hold until I say go

seq  at                        type                ticket                            thread                   run
7    2026-11-28T00:32:50.416Z  ticket.ended        d7a6dc58e039c284e23c122048631c57  -                        -
6    2026-11-28T00:32:45.960Z  assignment.started  d7a6dc58e039c284e23c122048631c57  -                        -
5    2026-11-28T00:32:45.911Z  ticket.created      d7a6dc58e039c284e23c122048631c57  -                        -
…
```

- `attach` puts this terminal on the worker's hc terminal; `--read-only` only watches. Ctrl+\ detaches and leaves the
  worker running.
- `send` types one line. With `--if working`, the floor types it only while hc shows the worker working. A worker
  blocked on a question refuses a send (exit 9) unless you add `--force`.
- After the worker's `agency report ready`, the Ticket is `ended` with report `ready`. The worker keeps its terminal
  until its turn ends, at most `executor.stopGraceSeconds` (5 s), then the floor stops it and removes the terminal.
  `agency ps --all` still lists it, with no hc terminal.
- Other views: `agency view needs-me`, `agency view running`, `agency view held` and `agency view parked`.
- To end a Ticket yourself: `agency ticket close <id> --reason canceled`. The reasons are `no-follow-on`,
  `superseded --target <t>`, `denied`, `canceled`, `escalation --target <who>` and `handed_off_to --target <t>`.

## 5. The panel

The panel is on only where the profile lists `@factory-floor/bundle-web`. Take the port from `agency status`.

```sh
curl -s http://127.0.0.1:3082/healthz | jq .status
curl -s http://127.0.0.1:3082/api/floor/overview | jq keys
```

```text
"ok"
["needsMe","overview","status"]
```

Open `http://127.0.0.1:3082/` in a browser. It is titled `agency floor` and shows the Tickets and what needs you.

## 6. The chat page

The chat service is in the default profile and has no page. `agency chat ls` lists the workers and `agency chat read
<worker>` prints the last turns of one. The page is the `chat-web` row of `@factory-floor/bundle-chat`, off by default: a
profile that lists `bundle-web` turns it on with `- id: chat-web` / `disabled: false` in its `cordis.patch.yml`.

```sh
curl -s http://127.0.0.1:3082/chat/api/workers | jq .
```

It lists the live terminals of the core the floor follows, its workers among them, and prints `[]` when there are none.
`bound: false` means there is no transcript to read: only a Claude worker (or another harness with a reader) is bound.

- **Follow a worker.** Open `http://127.0.0.1:3082/chat/` while a Claude Ticket runs. The index lists the worker. Its
  page, `/chat/<worker>`, shows the turns as Claude writes them. It lets you send, steer, queue and cancel, and it shows
  an approval card when Claude asks for a tool.
- **A hand-started Claude** in an hc terminal on the same core is adopted after its first prompt, and it gets
  `floor.chat.*` labels.
- **A worker that reports drops off the page.** The floor stops it after its own `ready` report, and with `removeEnded`
  (the default) its card goes `closed`, then `gone`. The worker first keeps running until its turn ends, at most
  `executor.stopGraceSeconds` (default 5), so Claude finishes writing that turn.

## 7. A workflow

```sh
RUN=$(agency workflow start tests/e2e/fixture-3.workflow.js --recipe fake --args '{"tag":"demo"}' --cwd /tmp --json | jq -r .run_id)
agency workflow status $RUN
agency workflow trace $RUN
agency workflow ls
```

`workflow start` answers `{"run_id":"wf-…","state":"started","script_sha256":"…","name":"e2e-fixture-3"}`. A few seconds
later, `workflow status` shows the run `completed`, with three nodes (a1, a2, b1). Each node is a Ticket that its run
admitted. `workflow trace` prints the run's journal. b1's reply is `{"a1":"alpha-demo","a2":"beta-demo"}`: the first
wave's replies reached the second. `--cwd` is the directory every node works in. `agency workflow abort <run> --reason
…` ends a run, and its open node Tickets stop.

## 8. Pause and resume

```sh
agency pause --reason 'trying pause'
agency status
agency resume --reason 'done trying'
```

`pause` prints `"paused": true`, `agency status` shows `paused   yes`, and `resume` prints `"paused": false`. While
paused, Sources still record Triggers, but admission, launches and replies wait.

## 9. Add a recipe

A recipe is a block under `"recipes"` in `floor.jsonc`. Copy one from `packages/service/examples/floor.jsonc` (fake,
shell, claude), give it a new name and keep `argv[0]` absolute. A second fake recipe, for example:

```jsonc
"fake-two": {
  "harness": "fake",
  "argv": ["/path/to/node", "/path/to/agency/packages/testkit/src/fake-worker.mjs", "{brief}"],
  "env": { "AGENCY_BIN": "/path/to/agency/bin/agency", "AGENCY_NODE": "/path/to/node" },
  "reportsStatus": true,
  "use_when": "A second fake, to see a new recipe arrive.",
  "caveat": "Does no work."
}
```

Then load it, and check it:

```sh
agency recipe reload
agency recipe ls
agency recipe show fake-two
agency recipe check fake-two
```

`agency recipe reload` reads `floor.jsonc` again and swaps the recipes and `defaultRecipe` at once; workers that run keep
the argv they started with. It prints `reloaded <n> recipes from <path>`, then the default and the recipes `added`,
`removed` and `changed`, and under `not reloaded` the blocks the file changed that only a restart reads (`executor`, …).
A file that does not load exits 6 (`invalid_params`) with its problems, and the floor keeps the recipes it had. A
restart keeps the database and leaves running workers alone: the floor launches each worker with `outlive_parent`, so it
lives on as an hc terminal, and the next boot adopts it. A file that does not parse stops the start with exit 78.

## 10. Stop it (and start it again)

Stop the floor with SIGTERM (Ctrl+C in its terminal, or `kill <pid>`; a user unit's `stop` sends the same). It exits 0
and removes its control socket, and `agency status` then exits 5. The hc core is separate: stopping the floor leaves the
core and its terminals running, and the next start adopts the workers still in it.

## Run the demo

```sh
scripts/demo --private --transcript /tmp/demo.txt
scripts/demo --socket "$XDG_RUNTIME_DIR/agency-floor/floor.sock" --transcript /tmp/demo-live.txt
```

- **`--private`** runs inside `runtime-test`. It starts its own hc core and its own floor there, with bundle-chat added
  through `agency plugin add` and its `chat-web` row turned on. It runs steps 1 to 10: step 9 adds `fake-two` to its own `floor.jsonc`, and step 10 stops
  its floor with SIGTERM. Afterwards it checks that the real `/run/user/<uid>/{herdr-core,agency-floor}` did not change.
  It takes about 40 s.
- **`--socket PATH`** drives an existing floor as its person. That floor needs the `fake` recipe, which the demo names,
  and must not be paused; a rule admits the demo's request, and nobody decides it.
  - It makes one fake Ticket and one 3-node workflow, and pauses the floor for about a second.
  - Step 9 only reads the recipes there, and step 10 prints `SKIP`: the demo never edits a config or stops a floor it
    did not start.
  - `--private --as-live` runs that exact path on a private floor.
- **There is no default.** Plain `scripts/demo` exits 2 and asks for a target.

Each step prints one line (`PASS 3 say, admitted by rule: Trigger direct:… -> Ticket … (admitted by rule), worker …`), and
the run ends with `DEMO OK`. A failing step prints `FAIL <n> <step>: <why>`, followed by the log's tail, and the run exits 1.

## Walk through it by hand

```sh
scripts/demo --walk
```

The walk-through is the demo for a person to type. Like `--private`, it runs inside `runtime-test` and starts its own hc
core and its own floor there. It prints six steps with their exact commands, then opens an interactive shell in the same
sandbox. In that shell `agency` reaches the demo floor and no other, and `HOME` is the floor's temporary home. Every
worker is a fake one.

- The six steps: one program on one socket; a typed request and an Intent file, each admitted as a Ticket by rule; a
  Ticket that follows its worker's pull request, with a stub `gh` standing in for GitHub; a workflow whose nodes become
  Tickets; a scheduled record admitted by rule; and a floor restart that adopts the worker it had running.
- `demo-steps` prints the steps again. `demo-pr`, `demo-schedule` and `demo-floor restart` play GitHub, the scheduled
  heartbeat, and a crash and a restart for steps 3, 5 and 6.
- Leave the shell (`exit`, or Ctrl-D), and the floor and the core stop. The demo then checks that the real
  `/run/user/<uid>/{herdr-core,agency-floor}` did not change.
- It never takes `--socket`. `--transcript FILE` keeps the demo's own lines and the floor's log (not what you type), and
  `--keep` leaves the test root in `/var/tmp`.

## Traps

The first group is about real Claude workers.

1. **A fresh cwd stops on Claude's folder-trust dialog.** The worker shows `blocked:permission` "trust this folder" in
   `agency ps`, and `/chat/` shows no card. The dialog's cursor starts on "No, exit": Enter alone quits Claude. To
   answer it: `agency attach <worker>`, then Down, then Enter. Or trust a folder above it once (run `claude` there and
   answer the dialog): outside a git repository, every folder below a trusted one is trusted too, so trusting the floor's
   work root spares every Ticket's folder ([`recipes.md`](recipes.md)).
2. **The recipe sets the permission mode.** The shipped `claude` recipe passes `--dangerously-skip-permissions`, so no
   tool asks and the worker can run any command. A recipe without it gets the account's own mode: `CLAUDE_CONFIG_DIR`
   brings its `settings.json`, and a `defaultMode: auto` there applies. `--allowedTools` pre-approves tools; it does not
   restrict them. A recipe that passes `--permission-mode default` makes approvals reach `/chat/` as cards.
3. **`--strict-mcp-config` does not keep Claude to one server.** The built-in `claude-in-chrome` and plugin servers start
   beside `orchestrator`.
4. **Workers write under `$HOME`:**
   - native-messaging manifests in `~/.config/<browser>/NativeMessagingHosts/`;
   - `~/.local/share/applications/claude-code-url-handler.desktop`;
   - MCP logs under `~/.cache/claude-cli-nodejs/`;
   - in the config dir: the trust entry in `.claude.json`, and `history.jsonl`.
5. **`{brief}` comes right after the program** in a Claude argv. `--allowedTools` and `--mcp-config` take several values
   each, so a brief at the end is read as one more tool name, and Claude starts with no task.

The second group is about the floor itself.

6. **A floor started from a checkout runs that checkout's source.** A change to the files changes what the next `agency`
   call runs. The server keeps the code it booted until it restarts.
7. **`agency plugin` and `agency --dump-config` look for the profile under `~/.local/state/agency-floor` by default.** If
   your floor's profile is elsewhere, set `AGENCY_FLOOR_HOME` for either command. A serving floor recomposes by itself
   when the profile's bundle list changes.
8. **`herdr-core ls --json` rows carry no labels.** Find a floor worker with `herdr-core ls --label floor.ticket=<id>`,
   then read its labels with `herdr-core get <address>`. `tests/e2e/live-smoke.sh --socket <floor.sock>` does that for
   one fake Ticket on a running floor (`--private` runs it on a core and floor of its own).
9. **No agent gates admission.** There is no brain and no `eval` command: rules admit a typed request from the owner, a
   scoped Intent and a scheduled occurrence, and ignore the rest with the reason (`agency view held`). `standing` in
   `floor.jsonc` and `agency up` keep helpers a person or a worker types to (the commented `standing` block in
   `packages/service/examples/floor.jsonc`); they decide nothing.
