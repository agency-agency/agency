# Recipes

A **recipe** is one way to run a worker. It names the argv of an hc terminal, its environment and the harness it runs.
No number limits how many workers of a recipe run. Every Assignment runs under exactly one recipe. The floor reads its recipes from the
`recipes` block of the host config, `~/.config/agency/factory-floor/floor.jsonc`.
[`packages/service/examples/floor.jsonc`](../packages/service/examples/floor.jsonc) has every block, with the recipes
`fake`, `shell`, `chats-link-check` (a step) and `claude`, the default. A spec checks that the example parses and
launches as written.

Nothing in `floor.jsonc` may be a secret. hc records every environment value with the worker's terminal. A harness
that needs a credential reads it from its own config dir (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`), never from the floor.

## Fields

A recipe name is lowercase words joined by `-`. Unknown keys are refused.

| Field | Type | Meaning |
|---|---|---|
| `harness` | string, required | What the terminal runs (`claude`, `codex`, `dsh`, `shell`, `fake`, …). A model route may name it as `<harness>/<model>`, and the chat plugin picks its reader by it. |
| `argv` | string[] | The command, with placeholders (below). Give `argv` or `template`. |
| `template` | string | An hc template by name. hc types the template body and then the brief once the program is ready. `agency recipe check` asks hc whether the template exists. |
| `cwd` | absolute path | The worker's directory. A Trigger's own absolute `cwd` (`agency workflow start --cwd`) wins over it. Absent: the Ticket's execution directory (under settings `executor.directory`, else `<stateDir>/work`), else the top-level `cwd`. The directory must exist. |
| `env` | object | Added to the worker's environment, after the top-level `env` |
| `passEnv` | string[] | Names copied from the floor's own environment, added to the top-level `passEnv` |
| `model`, `effort` | string | Routing metadata: a workflow node's `agent(prompt, {model, effort})` picks a recipe by them. Recorded in the launch snapshot. An argv reads `model` as `{model}`, so the model is written once. |
| `keep` | boolean | Keep the terminal after its Ticket ended, whatever `executor.removeEnded` says |
| `reportsStatus` | boolean | Whether the harness reports its turn state over OSC 7501 (Claude does, as `app claude-code`). It is recorded, and the floor reads hc's status for every worker either way. |
| `step` | boolean | The program is a promoted protocol step, not a harness (see [Step recipes](#step-recipes)) |
| `tailLines` | 1-2000 | A step's report carries this many lines of its output (default 40). Only read when `step` is true. |
| `use_when`, `caveat` | string | One line each for the brain: when the recipe fits, and what to watch out for. `agency recipe ls` and `agency status --estate` show `use_when`. |

## Placeholders

| Placeholder | Filled with |
|---|---|
| `{brief}` | The brief text. A brief longer than `executor.briefArgvMaxChars` (64 000 bytes) goes to `<stateDir>/briefs/<assignment>.json`, and `{brief}` becomes `Read your brief at <file>`. |
| `{briefFile}` | The brief file's path. The brief is then always written to a file. |
| `{worker}` | The terminal name, such as `fl-readme-a1` |
| `{model}` | The recipe's own `model`. A recipe that reads `{model}` and names no model is refused when the file loads. |
| `{mcpConfig}` | A per-worker MCP config, `<stateDir>/mcp/<id>.json` (0600). Its one server, `orchestrator`, runs `agency mcp`, so the harness gets the worker's `orchestrator_*` tools. |
| `{sessionId}` | A harness session id that a `floor/worker-launch` listener sets. The chat plugin (`bundle-chat`) sets one for Claude. Without such a listener, every launch of a recipe that names it fails, which is why no example recipe uses it. |

An argv that names neither `{brief}` nor `{briefFile}` gets the brief as its last argument, unless it is a step. An
unknown placeholder is an error at launch and in `agency recipe check`.

## Environment

A worker's environment is built in this order:
1. The names in the top-level `passEnv` and the recipe's `passEnv`, copied from the floor's environment.
2. The top-level `env`.
3. The recipe's `env`.
4. The Ticket's execution environment, when a Source registered variables for it.
5. The floor's own names: `AGENCY_FLOOR_SOCKET`, `AGENCY_FLOOR_TOKEN_FILE`, `AGENCY_WORKER`, and for a Ticket's
   worker also `AGENCY_TICKET`, `AGENCY_ASSIGNMENT` and `AGENCY_RECIPE`. A Ticket's worker gets the worker-only socket
   (`<profile>.worker.sock`) as `AGENCY_FLOOR_SOCKET`: there it can only be itself, with its launch token.

Three rules hold for every recipe:
- **No credential names.** `passEnv` refuses any name that matches `/KEY|PASSWORD|SECRET|TOKEN/i`, at start and at
  launch. `agency recipe check` also flags an `env` key that looks like one.
- **No `/nix/store` on PATH.** The floor drops `PATH` entries under `/nix/store` from what it passes on, because a
  garbage collection may delete them while a worker runs. So `argv[0]` must be an absolute path. For a node script,
  name the node binary, and set `AGENCY_BIN` and `AGENCY_NODE` so the worker's `agency report` and `agency mcp` run
  without a nix shell.
- **Names only in the record.** The binding's launch snapshot records the argv and the names of the environment,
  never the values (`agency ticket show`).

## Which recipe runs

1. A person's accept names it: `agency eval decide <eval> --accept --recipe <name>`.
2. Otherwise the Trigger names it. A scheduled occurrence record names a `recipe`, and a workflow node calls
   `agent(prompt, {recipe})`. `pair` is accepted as an alias.
3. Otherwise `defaultRecipe`.

`model` and `effort` narrow the choice. A named recipe must agree with them. Without a name, exactly one recipe must
match, or the launch fails: an unknown or ambiguous route never falls back to another harness. `agency ticket retry
<id> --recipe <name>` and `agency ticket handoff <id> --to <name>` move an open Ticket to another recipe. The floor
remembers the move for that Ticket.

## Keeping and stopping

- **No cap.** No number limits how many workers of a recipe run, and `maxWorkers` is refused as an unknown key. A launch
  waits only while hc is unreachable (`agency status` says why). See
  [`docs/concepts.md`](concepts.md#3-admission-by-rule-and-no-count).
- **Keeping.** By default the floor removes a worker's terminal once its Ticket ended (`executor.removeEnded`). Set
  `keep: true` on a recipe to leave its terminals in hc, so a person can still `agency attach` to them, or read them.
- **Stopping.** A worker whose own report (`ready`, `dropped`) ended its Ticket keeps running until that turn ends
  (its 7501 status leaves `working`), so the harness can finish writing the turn. It waits at most
  `executor.stopGraceSeconds` (default 5), then the floor stops it. A program that never sends an OSC 7501 status
  (`dsh headless`, a script) has no turn to watch: the floor waits as long for it to exit, and one that exits in time is
  never killed. A person's closure, a retry, a cut and a superseded worker stop at once.

The `executor` block holds the rest of the tunables. Every key is optional:

| Key | Default | Meaning |
|---|---|---|
| `watchSeconds` | 30 | The poll between looks at a running worker (hc events make most looks sooner) |
| `briefArgvMaxChars` | 64000 | The longest brief passed in argv |
| `removeEnded` | true | Remove a worker's terminal once its Ticket ended |
| `resumeDelaySeconds` | 300 | The wait before relaunching after a cut or lost worker, or at a start |
| `resumeMaxAgeHours` | 24 | Work older than this at a start is recorded failed, not launched (0: no limit) |
| `uncertainWatchLimit` | 10 | Looks that may still find `spawn_pending` before an Assignment counts as never run |
| `idleNudgeSeconds` | 600 (min 10) | Idle time with no report before a reminder is typed |
| `idleNudgeMax` | 2 | Reminders before the worker is listed in needs-me |
| `infraAttempts` | 5 | Infrastructure failures in a row that are absorbed. The next one fails the Ticket. |
| `stopGraceSeconds` | 5 | After a worker's own ending report, the longest wait for its turn to end (0: stop at once) |

## Checking and reloading

```sh
agency recipe ls             # every recipe, its harness and model
agency recipe show claude    # one recipe as the floor read it
agency recipe check          # each recipe against hc (its template) and the host (its cwd; a step's program)
agency recipe reload         # read the recipes from floor.jsonc again
```

The floor reads `floor.jsonc` at start. A file that does not parse stops the start with exit 78, and
`factory-floor.service` does not restart it.

`agency recipe reload` reads the file again and swaps the recipes and `defaultRecipe` at once. It prints the
recipes added, removed and changed. It also names the blocks the file changed that only a restart reads
(`standing`, `executor`, …). A file that does not load exits 6 (invalid_params) with its problems, and the floor
keeps the recipes it had. A running worker keeps the argv it was launched with. One whose recipe was removed keeps
running, but a relaunch of it is refused, and the answer names it. A floor booted before this verb had
a handler answers not_found (exit 3): restart it instead (`systemctl --user restart factory-floor`).

## Step recipes

A recipe with `step: true` runs a promoted protocol step, `<protocol>/steps/<name>`, as the worker's program. It lets
a workflow node, or any Ticket, run a deterministic script with no model.

- The argv is the whole command. No brief is appended or typed, no Input is typed into it, and no nudge reaches it.
  `{briefFile}` and `{worker}` may be named. `{sessionId}` and `{mcpConfig}` may not.
- Its exit ends the Assignment. Exit 0 is a `ready` report whose summary is the last `tailLines` lines it printed (at
  most 8000 characters). For a workflow node, that is the call's answer, parsed as JSON when the call has a schema.
  Any other end it comes to by itself is a `failed` report with that tail.
- The launch refuses a step that is missing or not executable, and records its sha256 on the binding.
- A cut or lost terminal is the infrastructure's, as for every recipe. A relaunch runs the step again.

```jsonc
"chats-link-check": {
  "harness": "shell", "step": true,
  "argv": ["/home/tom/.agency/protocols/chats/steps/link", "--check"],
  "tailLines": 20,
  "use_when": "A workflow node that only checks the chats protocol's links."
}
```

## Standing workers and the brain

The `standing` block names workers the floor keeps with no Ticket, the brain first (at most one `role: "brain"`).
Each entry has a `name` (a valid hc terminal name), `role`, `recipe`, an optional `cwd` and an optional `resume`
argv. The `resume` argv must hold `{sessionId}`. `agency up` uses it to rebuild a lost worker in its recorded harness
thread.

```jsonc
"standing": [
  { "name": "brain", "role": "brain", "recipe": "claude-brain",
    "resume": ["/etc/profiles/per-user/tom/bin/claude", "--resume", "{sessionId}", "--mcp-config", "{mcpConfig}", "--strict-mcp-config"] }
]
```

A `claude-brain` recipe (no longer in the example) is a `claude` recipe whose `--allowedTools` lists the brain's `orchestrator_*` tools. The brain
reads each candidate card as one line of JSON typed into its terminal. `agency up --plan` shows what `up` would do,
and `agency adopt <terminal> --as brain` binds a brain a person started by hand. With no brain, a person decides each
candidate with `agency eval decide`.

## A real brain

The brain is the standing worker with role `brain`: the floor types each candidate card, worker report, follow-up and
notice into its terminal as one line of JSON, and it decides with its `orchestrator_*` MCP tools. Without one, a person
decides each candidate (`agency eval decide`). `tests/e2e/claude-brain.sh` runs a real Claude Code brain (haiku) end to
end on a private core; the measurements below come from its runs on 26 Nov 2026 (Claude Code 2.1.331, hc 0.1.22).

### Switching one on

The floor reads `standing` only at start (`agency recipe reload` names it among the blocks only a restart reads), so
this takes one restart.

1. Add a `claude-brain` recipe, as the one below, to `~/.config/agency/factory-floor/floor.jsonc`, with `cwd` set to a
   directory the account already trusts. (The example no longer ships it: the brain is not in the default composition.)
2. Add `"standing": [{ "name": "brain", "role": "brain", "recipe": "claude-brain" }]` to the same file.
3. `systemctl --user restart factory-floor`, then `agency up --fresh`. `agency status` shows the brain live.

`agency down --reason <why>` stops it; a person decides again. After a floor restart, `agency up` keeps a brain whose
terminal still runs (`resumed`); a lost one starts again only with `--fresh` (no launch listener records its Claude
session without bundle-chat, so there is nothing to resume).

### The recipe

```jsonc
"claude-brain": {
  "harness": "claude",
  "argv": ["/etc/profiles/per-user/tom/bin/claude", "{brief}", "--model", "haiku", "--permission-mode", "default",
           "--mcp-config", "{mcpConfig}", "--strict-mcp-config",
           "--allowedTools", "Read,mcp__orchestrator__orchestrator_read,mcp__orchestrator__orchestrator_route,…"],
  "env": { "CLAUDE_CONFIG_DIR": "/home/tom/.claude-work" },
  "cwd": "<a trusted directory>",
  "reportsStatus": true
}
```

- **`{brief}` first.** For a standing worker it is `Read your brief at <stateDir>/briefs/standing-brain.md`: the floor's
  note to its brain and the composed brain prompt (34 KB). `--allowedTools` and `--mcp-config` take several values, so
  a brief after them is read as one more (F21).
- **`--permission-mode default`.** The seat's own mode (`auto`) lets any worker run any tool. With `default`, a tool
  outside `--allowedTools` stops the brain on a dialog (`blocked:permission`, the brain's `status` in `agency status`),
  and nothing is decided until a person answers it.
- **`--allowedTools`** is `Read` (for the brief) and the 18 tools the bridge offers a brain: `brainTools` in
  `packages/floor/src/app/tools/main.ts` and the workflow Source's four. `packages/service/test/examples.spec.ts` keeps
  the example's list equal to those 18 names. `ToolSearch`, which loads the deferred MCP tools, asks for nothing.
- **A trusted `cwd`.** In a new directory Claude starts on its folder-trust dialog (cursor on "No, exit"), and the brain
  stays `blocked:permission` until a person presses down, then Enter.

### What a run looks like

One `agency say` from the owner, measured twice (runs 03:36 and 03:38):

| Brain turn | Typed into it | What it did | 7501 at the end |
|---|---|---|---|
| 1 | its brief line (argv) | `Read` the brief, then "standing by" | `done` |
| 2 | the candidate card (433 characters) | `ToolSearch`, then `orchestrator_route` `accept`: a Ticket 3-4 s after the say | `done` |
| 3 | the `worker_report` relay | `orchestrator_read` of the Ticket; sent nothing to the owner | `done` |
| 4 | the `notice` that the Ticket ended | nothing to route (03:38; at 03:36 `agency down` came mid-turn) | `done` |

- **Every turn ends on `done`.** Brain delivery types into a brain at `done` unguarded (hc's `if` cannot say `done`),
  and at `idle` with `if: idle`. These runs never showed `idle`: the argv prompt starts the first turn at once (F21
  and C12 saw `idle` only at startup).
- **The card arrives as one message.** The transcript holds it as one user record, and its text parses as one JSON
  object.
- **The bridge proves the brain.** Its link line reads
  `agency mcp: connected to <socket> as brain: 18 tools` (set `AGENCY_MCP_LOG` to a file to see it: Claude keeps a
  stdio server's stderr to itself).
- **Each line costs a turn.** A request costs the brain three turns after its first: the card, the report and the
  notice.
- **A result reaches the owner only with a deliverable.** Following its brief, the brain did not send a `ready` report
  that said only "fake worker finished" to the owner: a result goes out with a link to something reviewable.

### Traps that apply to any Claude recipe

- `--strict-mcp-config` does not stop Claude's built-in `claude-in-chrome` or plugin servers such as `easel`.
- Claude writes under `$HOME`: MCP logs in `~/.cache/claude-cli-nodejs`, browser native-messaging manifests and a URL
  handler. Under the live floor HOME is the person's own.
- The account (`CLAUDE_CONFIG_DIR`) is used in place and shared with every session on the seat: each run adds a
  transcript, a line of `history.jsonl` and counters in `.claude.json`.

### Proving it

```sh
tests/e2e/claude-brain.sh --cwd <a trusted directory> --transcript /tmp/claude-brain.txt
```

It runs inside `~/.local/bin/runtime-test` on a private core, spends one short haiku session (four turns), and ends
`CLAUDE BRAIN OK`. No spec runs it, so `./check-runtime` never spends the account.

## By harness

### fake (testkit)

`packages/testkit/src/fake-worker.mjs` does no work. It reports `working`, then `done` over OSC 7501, then runs
`agency report ready`. Markers in the brief steer it:

| Marker | Behaviour |
|---|---|
| `FAKE:fail` | Reports `failed` |
| `FAKE:silent` | Never reports. Each stdin line goes `working`, then `idle` (the nudge drill). |
| `FAKE:exit0` | Exits 0 without a report |
| `FAKE:blocked` | Asks a question (7501 blocked), waits for one stdin line, then reports `ready` |
| `FAKE:hold` | Stays `working` until one stdin line arrives, then reports `ready` |
| `FAKE:crash` | Writes to stderr and exits 1 |
| `FAKE:summary=<text>` | Uses `<text>` as the report summary |

The recipe's argv starts with an absolute node. Its `env` sets `AGENCY_BIN`, `AGENCY_NODE` and `FAKE_WORKER_STEP_MS`.

### shell

The worker opens an interactive bash that prints the brief, for work a person does by hand in a terminal the floor
tracks. The person attaches (`agency attach <worker>`) and ends the work with `agency report ready "<summary>"`.
Nothing happens until someone attaches. The idle nudge types into the shell, so keep `idleNudgeSeconds` high for
floors that use it.

### claude

The default recipe: Claude Code started in the Ticket's folder with every permission open, the model the recipe names
(Opus), and the floor's MCP bridge, so the worker ends its Ticket with the `orchestrator_report` tool.

```jsonc
"model": "opus",
"argv": ["/etc/profiles/per-user/tom/bin/claude", "{brief}", "--model", "{model}", "--dangerously-skip-permissions",
         "--mcp-config", "{mcpConfig}", "--strict-mcp-config"],
"env": { "CLAUDE_CONFIG_DIR": "/home/tom/.claude-work" }
```

To change the model, edit `model` and run `agency recipe reload`; the next launch uses it. A running worker keeps its own.

The worker's first message is its brief, built from the Ticket by `packages/floor/prompts/brief.md`: the goal in the
requester's words (who wrote it, when, and the Trigger id the worker's tools take), the directory the worker was started
in, what done means (the request's own "Done means" section, else the default), how to report (`ready` with a summary,
and the pull-request number as `pr_number` when the work is a code change) and what to do when blocked (report
`blocked`, with the question as `human_action`).

`agency recipe check claude` says plainly when the harness is missing (`the harness program <path> is not installed (no
such file); install it there, or point argv[0] at it`). A bare program name is looked up on the PATH the worker gets.

Measured on Claude Code 2.1.331 under hc 0.1.22 (`tests/e2e/claude-worker.sh`):
- **Put `{brief}` first.** `--mcp-config` takes several values, so a brief after it is read as one more value, and
  Claude starts with no task.
- **Every permission is open.** With `--dangerously-skip-permissions` the transcript records permission mode
  `bypassPermissions`, and the worker ran Bash without a prompt. Give it only work you would hand a person with your
  shell. The account's `skipDangerousModePermissionPrompt` setting spares the one-time bypass dialog.
- **Set `CLAUDE_CONFIG_DIR`.** It picks the account, and the floor never copies its credentials. The chat plugin also
  reads it to find the transcript.
- **A new cwd stops on the folder-trust dialog.** It shows as `blocked:permission` and lands in needs-me. Its cursor
  starts on "No, exit", so a person presses down, then Enter (`agency attach`). The permission flag does not skip this
  dialog.
- **A trusted folder above the cwd counts**, when the cwd is not in a git repository (in one, Claude looks up only to
  the repository's root). So trust the floor's work root once (`<stateDir>/work`, or settings `executor.directory`): run
  `claude` there and answer the dialog, and every Ticket's folder under it starts with no dialog. A fresh folder under a
  trusted one started without it (28 Nov). The trusted folder's project settings, hooks and MCP servers then apply to
  the sessions below it.
- **`--strict-mcp-config` drops the account's MCP servers**, but Claude's built-in claude-in-chrome and plugin servers
  still start.
- **The report tool** is `mcp__orchestrator__orchestrator_report`. Claude loads it through ToolSearch once the
  `orchestrator` server is up, and `HC_TERMINAL_ID` reaches the bridge because Claude passes its environment to stdio
  servers.
- **Claude writes under `$HOME`:** native-messaging manifests, a URL handler, MCP logs.

With `bundle-chat` in the profile, the chat plugin adds `--session-id` and a private `--settings` approval hook to
every Claude launch, so the worker shows at `/chat/<worker>` with its permission dialogs as cards.
`tests/e2e/claude-worker.sh` runs one worker of this recipe, read from the example, through the floor on a private
core (without `bundle-chat`), admitted by rule from one `agency say`; `--cwd` runs it in a folder the account trusts.

### Other harnesses

The example ships no recipe for Codex, dsh or opencode. Codex has no way to read the floor's MCP config
(`{mcpConfig}` is Claude's JSON form; Codex reads TOML), so a Codex recipe would report only if its brief told it to run
`agency report`; it has never run as a floor worker. A recipe for another harness is the same shape as `claude`: an
absolute program, `{brief}`, and an `env` that picks its account.

## Profiles

Recipes live in the host config. The profile (`$AGENCY_FLOOR_HOME/profiles/<name>/`) decides which parts run.
[`packages/service/examples/profile/`](../packages/service/examples/profile/) is a commented layer over
`bundle-core`, `bundle-base` and `bundle-web`: it turns the scheduled Source on and moves the panel to 3182. `bin/agency serve
--profile packages/service/examples/profile --dump-config` shows what it composes. A row's `config` in
`cordis.patch.yml` replaces the bundle's whole config for that row, so restate every key it needs. An unknown key in a
Source's config fails the start.
