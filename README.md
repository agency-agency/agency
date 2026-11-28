# agency

agency is one [Cordis](https://github.com/cordiverse/cordis) program in which everything is a plugin. Its first
product is a **factory floor**: it runs coding harnesses (Claude Code first) as workers in
[herdr-core](https://github.com/herdrdev/herdr-core) terminals, and it tracks each unit of work from the request to the
worker's own report. agency is never an agent runtime. It runs no model loop, no tool loop and no scheduler of its own.
Terminals come only from herdr-core, and a request is admitted to the floor by rule, not by an agent.

The repository is early. Read [What is not there yet](#what-is-not-there-yet) before you build on it.

## What is in it

One binary, `bin/agency`, one command table and one socket. Plugins register commands in the table while they are
loaded. The floor's own verbs are written out in `packages/cli`, so they print as text; any other word is looked up in
the running table, so a plugin's command is there as soon as the plugin loads, with no verb written for it.

| Family | What it holds | Today |
|---|---|---|
| core | The command table and its socket, agencies, storage, the plugin tree, the plugin generator (`packages/agency/*`) | all in place |
| herdr-core | The wire client and the `hc` service: every terminal a worker uses (`packages/hc-client`, `packages/hc`) | in place |
| factory floor | The store, the `orchestrator` service, the Sources, the control methods, recipes (`packages/store`, `floor`, `control`, `core`) | in place |
| workflows | The workflow interpreter and the engine service: each `agent()` call becomes a Ticket (`packages/workflow`, `workflow-engine`) | in place |
| mechanics | The scheduled and intent Sources that read an agency's `.agency/` folders | the two Sources; no `protocols` plugin yet |
| extension system | `agency plugin ls\|add\|remove` over a profile, and `agency plugin new` | in place; no plugin index or plugin check yet |
| panel and chat page | A read-only web panel and a chat page for workers (`packages/web`, `packages/chat/*`) | in place and opt-in; no UI work is planned now |

How the core and the floor meet is on [one page](docs/seam.md). The vocabulary (Source, Trigger, Ticket, Assignment,
worker, recipe) is in [`docs/concepts.md`](docs/concepts.md).

## Build and check

Node 24 and pnpm 11 are needed. Where they are not on `PATH`, `scripts/with-node` runs any command with them through
`nix shell`. There is no build step: the program runs TypeScript straight from source.

```sh
scripts/with-node pnpm install --frozen-lockfile
./check            # the lineage check, one typecheck over the workspace, every unit spec
./check --quick    # the same, with the specs of the packages you changed
```

`./check-runtime` runs the specs that start a herdr-core and a floor. It needs a wrapper named `runtime-test` that gives
a command a private `/run/user` and its own PID and IPC namespaces (bubblewrap does it), so that no test touches a
running floor. The wrapper is not in this repository: `./check-runtime` looks for it at `~/.local/bin/runtime-test` and
refuses to run without it.

## Start it, and the first commands

A floor needs a herdr-core to follow (hc 0.1.22), and a host file that names its recipes. The floor never starts a
core itself. Copy the example host file, and before you start the floor edit the copy: give the `fake` recipe the
absolute paths it marks HOST (a node binary and this checkout). The example's own default recipe, `claude`, runs Claude
Code with every permission open (its HOST path and account are in [`docs/recipes.md`](docs/recipes.md)); the first try
below names `fake` instead, which does no work.

```sh
herdr-core server start
mkdir -p ~/.config/agency/factory-floor
cp -n packages/service/examples/floor.jsonc ~/.config/agency/factory-floor/floor.jsonc   # then edit it, as above
bin/agency-service &
```

`cp -n` never overwrites a `floor.jsonc` you already have; to start again from the example, move the old file away first.

`bin/agency-service` is `bin/agency serve --profile floor` with its settings read from `FACTORY_FLOOR_*` variables (see
its header). `scripts/demo --private` does all of this inside `runtime-test`, in a private core and floor, and runs the
steps of [`docs/getting-started.md`](docs/getting-started.md). Then:

```sh
alias agency=$PWD/bin/agency
agency status                          # running or paused, hc, the Sources, Tickets, workers, what needs you
agency say "write PONG into pong.txt" --recipe fake   # a request from the owner: the rule admits it as a Ticket
agency ticket ls                       # the Ticket it made
agency ps                              # its worker, while it runs
agency commands ls                     # every command, the core's and the floor's, from one table
```

The `fake` worker does no work: it reports `ready` within seconds, and `agency ticket ls` then shows the Ticket `ended`
with report `ready`. Also try `agency tree` (the running plugin tree), `agency recipe check` (each recipe against hc and
this machine: a missing folder, harness program or step program is a problem) and `agency agencies ls`. The Claude
recipe and how to write one for another harness are in [`docs/recipes.md`](docs/recipes.md).

To try the floor by hand without starting a core or a floor of your own, run the walk-through:

```sh
scripts/demo --walk
```

Like `--private`, it runs inside `runtime-test` and starts a private herdr-core and a private floor. It prints six short
steps with their exact commands, then opens a shell in the same sandbox, where `agency` reaches that floor and no other.
The steps cover one program on one socket, a typed request and an Intent file admitted as Tickets by rule, a Ticket that
follows its pull request (a stub `gh` stands in for GitHub), a workflow, a scheduled record, and a restart that adopts a
running worker. Leave the shell, and the floor and the core stop. See
[`docs/getting-started.md`](docs/getting-started.md#walk-through-it-by-hand).

## Where the docs are

| Page | What it covers |
|---|---|
| [`docs/getting-started.md`](docs/getting-started.md) | Ten steps you can paste, each with its expected output |
| [`docs/concepts.md`](docs/concepts.md) | The floor's domain in nine short sections |
| [`docs/seam.md`](docs/seam.md) | Where the core ends and the floor begins: the command table, a plugin row, a Source |
| [`docs/cli.md`](docs/cli.md) | Every verb, generated from `packages/cli/src/verbs.ts` |
| [`docs/recipes.md`](docs/recipes.md) | How to write a recipe, one section per harness |
| [`docs/conventions.md`](docs/conventions.md) | Run mode, pins, code rules, names, lineage, test safety, landing |
| [`docs/cordis.md`](docs/cordis.md) | How the repository keeps up with Cordis |
| [`docs/chat/`](docs/chat/) | The chat page, the harness contract, adding a reader |
| [`docs/upstream/`](docs/upstream/) | The superagent's own docs, kept for reference |

Several packages have a README of their own, and `packages/agency/README.md` covers the core's packages.

## What is not there yet

- **A release.** Nothing is versioned or published. You run it from a checkout.
- **Linux only.** The flake lists Linux systems, and the runtime checks use bubblewrap. There is no macOS or Windows
  path yet.
- **herdr-core 0.1.22 is the one core it has been checked against.** The floor connects to it and never starts it.
- **The `protocols` plugin.** The scheduled and intent Sources exist. The commands that list, show and run a protocol
  do not.
- **A plugin index and a plugin check.** `agency plugin` edits a profile. Nothing yet checks that a plugin's manifest and
  wiring are sound.
- **A finished UI.** The panel and the chat page exist, are mostly read-only, and are off in the default profile.
- **Accounts and sign-in.** The floor has one owner, named in the host file, and trusts its local socket.
- **Harnesses.** Claude Code is the one harness with a shipped recipe. The chat page reads other harnesses' transcripts
  only partly (`packages/chat/README.md` says which).
- **What a worker is allowed to do.** A worker runs with the permissions its recipe gives it, and the shipped Claude
  recipe opens every one. The floor does not sandbox it.

## Lineage and licence

MIT (`LICENSE`). The repository lifts code from other projects, and says where from: every lifted file names its donor
in its first lines, `LINEAGE.md` has one row per lifted file or concept, and `NOTICE` names each donor and its licence.
`scripts/lineage-check` enforces both. agency runs on `@deepseek-ai/cordis`, the Cordis build that DeepSeek Harness
publishes, at its latest stable release; how the repository follows it is in [`docs/cordis.md`](docs/cordis.md).
