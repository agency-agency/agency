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
  role: a worker on its Ticket. Anywhere else the CLI is the floor's person (the socket is 0600 in a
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
| `hello` | person, worker | Say who this connection is: a terminal and its launch token, or nothing for the person. |
| `whoami` | person, worker | What hello answered on this connection. |
| `status` | person, worker | Pause state, health, the Sources, counts, workers running and launches held with why, hc, what needs a person and the web port. |
| `estate` | person | The work in process per recipe beside the open Intents no live Ticket works on; a read. |
| `pause` | person | Pause processing: Sources still record Triggers; evaluation, launches and replies wait. |
| `resume` | person | Resume processing. |
| `ps` | person | The floor's workers: each binding joined with its hc terminal. |
| `say` | person | Tell the floor something as its owner, or a Ticket with `to`. |
| `ticket.ls` | person | Tickets, open ones only with `open`. |
| `ticket.show` | person | One Ticket with its hc binding and its events. |
| `ticket.note` | person | Give an open Ticket's worker a fact, as context. |
| `ticket.retry` | person | Retry a Ticket whose worker reported failed or blocked, under another recipe with `recipe`. |
| `ticket.close` | person | End a Ticket with a closure reason (and a target where the reason needs one). |
| `ticket.handoff` | person | End the current Assignment and run the Ticket under another recipe. |
| `ticket.block` | person | Mark a Ticket blocked on something, for a person; its worker is told. |
| `ticket.resolve` | person | Clear a Ticket's open question, with an answer its worker is told. |
| `inbox.leave` | person | Leave a message in an open Ticket's inbox: its running worker is typed one doorbell line and reads the message through its tool. |
| `inbox.ls` | person | The messages left for one Ticket's worker, or for every open Ticket, each with where it stands: queued, rung, read, delivered or superseded. |
| `inbox.read` | worker | A worker reads the messages left for it (the orchestrator_inbox_read tool). |
| `inbox.ack` | worker | A worker acknowledges the messages it read (the orchestrator_inbox_ack tool). |
| `report` | worker | A worker reports on its own Ticket (the orchestrator_report tool). |
| `workflow.start` | person | Start a workflow run of a script. |
| `workflow.status` | person | One run's state, or the newest runs. |
| `workflow.ls` | person | The newest runs. |
| `workflow.trace` | person | One run's journal. |
| `workflow.abort` | person | End a run: its open node Tickets stop. |
| `workflow.hold` | person | Hold a run between nodes: running nodes finish, none starts, until it is resumed. |
| `workflow.resume` | person | Resume a held run from its journal. |
| `scheduled.outcomes` | person | The recent occurrences of scheduled items, each with the Ticket or workflow run it became and how that ended; a read. |
| `view` | person | A named view (needs-me, running, parked, held, recent) as columns and rows, with its SQL. |
| `recipe.ls` | person | The recipes workers run under. |
| `recipe.show` | person | One recipe. |
| `recipe.check` | person | Check each recipe against hc (its template) and the host (its directory). |
| `recipe.reload` | person | Read the recipes from floor.jsonc again. |
| `worker.read` | person | The screen of one of the floor's workers. |
| `worker.send` | person | A guarded send to one of the floor's workers: a blocked program refuses it. |
| `approval.answer` | person | Answer the permission prompt a worker's terminal is blocked on, approve (once) or deny, with keys pressed through hc. |
| `worker.adopt` | person | Bind an existing hc terminal as a standing worker. |
| `worker.discover` | person | hc terminals the floor has not bound. |
| `worker.handover` | person | Hand a standing worker over to a successor. |
| `up` | person | Bring the standing workers up. |
| `down` | person | Take the standing workers down. |
| `tools.list` | worker | The MCP tools of the caller's role. |
| `tools.call` | worker | Call one of the caller's MCP tools. |
| `events.watch` (stream) | person | Stream event rows as `events.watch` notifications, from `since` (default: now); with `frames: 'relay'`, the workers as relay frames instead: a snapshot, then an upsert or a remove per change. |

## Floor

### `agency status`

```
agency status [--estate]
```

One screen: running or paused, hc, the Sources that are on with their health, Tickets and workers, launches held with why, what needs a person.

Control method: `status`.

`--estate` calls the method `estate`. Per recipe: its work in process; no number limits how many workers run. Beside it: each Intent file of each agency the intent Source reads (the master agency's `~/.agency/intent` alone while the Source is off) that no live Ticket works on, with its agency and where it stands. It writes nothing.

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

Bring the standing workers up.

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

Who the floor takes this connection to be: the person, or a worker on its Ticket.

Control method: `whoami`.

### `agency say`

```
agency say <text>... [--to <ticket>] [--recipe <name>]
```

Tell the floor something as its owner (a direct Trigger), or a Ticket with --to.

Control method: `say`.

`bin/floor-say` is the same verb: `floor-say <text>...`.

- `--to <ticket>`: Tell this Ticket's worker instead of the floor.
- `--recipe <name>`: Run the request under this recipe instead of the floor's default.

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

### `agency approve`

```
agency approve <worker>
```

Approve, this once, the permission prompt a worker is blocked on: hc presses the prompt's choice 1 (Yes). Only a person can.

Control method: `approval.answer`.

`agency status` and `agency view needs-me` show what each blocked worker asks; `agency read <worker>` shows its screen. A prompt whose screen numbers no choices, such as Claude's folder-trust dialog, is refused: answer it with `agency attach`.

### `agency deny`

```
agency deny <worker>
```

Deny the permission prompt a worker is blocked on: hc presses Escape. Only a person can.

Control method: `approval.answer`.

`agency status` and `agency view needs-me` show what each blocked worker asks; `agency read <worker>` shows its screen. Claude Code also ends its turn on Escape ("Interrupted · What should Claude do instead?"): the worker waits idle, so `agency send` it what to do next.

### `agency adopt`

```
agency adopt <terminal> --as <name> [--role worker] [--recipe <name>] [--force]
```

Bind an existing hc terminal as a standing worker.

Control method: `worker.adopt`.

- `--as <name>`: The standing worker it becomes (required).
- `--role worker`: Its role when no standing entry of that name sets one (only worker).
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

### `agency inbox leave`

```
agency inbox leave <id> <text>... [--message <id>]
```

Leave a message in an open Ticket's inbox; its running worker is typed one doorbell line and reads it through its tool.

Control method: `inbox.leave`.

- `--message <id>`: An id for the message; leaving it again with the same text answers the one kept.

### `agency inbox ls`

```
agency inbox ls [<id>]
```

The messages left for a Ticket's worker, or for every open Ticket, with where each stands: queued, rung, read, delivered or superseded.

Control method: `inbox.ls`.

### `agency inbox read`

```
agency inbox read
```

A worker reads the messages left for it; they stay until it acknowledges them.

Control method: `inbox.read`.

It says hello with `$HC_TERMINAL_ID` (else `$AGENCY_WORKER`) and the token in `$AGENCY_FLOOR_TOKEN_FILE` first. Outside a worker's terminal it exits 13 without connecting.

### `agency inbox ack`

```
agency inbox ack [<message-id>...]
```

A worker acknowledges the messages it read (all of them without ids); the person then sees them as delivered.

Control method: `inbox.ack`.

### `agency report`

```
agency report <state> <summary>... [--pr <number>] [--human-action <text>] [--question-for <trigger>] [--reply-to <trigger>]
```

A worker reports on its own Ticket: progress, ready, blocked, failed or dropped.

Control method: `report`.

It says hello with `$HC_TERMINAL_ID` (else `$AGENCY_WORKER`) and the token in `$AGENCY_FLOOR_TOKEN_FILE` first. Outside a worker's terminal it exits 13 without connecting.

- `--human-action <text>`: What a person must do (required with blocked).
- `--question-for <trigger>`: The Trigger whose asker the question is for.
- `--reply-to <trigger>`: The Trigger this report answers.
- `--pr <number>`: The pull request of this work: the Ticket follows it and ends when it merges.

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

### `agency workflow hold`

```
agency workflow hold <run> [--reason <text>]
```

Hold a run between nodes: running nodes finish, none starts, until it is resumed.

Control method: `workflow.hold`.

A held run stays held across a restart of the floor. `agency workflow status <run>` says who held it, when, and after which node.

- `--reason <text>`: Why.

### `agency workflow resume`

```
agency workflow resume <run>
```

Resume a held run from its journal; no finished node runs again.

Control method: `workflow.resume`.

## Scheduled work

### `agency scheduled outcomes`

```
agency scheduled outcomes [<item>] [--agency <id>] [--limit <n>]
```

What each scheduled occurrence became (a Ticket or a workflow run) and how that ended.

Control method: `scheduled.outcomes`.

A read of the floor's own records: it writes nothing. `scheduled ls`, `history` and `run` belong to the heartbeat's CLI; this is what the floor made of the records it dropped. An `open` occurrence became a Ticket or run that has not ended; `agency workflow status <run>` names the occurrence of a run it started.

- `--agency <id>`: Only the items of this agency.
- `--limit <n>`: At most this many (default 20).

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
