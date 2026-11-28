# agency CLI

<!-- Generated from the verb table (packages/cli/src/verbs.ts) by packages/cli/scripts/docs.ts; edit the table, not this file. -->

Every verb is one call on the floor's control socket (line-delimited JSON-RPC, plan P2 §2.7). The CLI never changes
hc itself: only `attach` runs hc, and only to attach.

- **Socket.** `--socket <path>`, else `$AGENCY_FLOOR_SOCKET`, else `$XDG_RUNTIME_DIR/agency-floor/<profile>.sock`
  (`--profile`, default `floor`).
- **Output.** Plain aligned text; `--json` prints the floor's answer as it came. An error is one line on stderr
  (a JSON object with `--json`).
- **Identity.** Inside a terminal the floor launched (`$AGENCY_FLOOR_TOKEN_FILE` set, with `$HC_TERMINAL_ID` or
  `$AGENCY_WORKER`), every verb first says `hello` with that terminal and its launch token, and the floor decides the
  role: a worker on its Ticket, or the brain. Anywhere else the CLI is the floor's person (the socket is 0600 in a
  0700 directory, the same trust as hc's own socket).
- **Exit codes** (as hc): usage 2, not_found 3, unavailable 5, invalid_params 6, blocked 9, conflict 10, forbidden 13, anything else 1.
  A call that got no answer may have been carried out; the CLI says so and never repeats it.
- **Not built yet.** `discover` and `handover` call methods that no handler answers yet (not_found, exit 3).
- **One program, one socket.** The verbs below are rows of the same command table the core serves (`agency commands ls`
  lists it for the role of the caller). A command that is not a verb here (`tree`, `agencies ls`, a plugin's own) runs
  as `agency <name> [args]`: the client reads its parameters from `commands.schema` and prints a table or, with
  `--json`, the answer. A streaming command (`events.watch`) prints its answer, then each notification as a JSON line,
  until the program closes it (exit 5) or its reader goes away: stdin closed or stdout broken (exit 0).

## Process verbs

- `agency serve --profile <name|dir> [--patch <file>]... [--require <id>]... [--no-watch] [--dump-config]`: Run the floor: the Cordis service with its profile's bundles.
- `agency --dump-config --profile <name|dir> [--patch <file>]...`: Print the composed entry rows as JSON, without starting.
- `agency plugin --profile <name|dir> [ls | add <spec>... | remove <spec>...]`: List or edit the profile's bundles; a serving floor recomposes on its own.
- `agency mcp [--profile <name>] [--socket <path>]`: The stdio MCP bridge a harness in a worker's terminal starts.
- `agency --version`: Print the version.

## The command table

The floor's rows on the core's table, with the roles that may call each (a worker reaches the floor on its own socket,
`<profile>.worker.sock`, and only as a worker of one Ticket; `view`, `ps` and `events.watch` are not its to call).

| Command | Roles | Summary |
| --- | --- | --- |
| `hello` | person, worker, brain | Say who this connection is: a terminal and its launch token, or nothing for the person. |
| `whoami` | person, worker, brain | What hello answered on this connection. |
| `status` | person, worker, brain | Pause state, health, counts, workers running and launches held, hc, the brain and the web port. |
| `estate` | person, brain | The work in process per recipe beside the open Intents no live Ticket works on; a read. |
| `pause` | person, brain | Pause processing: Sources still record Triggers; evaluation, launches and replies wait. |
| `resume` | person, brain | Resume processing. |
| `ps` | person, brain | The floor's workers: each binding joined with its hc terminal. |
| `say` | person, brain | Tell the floor something as its owner, or a Ticket with `to`. |
| `eval.ls` | person, brain | The candidates waiting for a decision. |
| `eval.read` | person, brain | One candidate, by its Eval id. |
| `eval.decide` | person, brain | Decide a candidate: accept, ignore, unavailable or stop. |
| `ticket.ls` | person, brain | Tickets, open ones only with `open`. |
| `ticket.show` | person, brain | One Ticket with its hc binding and its events. |
| `ticket.note` | person, brain | Give an open Ticket's worker a fact, as context. |
| `ticket.retry` | person, brain | Retry a Ticket whose worker reported failed or blocked, under another recipe with `recipe`. |
| `ticket.close` | person, brain | End a Ticket with a closure reason (and a target where the reason needs one). |
| `ticket.handoff` | person, brain | End the current Assignment and run the Ticket under another recipe. |
| `ticket.block` | person, brain | Mark a Ticket blocked on something, for a person; its worker is told. |
| `ticket.resolve` | person, brain | Clear a Ticket's open question, with an answer its worker is told. |
| `report` | worker | A worker reports on its own Ticket (the orchestrator_report tool). |
| `workflow.start` | person, brain | Start a workflow run of a script. |
| `workflow.status` | person, brain | One run's state, or the newest runs. |
| `workflow.ls` | person, brain | The newest runs. |
| `workflow.trace` | person, brain | One run's journal. |
| `workflow.abort` | person, brain | End a run: its open node Tickets stop. |
| `view` | person, brain | A named view (needs-me, running, parked, held, recent) as columns and rows, with its SQL. |
| `recipe.ls` | person, brain | The recipes workers run under. |
| `recipe.show` | person, brain | One recipe. |
| `recipe.check` | person, brain | Check each recipe against hc (its template) and the host (its directory). |
| `recipe.reload` | person, brain | Read the recipes from floor.jsonc again. |
| `worker.read` | person, brain | The screen of one of the floor's workers. |
| `worker.send` | person, brain | A guarded send to one of the floor's workers: a blocked program refuses it. |
| `worker.adopt` | person, brain | Bind an existing hc terminal as a standing worker. |
| `worker.discover` | person, brain | hc terminals the floor has not bound. |
| `worker.handover` | person, brain | Hand a standing worker over to a successor. |
| `up` | person | Bring the standing workers up. |
| `down` | person | Take the standing workers down. |
| `tools.list` | worker, brain | The MCP tools of the caller's role. |
| `tools.call` | worker, brain | Call one of the caller's MCP tools. |
| `events.watch` (stream) | person, brain | Stream event rows as `events.watch` notifications, from `since` (default: now); with `frames: 'relay'`, the workers as relay frames instead: a snapshot, then an upsert or a remove per change. |

## Floor

### `agency status`

```
agency status [--estate]
```

Pause state, hc, the brain, the web port, Ticket counts, workers running and launches held, health.

Control method: `status`.

`--estate` calls the method `estate` (person and brain). Per recipe: its work in process; no number limits how many workers run. Beside it: each Intent file of each agency the intent Source reads (the master agency's `~/.agency/intent` alone while the Source is off) that no live Ticket works on, with its agency and where it stands. It writes nothing.

- `--estate`: Show the estate instead: the work in process of each recipe beside the open Intents no live Ticket works on.

### `agency pause`

```
agency pause --reason <text>
```

Pause processing: Sources still record Triggers; evaluation, launches and replies wait.

Control method: `pause`.

- `--reason <text>`: Why (required).

### `agency resume`

```
agency resume [--reason <text>]
```

Resume processing.

Control method: `resume`.

- `--reason <text>`: Why.

### `agency up`

```
agency up [--existing|--plan|--fresh]
```

Bring the standing workers (the brain first) up.

Control method: `up`.

- `--existing`: Restore the standing workers that are there (the default).
- `--plan`: Only print what up would do.
- `--fresh`: Start a standing worker fresh where it cannot be restored.

### `agency down`

```
agency down --reason <text>
```

Take the standing workers down.

Control method: `down`.

- `--reason <text>`: Why (required).

### `agency whoami`

```
agency whoami
```

Who the floor takes this connection to be: the person, a worker on its Ticket, or the brain.

Control method: `whoami`.

### `agency say`

```
agency say <text>... [--to <ticket>]
```

Tell the floor something as its owner (a direct Trigger), or a Ticket with --to.

Control method: `say`.

`bin/floor-say` is the same verb: `floor-say <text>...`.

- `--to <ticket>`: Tell this Ticket's worker instead of the floor.

### `agency view`

```
agency view <name> [--sql] [--limit <n>]
```

A named view as a table: needs-me, running, parked, held, recent.

Control method: `view`.

- `--sql`: Print the view's SQL instead of running it.
- `--limit <n>`: At most this many rows.

## Workers

### `agency ps`

```
agency ps [--all] [--agency <id>]
```

The floor's workers, with their agency: each binding joined with its hc terminal.

Control method: `ps`.

- `--all`: Include the ended workers.
- `--agency <id>`: Only the workers of this agency.

### `agency relay`

```
agency relay [--watch]
```

The workers as NDJSON relay frames for a rail (the protocol Imagine's session catalogue reads): a snapshot, then with --watch every change.

Control method: `events.watch`.

Each line is one JSON frame of `events.watch {frames: 'relay'}`. First `{"version":1,"type":"snapshot","epoch":…,"seq":…,"sessions":{<sessionId>: <row>}}`; then, with `--watch`, `{"version":1,"type":"upsert","epoch":…,"seq":…,"session":<row>}` or `{…,"type":"remove","sessionId":…}`, each with the next `seq` of the same `epoch`. A new stream may start a new epoch: a reader takes its snapshot as the new baseline.

A row: `sessionId` (the worker name, each `.` as `_`), `title` (its Ticket's, else the worker name), `status` (`working`, `needs-approval`, `needs-answer`, `finished`, `failed` or `idle`), `revision` and `attentionRevision` (the `seq` of its last change, and of its last status or count change), `pendingApprovals`, `pendingQuestions`, `updatedAt` (ms); and the floor's own `worker`, `role`, `state`, `recipe`, `harness`, `ticket`, `assignment`, `report`, `word` (hc's OSC 7501 word), `why` (the codes behind the counts) and `question`.

The rows are the workers of `agency ps --all`, less the Assignment workers that ended longer ago than the control row's `relayKeepEndedMinutes` (default 60).

With `--watch` it runs until the floor closes the stream (exit 5; run it again for a fresh snapshot) or its reader goes away: stdin, when it is a pipe, reaches its end, or stdout breaks (exit 0). `--json` changes nothing: every line is JSON.

- `--watch`: Keep printing a frame per change until the floor or the reader goes away.

### `agency attach`

```
agency attach <worker> [--read-only]
```

Attach this terminal to a worker's hc terminal; Ctrl+\ detaches and leaves it running.

Control method: `ps`.

Finds the worker through `ps`, then runs `$HC_BIN attach <address>` (default `herdr-core`) with a cleaned environment, so a core it might start inherits no tokens. Exits with hc's code.

- `--read-only`: Watch without typing (hc attach --observe).

### `agency read`

```
agency read <worker> [--lines <n>]
```

The screen of one of the floor's workers.

Control method: `worker.read`.

- `--lines <n>`: The last this many lines.

### `agency send`

```
agency send <worker> <text>... [--wait] [--if idle|working] [--force] [--timeout <s>]
```

A guarded send to one of the floor's workers: a program blocked on a question refuses it (exit 9).

Control method: `worker.send`.

- `--wait`: Wait until the worker has taken the text.
- `--if idle|working`: Send only while the worker shows this status.
- `--force`: Send although the worker's program is blocked on a question.
- `--timeout <s>`: How long --wait waits, in seconds.

### `agency adopt`

```
agency adopt <terminal> --as <name> [--role brain|worker] [--recipe <name>] [--force]
```

Bind an existing hc terminal as a standing worker.

Control method: `worker.adopt`.

- `--as <name>`: The standing worker it becomes (required).
- `--role brain|worker`: Its role when no standing entry of that name sets one (default worker).
- `--recipe <name>`: The recipe it is recorded under when no standing entry of that name sets one.
- `--force`: Adopt a terminal labelled owner=… (a person's own terminal) anyway.

### `agency discover`

```
agency discover
```

hc terminals the floor has not bound.

Control method: `worker.discover`.

No handler answers this method yet, so the floor answers not_found (exit 3).

### `agency handover`

```
agency handover <worker> --to <name>
```

Hand a standing worker over to a successor.

Control method: `worker.handover`.

No handler answers this method yet, so the floor answers not_found (exit 3).

- `--to <name>`: The successor (required).

## Candidates

### `agency eval ls`

```
agency eval ls
```

The candidates waiting for a decision, oldest first.

Control method: `eval.ls`.

### `agency eval read`

```
agency eval read <eval>
```

One candidate in full, by its Eval id.

Control method: `eval.read`.

### `agency eval decide`

```
agency eval decide <eval> (--accept --title <t> --scope <s> [--recipe <r>] | --ignore | --unavailable | --stop <ticket>) --reason <text> | <eval> <outcome-json>
```

Decide a candidate: accept it as a Ticket, ignore it, record it unavailable, or stop a Ticket.

Control method: `eval.decide`.

The JSON form passes the outcome as it is (`{"kind":"accept","title":…,"scope":…,"reason":…}`); `decision` is read as `kind`, the testkit fake brain's spelling.

- `--accept`: Accept the candidate as a Ticket.
- `--ignore`: Ignore it.
- `--unavailable`: Record that it cannot be done now.
- `--stop <ticket>`: Stop the Ticket it names.
- `--reason <text>`: Why (required).
- `--title <text>`: The Ticket's title (with --accept).
- `--scope <text>`: What the work is and is not (with --accept).
- `--recipe <name>`: The recipe its worker runs under (with --accept).
- `--name <name>`: The worktree name (with --accept; default from the title).
- `--note <text>`: A note for the worker (with --accept).
- `--rule <rule>`: A Policy rule the accept rests on (with --accept; repeatable).

## Tickets

### `agency ticket ls`

```
agency ticket ls [--open] [--agency <id>] [--limit <n>]
```

Tickets with their agency, newest first.

Control method: `ticket.ls`.

- `--open`: Open Tickets only.
- `--agency <id>`: Only the Tickets of this agency.
- `--limit <n>`: At most this many (default 100).

### `agency ticket show`

```
agency ticket show <id>
```

One Ticket with its hc binding and its events.

Control method: `ticket.show`.

### `agency ticket note`

```
agency ticket note <id> <text>...
```

Give an open Ticket's worker a fact, as context.

Control method: `ticket.note`.

### `agency ticket retry`

```
agency ticket retry <id> [--recipe <name>]
```

Retry a Ticket whose worker reported failed or blocked.

Control method: `ticket.retry`.

- `--recipe <name>`: Run the retry under this recipe.

### `agency ticket close`

```
agency ticket close <id> --reason <reason> [--target <t>]
```

End a Ticket with a closure reason.

Control method: `ticket.close`.

A missing or unknown reason, or a missing target, is refused before the floor is asked: invalid_params, exit 6.

- `--reason <reason>`: Why it ends (required): no-follow-on, superseded, denied, canceled, escalation, handed_off_to.
- `--target <t>`: The successor, who it went up to, or the new owner (superseded, escalation, handed_off_to need one).

### `agency ticket handoff`

```
agency ticket handoff <id> --to <recipe>
```

End the current Assignment and run the Ticket under another recipe.

Control method: `ticket.handoff`.

- `--to <recipe>`: The recipe the Ticket runs under next (required).

### `agency ticket block`

```
agency ticket block <id> --on <what> --why <text>
```

Mark a Ticket blocked on something, for a person; its worker is told.

Control method: `ticket.block`.

- `--on <what>`: What it waits on (required).
- `--why <text>`: Why (required).

### `agency ticket resolve`

```
agency ticket resolve <id> [<answer>...]
```

Clear a Ticket's open question; an answer is told to its worker.

Control method: `ticket.resolve`.

### `agency report`

```
agency report <state> <summary>... [--human-action <text>] [--question-for <trigger>] [--reply-to <trigger>]
```

A worker reports on its own Ticket: progress, ready, blocked, failed or dropped.

Control method: `report`.

It says hello with `$HC_TERMINAL_ID` (else `$AGENCY_WORKER`) and the token in `$AGENCY_FLOOR_TOKEN_FILE` first. Outside a worker's terminal it exits 13 without connecting.

- `--human-action <text>`: What a person must do (required with blocked).
- `--question-for <trigger>`: The Trigger whose asker the question is for.
- `--reply-to <trigger>`: The Trigger this report answers.

## Workflow runs

### `agency workflow start`

```
agency workflow start <script> [--cwd <dir>] [--args <json>] [--recipe <name>] [--max-agents <n>] [--budget <tokens>]
```

Start a workflow run of a script: each agent() call becomes a node Ticket with no Eval.

Control method: `workflow.start`.

- `--cwd <dir>`: The directory every node works in (default: here).
- `--args <json>`: The value the script reads as args.
- `--recipe <name>`: The nodes' default recipe.
- `--max-agents <n>`: The run's lifetime cap on agent() calls (default 1000).
- `--budget <tokens>`: The run's token ceiling: output tokens its nodes reported (default none).

### `agency workflow status`

```
agency workflow status [<run>]
```

One run's state, or the newest runs.

Control method: `workflow.status`.

### `agency workflow ls`

```
agency workflow ls
```

The newest runs.

Control method: `workflow.ls`.

### `agency workflow trace`

```
agency workflow trace <run>
```

One run's journal.

Control method: `workflow.trace`.

### `agency workflow abort`

```
agency workflow abort <run> [--reason <text>]
```

End a run: its open node Tickets stop.

Control method: `workflow.abort`.

- `--reason <text>`: Why.

## Recipes

### `agency recipe ls`

```
agency recipe ls
```

The recipes workers run under.

Control method: `recipe.ls`.

### `agency recipe show`

```
agency recipe show <name>
```

One recipe.

Control method: `recipe.show`.

### `agency recipe check`

```
agency recipe check [<name>]
```

Check each recipe against hc (its template) and the host (its directory; for a step recipe, its promoted steps/<name>, which must be there and executable).

Control method: `recipe.check`.

Exits 1 when a recipe has a problem.

### `agency recipe reload`

```
agency recipe reload
```

Read the recipes from floor.jsonc again.

Control method: `recipe.reload`.

Swaps the recipes and defaultRecipe at once; running workers keep the argv they started with. standing, executor and every other block wait for a restart, and the answer names those the file changed.

A file that does not load exits 6 (invalid_params) with its problems, and the floor keeps the recipes it had.
