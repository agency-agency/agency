# factory-floor: the `agency` CLI

factory-floor is a work floor for coding agents. It runs on [herdr-core](https://github.com/herdrdev/herdr-core)
(`hc`), the terminal server. Work reaches the floor as **Triggers**: something you said, an Intent file, a workflow
node, a scheduled occurrence. A person or the **brain** decides each candidate. An accepted candidate becomes a
**Ticket**. Each **Assignment** of a Ticket runs as a **worker**, an hc terminal that runs a native agent (Claude
Code, Codex, dsh, opencode) or a plain program. The worker ends its own Ticket with `agency report`, either from its
shell or through the `orchestrator_report` MCP tool.

The floor is one Cordis service (`agency serve`) with one state directory and one writer. You drive it with `agency`,
one verb per call on a local control socket. A read-only web panel and a `/chat/<worker>` page sit on one loopback
port. People, workers and the brain all use the same commands. The floor decides who the caller is from the hc
terminal and its launch token.

```
Source ─Trigger─▶ Thread ─▶ Eval ─(person: agency eval decide │ brain: orchestrator_eval_decide)─▶ Ticket
                                                                                                    │ Assignment
             agency report / orchestrator_report ◀── worker = hc terminal running a recipe ◀───────┘ (CONWIP-admitted)
```

## Quick start

These five commands assume a floor is serving: `systemctl --user start factory-floor` on the NAS, or
`scripts/demo --private` for a private one (see below). On a host without node on PATH, `bin/agency` starts one
through `nix shell`.

```sh
alias agency=~/mecattaf/factory-floor/bin/agency
agency status                                    # hc, the brain, the web port, Ticket counts, CONWIP, health
agency say "write PONG into /tmp/pong.txt"       # a direct Trigger from the floor's owner
agency eval ls                                   # the candidate it made, with its Eval id
agency eval decide <eval> --accept --recipe fake --title pong --scope 'one file' --reason 'first try'
agency ps                                        # the worker: its hc address, state and recipe
```

The `fake` recipe does no work. It reports `ready`, and the Ticket ends `completed`. Accept with a real recipe (such
as `claude`, in [`docs/recipes.md`](docs/recipes.md)) to have an agent do the work. Then try `agency attach <worker>`,
`agency ticket show <ticket>`, `agency view needs-me`, and the panel at `http://127.0.0.1:3082/`.

- [`docs/getting-started.md`](docs/getting-started.md): ten steps you can paste, each with its expected output,
  from status to a workflow run, plus the traps of real Claude workers.
- `scripts/demo --private` runs those steps with the fake recipe. It uses a private hc core and floor under
  `~/.local/bin/runtime-test` and prints `PASS` per step. `scripts/demo --socket <path>` drives an existing floor
  as its person.
- `agency` with no arguments prints a ten-line "start here". `agency --help` lists every verb.

## Running a floor

| What | Where |
|---|---|
| Entry | `bin/agency serve --profile <name\|dir>`: node 24 with `--expose-internals --experimental-transform-types`, straight from source. There is no build step. |
| Unit | `factory-floor.service` (dotfiles `home/factory-floor.nix`) runs `bin/agency-service`, which maps `FACTORY_FLOOR_*` onto the profile and execs `agency serve --profile floor`. Exit 78 is a config error, and the unit does not restart it. The Nix package and Home Manager module are in `flake.nix` and `nix/`. |
| Host config | `~/.config/agency/factory-floor/floor.jsonc`: the owner, recipes, `defaultRecipe`, `cwd`, executor tunables, standing workers. Every block is explained in [`packages/service/examples/floor.jsonc`](packages/service/examples/floor.jsonc). |
| Profile | `$AGENCY_FLOOR_HOME/profiles/<name>/`, which holds `package.json` (`agency.profile.bundles`) and `cordis.patch.yml`. The default bundles are `@agency/bundle-core` and `@factory-floor/bundle-base`. Add `@factory-floor/bundle-web` for the panel and `@factory-floor/bundle-chat` for `/chat/`. `agency plugin --profile <p> add <bundle>` edits the list, and a serving floor recomposes. |
| State | `~/.agency/state/master/factory-floor/`: `orchestrator.sqlite` (schema marker `floor-1`), `briefs/`, `tokens/`, `mcp/`. It starts empty. Nothing is imported from the superagent's database. |
| hc | The floor connects to the core at `$XDG_RUNTIME_DIR/herdr-core/default.sock` (hc 0.1.22) and never starts one. Its terminals carry the `floor.*` labels. |
| Control socket | `$XDG_RUNTIME_DIR/agency-floor/<profile>.sock`, mode 0600 in a 0700 directory. |
| Web | `127.0.0.1:3082` by default: `/` (panel), `/healthz`, `/api/floor/*`, `/chat/`. |

## Documentation

| Page | What it covers |
|---|---|
| [`docs/getting-started.md`](docs/getting-started.md) | What runs where, ten pasteable steps, the demo, the traps |
| [`docs/concepts.md`](docs/concepts.md) | The domain in nine short sections: the floor, work, CONWIP, workers and recipes, attention, Evals, workflows, chat, commands |
| [`docs/cli.md`](docs/cli.md) | Every verb, its flags and its control method. It is generated from `packages/cli/src/verbs.ts`, and a spec checks it. |
| [`docs/recipes.md`](docs/recipes.md) | How to write a recipe: fields, placeholders, environment rules, routing, caps, step recipes, standing workers, one section per harness |
| [`docs/conventions.md`](docs/conventions.md) | Run mode, pins, package and Cordis rules, names, test safety, gates, landing |
| [`docs/chat/`](docs/chat/) | The chat page for operators, the harness contract, adding a reader |
| [`docs/experimental/workflow-cordis.md`](docs/experimental/workflow-cordis.md) | The verdict of the Cordis-native workflow spike |
| [`docs/upstream/`](docs/upstream/) | The superagent's own docs at `27e244b`, kept for reference, with a then/now table |

Several packages have a README of their own: `boot`, `hc`, `hc-client`, `mcp`, `service`, `workflow`
(`VENDORED.md`) and most of `chat/*`.

## Packages

| Package | What |
|---|---|
| `core` | The domain engine: Evals, Tickets, Assignments, Intake, Replies, the model, ports, reasons. It is lifted verbatim from the superagent. |
| `store` | SQLite store (`floor-1`), the event log, durable effects, kv, the state-directory lock, health |
| `floor` | The `orchestrator` service: policy, settings, the assessor, the hc executor, the four Sources, the `orchestrator_*` tools, views, the brain plugin |
| `hc-client`, `hc` | The herdr-core wire client (ripped from Ovis), `HcPort`, `FakeHc`, the `floor.*` labels, the `hc` service |
| `control`, `cli`, `mcp` | The control socket (JSON-RPC wire, server, handlers), the `agency` verbs, the stdio MCP bridge `agency mcp` |
| `workflow`, `workflow-engine` | The vendored Substrate interpreter and the `workflowEngine` service with its `workflow/*` events |
| `webserver`, `web` | One loopback listener with route discipline; the floor's JSON API and its server-rendered panel |
| `boot` | The launcher: profiles, ordered patch layers, the required-row audit, fail-loud exit, the profile watch, `agency plugin` |
| `bundle-base`, `bundle-web`, `bundle-chat`, `service` | Patch layers a profile lists; what the unit runs; the example host config and profile |
| `testkit` | OSC 7501 encoder, the fake worker, the fake brain |
| `chat/*` | The chat page and its parts: one reader per harness (claude, codex, dsh, pi, grok, opencode, agy), OSC 7501 status, the send queue, the approval hub, `ChatService`, the Cordis plugin, the `/chat` page |
| `experimental/*` | The workflow-on-Cordis spike (variants V1 to V5, Y7). Nothing in the floor imports them. |

## Checks and proofs

| Command | What it runs |
|---|---|
| `./check` | `scripts/lineage-check`, one typecheck over the workspace, every unit spec. `./check --quick` runs only changed packages. |
| `./check-runtime` | Every `*.rt.spec.ts` and `tests/e2e`, one file at a time, inside `~/.local/bin/runtime-test`. Each starts a private hc core and never touches the live one. |
| `tests/e2e/proof.sh` | The whole floor through the CLI on a private core: Intent → candidate → accept → hc terminal with `floor.*` labels → the worker's own `agency report ready` → Ticket completed. Then `say`, a person's closure, the standing fake brain deciding a card, a 3-node workflow with no Eval per node, the panel, and a clean SIGTERM. |
| `tests/e2e/drills/run.sh` | Seven drills: core restart and holder loss (cut), the closure reasons, a floor `kill -9` (restart), exits without a report, a blocked worker, silence and nudges, CONWIP holds |
| `tests/e2e/lifecycle.sh` | A person's verbs after the accept: `ticket retry` (and `--recipe`), `ticket handoff`, `ticket block` and `resolve`, `workflow abort` of a run whose nodes never report, and `ps --all` listing every ended worker. |
| `tests/e2e/claude-worker.sh` | One real Claude Code (haiku) worker through the floor on a private core. It is manual: it spends a model turn, so no spec runs it. |

What was run on 26 Nov 2026, the night of the first build:
- The proof, all seven drills and the lifecycle proof passed under `./check-runtime`.
- One real Claude Code 2.1.331 worker completed its Ticket with its own `orchestrator_report`.
- The floor went live on the NAS as `factory-floor.service` against the declared hc 0.1.22 core. There, fake and
  real haiku Tickets completed, and an approval card was allowed through the chat page's API.

## Known gaps

- **Brain.** A real Claude brain (haiku) has decided a candidate through its MCP tool, on a private core only
  (`tests/e2e/claude-brain.sh`). The live floor has no standing brain, so a person decides with `agency eval decide`.
- **Unbuilt verbs.** `agency discover` and `agency handover` call methods that no handler answers yet (exit 3).
- **Live preview (opt-in).** A Claude worker labelled `floor.chat.live=1` (`hc label <t> floor.chat.live=1`) shows its
  answer on `/chat/<worker>` while it streams, read from the terminal screen once a second. Unlabelled workers are never
  read. The preview is masked by a filter that catches **known secret shapes only** (`sk-ant-`, `ghp_`/`github_pat_`,
  AWS key ids, Slack `xox?-`, bearer values, `…key=`/`…token=`/`…password=` values, PEM private keys, long generated-
  looking runs) and capped at 2,000 characters. Any other secret passes, and the landed turn is shown unmasked.
- **Live floor.** The scheduled and intent Sources are off in the live profile. The unit is linked but not enabled.
- **dsh.** A dsh worker on Gufo completes its Ticket on a private core (`tests/e2e/dsh-worker.sh`). On the live floor it
  cannot report: dsh-bwrap hides `/run/user`, where the control socket is, until dotfiles DRAFT #811 lands.
- **opencode.** An `opencode run` worker on Gufo completes its Ticket on a private core
  (`tests/e2e/opencode-worker.sh`). It and dsh run one task and exit, so the page cannot send to them. The live config
  has no recipe for either.
- **Readers.** Claude's, dsh's and opencode's readers have run against a real harness under hc. Codex's, pi's, grok's
  and agy's have not.
- **Report grace.** A worker that reported is stopped when its turn ends, but at most `stopGraceSeconds` (5 s) after
  the report. A longer closing turn is cut.
- **Recipe reload.** `agency recipe reload` swaps only the recipes and `defaultRecipe`. Standing workers, executor
  tunables and the other blocks need a restart, and running workers keep the argv they started with.
- **Chat page.** Its buttons are clicked in headless Chromium against a real haiku worker (`tests/e2e/chat-browser.sh`),
  except Deny and an interrupt during a tool call. A streamed answer shows only when its text ends or the turn stops.
- **Workflow budget.** `agency workflow start --budget <tokens>` charges each node its Claude workers' transcript
  tokens, and a call made once the budget is spent is refused. It is checked between calls only: a node in flight, a
  worker that never reports, a `parallel()` fan-out admitted before the first charge, Task subagents and every harness
  but Claude are not bounded or not counted (`docs/concepts.md` §7 item 6).
- **Typed into a dialog.** A send or steer typed in the instant Claude draws a permission dialog can still land in the
  dialog, and its Enter answers the default (Yes), so a typed message can approve a command (waves/S6.md, defect B).
  hc checks `blocked` against the OSC 7501 word, which lags the drawing. The chat's send queue now waits 700 ms after
  `working` begins, reads the screen once and refuses `blocked` while it shows a dialog (FXB). That narrows the race;
  it does not close it. A dialog drawn between that read and hc's typing is still answered, a dialog wording the
  detector does not know is not seen, a failed read lets the send go, and only a Bash permission dialog was checked
  against a real Claude screen (receipts/FXB/real-dialog-053758.txt). Only hc reading the screen at typing time would close it.
- **Status model.** chat-status's `StatusModel` and hc-client's `coreModel` still each model a core's terminals. The
  dedupe is on branch `wp/K2`, not landed.

## Lineage and licence

MIT (`LICENSE`). The floor lifts its domain from `mecattaf/dsh-superagent-prototype` at `27e244b` (tag `floor-v2.7`)
and vendors Substrate's ultracode interpreter at `6e6a722`. Its hc client, status model, approval hub and chat
readers are ripped from Ovis at `741a7f1d`. Its launcher and webserver come from DeepSeek Harness at `4b399c3`. It
takes concepts only from OpenRig. `NOTICE` names each donor and its licence. `LINEAGE.md` has one row per lifted
file or concept, and every lifted file names its donor in its first lines. `scripts/lineage-check` enforces both.
