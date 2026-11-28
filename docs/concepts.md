# Concepts

This page is the floor's domain in nine short sections. The terms come from the superagent, the floor's
predecessor (`docs/upstream/001-domain.md`, kept verbatim). Where that page and this repository disagree, the code here
wins. Each section ends with the files that implement it.

Vocabulary: an agent terminal is a **worker**. **Station** means a fleet device, never a terminal. There is no brain: no
agent gates admission, rules do. The binary is `agency`.

1. [The floor](#1-the-floor)
2. [Work: from Trigger to report](#2-work-from-trigger-to-report)
3. [Admission by rule, and no count](#3-admission-by-rule-and-no-count)
4. [Workers and recipes](#4-workers-and-recipes)
5. [Attention](#5-attention)
6. [Evals and gates](#6-evals-and-gates)
7. [Workflows](#7-workflows)
8. [Chat](#8-chat)
9. [Commands](#9-commands)

## 1. The floor

The floor is one long-running process: a Cordis service that `agency serve` composes from a profile. It owns one
state directory and is its only writer. The store takes a directory lock at start, and a second floor on the same
directory is refused. A lock left by a killed floor goes stale after 30 s. Everything the floor decides goes into
`orchestrator.sqlite`: the domain rows, an append-only `event` log, and a queue of durable effects (`launch`,
`hc-watch`, `hc-nudge`, `hc-stop`, `assessment`, `relay`, `reply` and others). A restart picks each effect up where it stopped.

The floor does not own its workers. They are terminals of an hc core that runs beside it, so they keep running while
the floor restarts. At start, the executor's boot sweep looks at every terminal that carries its `floor.id` label. It
adopts the ones still running, cuts and relaunches the ones that were lost, and removes ended ones it never cleaned up.
The boot line counts each kind: `boot adopted=… relaunched=… cut=… swept=…`.

| Term | Meaning |
|---|---|
| profile | A directory with `package.json` (its bundle list) and `cordis.patch.yml`: what `agency serve` composes |
| bundle | A patch layer of rows: `bundle-core` (the core), `bundle-base` (store, hc, orchestrator, control, standing, Sources), `bundle-web`, `bundle-chat` |
| host config | `floor.jsonc`: owner, recipes, executor tunables, standing workers. Nothing in it is a secret. |
| pause | Sources still record Triggers, but evaluation, launches and replies wait (`agency pause --reason`, `agency resume`) |
| standing workers | Helpers kept with no Ticket, which decide nothing: `agency up`, `agency down` (section 4) |

The floor never starts an hc core, never touches a terminal without its own `floor.id` label, and never imports the
old superagent database.

Code: `packages/boot/src/serve.ts`, `packages/store/src/lock.ts`, `packages/store/src/effects.ts`,
`packages/floor/src/app/composition.ts`, `packages/floor/src/app/boot-summary.ts`.

## 2. Work: from Trigger to report

1. A **Source** records a **Trigger**, one immutable event with its sender. `direct` takes what the owner says
   (`agency say`). `intent` takes each version of an Intent file under `<root>/.agency/intent/` and only ever reads
   them. `workflow` takes the nodes of a workflow run. `scheduled` takes occurrence records from an inbox directory (the record shape: `docs/scheduled-records.md`).
   `github`, off by default, follows a pull request's lifecycle. Accepting the same Trigger twice yields one Ticket.
2. Each Trigger belongs to a **Thread**: `direct:<hash>` for one message, `intent:<slug>` for one Intent, and so on.
   Triggers that reach a Ticket subscribed to their Thread go to that Ticket as context. The others enter an **Eval**.
3. The Eval ends in a **Decision**: `accept` (a new Ticket, with a Mandate that records the scope and why), `ignore`,
   `unavailable`, or `stop` (an existing Ticket). A rule decides it (section 3), with no agent and no person in front.
4. A **Ticket** is one unit of authorized work. Each attempt at it is an **Assignment** (`pending`, then `running`,
   then `ended`), and each Assignment runs as one worker.
5. The worker sends **reports** on its own Ticket: `progress`, `waiting`, `ready`, `blocked`, `failed` or `dropped`.
   `ready` ends the Ticket `completed`, and `dropped` ends it too. A ready report that names the work's pull request
   (`agency report ready … --pr <n>`, with the GitHub Source on) makes the Ticket follow it instead: a person's merge
   ends it `merged`, a close without one `closed`. `blocked` and `failed` hold automatic input back until a person
   answers (section 5).
6. A person can end a Ticket at any time with a closure reason (section 5). A message to an open Ticket
   (`agency say --to <ticket>`, `agency ticket note`) is typed into its worker as an Input.

Worked example:

```sh
agency say "tidy the README"      # direct Trigger on a new Thread, explicit because the owner said it: admitted by rule
agency ticket ls                  # its Ticket, titled by the first line, under the default recipe
agency ticket show <ticket>       # the Assignment, its worker and the events
```

Code: `packages/core/src/engine.ts`, `packages/core/src/model.ts`, `packages/floor/src/sources/direct.ts`,
`packages/floor/src/sources/intent.ts`, `packages/floor/src/sources/scheduled.ts`.

## 3. Admission by rule, and no count

No agent and no person stands in front of a request, and no number limits how many workers run. A request becomes work
by rule (`packages/floor/src/sources/rule-admission.ts`): a typed request from the owner (`agency say`), a scoped
Intent the owner wrote (one with a "Done means" section) and a due scheduled occurrence are admitted; anything else is ignored, and its Decision says why. The recipe
is the Trigger's own (`meta.recipe`), else `defaultRecipe` of `floor.jsonc`. Order is first come, first served.

A launch waits only while herdr-core is unreachable. It is never failed and never expires, `agency status` lists it with
the reason, and it launches once hc answers. A paused floor and a relaunch after a restart (`resumeDelaySeconds`) wait
too, and say so. The counts that remain bound short calls in flight (the effect queue's limits in `hc-executor.ts`), not
workers.

1. Only Tickets are workers. A workflow run that waits on its nodes is none; each of its nodes is a Ticket, admitted
   by the run that started it.
2. No candidate waits, so there is no `agency eval` command: nothing is left to decide. The orchestrator row takes no
   `admission` key, and a profile that still names one is refused at start. To see why a request was not admitted, read
   what the rule recorded: `agency view held` lists the requests turned away in the last day with the rule's reason, and
   `agency view recent` is the event log.
3. A message said to a Ticket (`agency say --to`, the text of `agency ticket resolve`) is that Ticket's, never a new
   request. When the Ticket ends before its worker took the message up, the rule ignores it, and its Decision says to say
   it again without `--to` to start new work.

There are two retry budgets, and they never mix:
- The **agent budget** covers the task itself. A worker that exits (with any code) or is killed by someone else
  before it reports gets a `failed` report, such as "Worker … exited without a report". A person decides on a retry
  (`agency ticket retry [--recipe]`). A worker that exits after its ready report, while its Ticket follows the pull
  request, has handed off: the report stands until the pull request merges or closes.
- The **infrastructure budget** covers the host. A worker that is cut (core restart, holder lost), lost or never
  started is relaunched on its own after `resumeDelaySeconds`. Five such failures in a row are absorbed. The sixth
  (`infraAttempts` + 1) records a `failed` report.

`agency status --estate` shows, per recipe, the work in process, beside the open Intents no live Ticket works on. The
panel shows the same answer in its Estate section (JSON: `/api/floor/estate`).

Code: `packages/floor/src/sources/rule-admission.ts`, `packages/floor/src/executor/hc-executor.ts`,
`packages/floor/src/estate.ts`.

## 4. Workers and recipes

A **worker** is one hc terminal that runs a **recipe** in the Ticket's directory, with the brief as its first
message. A recipe is one way to run a worker: an argv, an environment, a harness name and, optionally, the model and
effort a route picks it by. No number limits how many workers of a recipe run.
[`docs/recipes.md`](recipes.md) covers how to write one.

| Term | Meaning |
|---|---|
| name | `fl-<execution name>-a<k>`, at most 32 characters (`fl-<head>-<ticket8>-a<k>` when longer) |
| labels | `floor.id`, `floor.ticket`, `floor.assignment`, `floor.recipe`, `floor.worker`, `floor.role`, and `floor.run` and `floor.node` for workflow nodes |
| launch token | A per-Assignment token file. With `HC_TERMINAL_ID`, it proves who is calling. |
| MCP config | `<stateDir>/mcp/<id>.json` with one server, `orchestrator`, that runs `agency mcp` |
| verdict | How the end of a terminal is read when no report came first: `completed`, `task-failed`, `cut`, `lost`, `never-ran`, `killed`, `stopped`, `superseded` |

How a launch goes:
1. A rule admits it (section 3).
2. The brief is composed and the recipe's argv filled.
3. The `floor/worker-launch` waterfall lets plugins decorate it (the chat plugin adds `--session-id` and a private
   `--settings`).
4. The floor calls hc `terminal.run` with the labels.
5. The executor follows hc's events and polls `terminal.get` as a fallback.

The normal end is the worker's own report. When it ends the Ticket, the terminal is stopped once that turn ends (at
most `stopGraceSeconds` later) and removed, unless the recipe sets `keep`. A ready report that claims a pull request
does not end the Ticket, so nothing stops its worker then: it stays at its prompt, still answering messages, until
the pull request merges or closes and the Ticket ends. Then it is stopped at once, with no grace, and removed unless
the recipe sets `keep`.

**Standing workers** are helpers that live with no Ticket and decide nothing. `agency up` restores them honestly:
- A bound terminal still running the same program is `resumed`.
- A lost one whose harness thread was recorded, and whose entry has a `resume` argv, is `rebuilt`.
- Only `up --fresh` starts the rest fresh.

`agency up --plan` says what each would be and changes nothing. `agency adopt <terminal> --as <name>` binds a terminal
the floor did not start. It refuses a person's terminal (an `owner` label) unless you add `--force`.

The floor never kills an idle worker. It types only into terminals that carry its own `floor.id` label or that a
person handed it. A send to a blocked program is refused unless forced.

Code: `packages/floor/src/executor/hc-executor.ts`, `packages/floor/src/executor/verdict.ts`,
`packages/floor/src/executor/names.ts`, `packages/hc/src/labels.ts`, `packages/floor/src/app/standing.ts`.

## 5. Attention

**needs-me** is the one list of what waits for the floor's person. One predicate decides it, and `agency view
needs-me`, `agency status` and the web panel all use it:

| Why | When |
|---|---|
| `waitsForPerson` | The latest Assignment reported `blocked` or `failed`, and no person wrote to the Ticket since |
| `attention` | The Ticket carries an open question (a report's `--human-action`, or `agency ticket block`) |
| `blocked` | hc shows the worker blocked on a permission, a question or a login (OSC 7501) |
| `nudgesExhausted` | The worker sat idle with no report through `idleNudgeMax` reminders (default 2) |
| `mailWaiting` | A message left for the Ticket's worker is not acknowledged yet (the steering inbox, below) |

A blocked worker lists what it asks (the `kind` and `msg` of its 7501 status) beside `blocked`, in `agency status` and
in the `ask` column of `agency view needs-me`. A person answers a **permission** prompt from the command line with
`agency approve <worker>` or `agency deny <worker>` (row `approval.answer`, person role only, so no worker answers one).
The floor refuses unless hc shows the terminal blocked on a permission now, then presses keys through hc's
`terminal.keys`: Claude Code's choice `1` ("Yes", this once) to approve, Escape to deny. The digit alone answers a
numbered dialog, so no Enter follows it into the next one. A prompt whose screen numbers no choices, such as Claude's
folder-trust dialog, is refused for approval; answer it in the terminal with `agency attach`, as for a `question` or
`auth` block. Only Claude Code's keys are known; another harness's prompt is answered in its terminal too.

The **nudge ladder**: a worker idle (`idle` or `done` on 7501) for `idleNudgeSeconds` with no report gets one
reminder typed into it to report. After `idleNudgeMax` reminders it is listed in needs-me. No more nudges come, and
its Ticket stays open.

The **steering inbox**: `agency inbox leave <ticket> <text>` (a person), or the floor itself, keeps a message for the
Ticket's running worker. The body is stored once, beside the Ticket, never typed into the terminal: the worker's terminal is
typed one constant doorbell line, after the same fresh ownership check that guards every typed input (a guarded send, never over
a dialog; a lost answer is never typed again). The worker reads with `orchestrator_inbox_read` (or `agency inbox read`) and
acknowledges with `orchestrator_inbox_ack` (or `agency inbox ack`). `agency inbox ls [ticket]` shows each message as `queued`,
`rung` (the doorbell was typed), `read`, `delivered` (acknowledged) or `superseded` (left for an Assignment a retry replaced:
it never enters its successor). A doorbell whose answer was lost shows as `rung (unconfirmed)`: it is never typed again, so
read the worker's screen. Until it is delivered, a message is a `mailWaiting` reason in needs-me. An Input
(`agency ticket note`, `agency say --to`) differs on two counts: its text is typed into the terminal, and a retry hands it to
the next worker; a message is for one Assignment's worker and is only ever read through its tool.

A **view** is one named SQL query over the store: `needs-me`, `running`, `parked` (reported `ready` or `waiting`,
waiting on a Thread or an answer), `held` (requests turned away in the last day, with the rule's reason) and `recent` (the event
log). `agency view <name> --sql` prints the query. needs-me has a TypeScript half, because SQL cannot tell whether a
person wrote after a report.

To answer: `agency ticket resolve <id> [answer]` clears an open question and tells the worker the answer.
`agency ticket retry <id>` starts a new Assignment. `agency send <worker> <text> --force` types into a blocked worker.

To **close** a Ticket, a person names a reason (`agency ticket close <id> --reason <r>`): `no-follow-on`,
`superseded`, `denied`, `canceled`, `escalation` or `handed_off_to`. The reasons `superseded`, `escalation` and
`handed_off_to` need `--target` (at most 200 characters). The end is stored as `<reason>:<target>`. A missing or
unknown reason exits 6 and changes nothing.

Code: `packages/floor/src/app/needs-me.ts`, `packages/floor/src/mailbox.ts`, `packages/floor/src/views-sql.ts`, `packages/floor/src/executor/nudge.ts`,
`packages/floor/src/closure.ts`, `packages/core/src/model.ts` (`waitsForPerson`).

## 6. Evals and gates

An **Eval** judges one batch of Triggers on a Thread, in two layers. At most one Eval runs on a Thread at a time.

1. The **gate** is deterministic. It reads the Policy: each Source's allowed senders, its admission table (for
   messages from listed and unlisted senders, addressed to the floor or not) and its bots. It gives each candidate a
   strength, `explicit` or `inferred`, or drops it. The owner's own words (`direct` and `intent`) are always explicit,
   with no rule needed.
2. The **assessment** is the rule of section 3: an explicit request the owner typed, a scoped Intent or a due scheduled
   occurrence is accepted, and anything else is ignored with the reason. No agent and no person assesses a candidate.

| `eval.mode` | Effect |
|---|---|
| `off` | Only explicit requests pass the gate. Inferred candidates are dropped. |
| `observe` (default) | Explicit candidates can be accepted. An inferred one reaches the rule, which ignores it with its reason (`agency view held`). |
| `auto` | The same as `observe`: the rule of section 3 accepts no inferred candidate, in any mode. |

Workflow nodes skip the Eval (section 7). An Eval holds no state. A Policy change is delivered to the Tickets it
concerns as a notice, and it never cancels them.

Code: `packages/floor/src/policy.ts`, `packages/floor/src/admission.ts`, `packages/floor/src/sources/rule-admission.ts`.

## 7. Workflows

A **workflow** is a Claude Code workflow script: `export const meta = …` and a body that calls `agent()`. It runs on
Substrate's ultracode interpreter, vendored with a small delta (recipe routing, a `resumed` journal line;
`packages/workflow/VENDORED.md` lists each change). The run is accepted once, when
a person (`agency workflow start`) or a Ticket starts it.

1. Each `agent()` call becomes a node Trigger of the run. The run admits it without an Eval. The node is still a real
   Ticket, with a Mandate, an Assignment, a report and events, labelled `floor.run` and `floor.node`.
2. `agent(prompt, {recipe})` picks the node's recipe by name, or by `model` and `effort`. A route that is unknown or
   ambiguous fails and never falls back to another harness.
3. The node's report is the call's answer. A schema-checked JSON answer is parsed for the script.
4. Every call is journaled. A run interrupted by a restart, a remount or a floor stop is parked. It resumes from its
   journal at the next start, and cached calls are not run again (the journal adds a `resumed` line).
5. `agency workflow abort <run>` disposes the run's Cordis fiber, which cancels the run and stops its open node
   Tickets.
6. `agency workflow hold <run> [--reason <text>]` holds a run between nodes: nodes already running finish, and none
   starts, not even one whose Trigger was raised just before the hold. The hold is on the run's record, so it lasts
   across a restart of the floor; the run's state stays `running`, and `agency workflow status <run>` says who held it,
   when and after which node. `agency workflow resume <run>` lets it go on from its journal, and no finished node runs
   again. A run that completes or is aborted drops its hold. `tests/e2e/drills/workflow-hold.sh` proves it on a
   private floor.
7. `--max-agents <n>` caps a run's `agent()` calls (default 1000). `--budget <tokens>` is the interpreter's token ceiling
   (`budgetTotal`, read by the script as `budget`; none by default). It counts the output tokens nodes report. Once a
   node's Ticket ends, the workflow Source waits for its workers to end (at most the Source's `usageWaitSeconds`, 30 s),
   asks the `floor/worker-usage` listeners for each worker's tokens, and puts the sum on the node's answer. The chat
   plugin answers from the worker's transcript, so a node is charged only when bundle-chat runs and its reader reads the
   harness (Claude today). A call made once the budget is spent throws in the script, which catches it or fails. The
   ended worker's tokens also stay on its hc binding, so `agency workflow status` counts the node as measured.
   `tests/e2e/workflow-budget.sh` proves it on a private floor (`--haiku` with one real haiku worker).
   The budget is checked between calls, not during one. The interpreter refuses a call at admission once the spent
   tokens reach the budget, but a node is charged only after it settles. So it does not bound:
   - a node in flight: its worker spends without limit until it reports (a loop or a hang is never charged);
   - a worker that never reports: nothing is read, and the run never stops on the budget;
   - a `parallel()` fan-out: every call admitted before the first is charged runs, so the overspend is that many
     whole nodes;
   - Task subagents (their own `subagents/` transcripts) and every harness but Claude: their tokens are not counted;
   - a failed or blocked node's worker after its report: the transcript is read at the report.
   A ceiling, not a guard: set it with these in mind.

```sh
agency workflow start tests/e2e/fixture-3.workflow.js --recipe fake --args '{"tag":"demo"}'
agency workflow status
agency workflow trace <run>
```

Runs go through the `workflowEngine` service. Listeners such as the panel and `events.watch` follow its six
`workflow/*` events and never touch a run. A Cordis-native workflow format is an experiment only
(`docs/experimental/workflow-cordis.md`).

Code: `packages/workflow/VENDORED.md`, `packages/floor/src/sources/workflow-runs.ts`,
`packages/floor/src/sources/workflow-admission.ts`, `packages/workflow-engine/src/index.ts`,
`tests/e2e/fixture-3.workflow.js`.

## 8. Chat

The `chat` plugin in `@factory-floor/bundle-chat` reads each worker's own transcript and is in the default profile,
with no page and no web server. `agency chat ls` lists the workers hc holds and `agency chat read <worker>` answers the
last prompts and replies of one (`--prompts <n>`, `--before <cursor>`); both are for a person, not a worker. The chat page,
`/chat/<worker>`, shows the same conversation, follows it live, sends to it, and answers its permission dialogs. It is the
separate row `chat-web` of that bundle, off by default: a profile that wants it lists `bundle-web` and turns the row on
(`- id: chat-web` / `disabled: false`), and sets `approvals: true` on the `chat` row if cards should answer permission dialogs.

| Part | What it does |
|---|---|
| reader | One per harness. The service loads Claude Code and Codex; the dsh, opencode, pi, grok and agy readers are packages it does not load. It finds the worker's transcript and decodes it into one journal of turns. It never writes a transcript. |
| status | Comes only from OSC 7501 through hc events. A program that never reported is `unknown`. |
| turn and seen | hc counts each finished turn. A card shows `done` while its turn is newer than the shared `herdr.seen` label. Marking it seen turns it `idle`. |
| send queue | One `terminal.send` per press. A send that may have arrived is `uncertain` and is never retried. After a block, a disconnect or an interrupt, queued text goes back to the person. |
| approvals | A private per-launch `--settings` hook relays Claude's permission request to a card. The first answer wins, from the card or the terminal. Any failure means no decision, and the terminal's dialog stands. |

How it attaches:
1. The plugin listens on the `floor/worker-launch` waterfall: Claude gets `--session-id` and the private hook.
2. On `floor/worker-started` it binds the worker. It writes the `floor.chat.harness`, `floor.chat.session` and
   `floor.chat.config` labels.
3. It uses the floor's one hc connection.
4. It also adopts agent terminals that a person started by hand on the same core: when a page opens, and on its
   own once the agent first reports.

The page has no screen scraping and installs no global hooks.

Code: `packages/chat/plugin/README.md`, `packages/chat/status/README.md`, `packages/chat/send/README.md`,
`packages/chat/approvals/README.md`, `packages/chat/web/README.md`, `docs/chat/harness-contract.md`. The operator's
guide to the page is [`docs/chat/debug-page.md`](chat/debug-page.md).

## 9. Commands

Every `agency` verb is one JSON-RPC call on the floor's control socket. A person and a worker use the same
commands. The floor, not the caller, decides the role.

1. Inside a terminal the floor launched, `$AGENCY_FLOOR_TOKEN_FILE` and `$HC_TERMINAL_ID` (or `$AGENCY_WORKER`) are
   set. Each verb first says `hello` with them. The floor answers `worker`, bound to its own Ticket; a standing helper
   has no control identity.
2. Anywhere else, the CLI is the floor's **person**. The socket is 0600 in a 0700 directory, the same trust as hc's
   own socket.
3. `agency whoami` prints what `hello` answered.
4. A method lists the roles that may call it. A worker may report only on its own Ticket, and only while its
   Assignment is the current one. `up` and `down` are the person's alone.
5. A harness gets the same calls as MCP tools: `agency mcp` is the stdio bridge in each worker's MCP config. A worker
   sees `whoami` and five tools, such as `orchestrator_report`.

Every verb takes `--json`. Exit codes follow hc: usage 2, not_found 3, unavailable 5, invalid_params 6, blocked 9,
conflict 10, forbidden 13, anything else 1. A call that got no answer may have been carried out. The CLI says so and
never repeats it. [`docs/cli.md`](cli.md) is the full reference.

Code: `packages/control/src/protocol.ts`, `packages/cli/src/verbs.ts`, `packages/mcp/README.md`,
`packages/floor/src/app/tools/host.ts`, `packages/agency/rpc/src/token.ts`.
