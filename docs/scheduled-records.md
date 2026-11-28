# Scheduled occurrence records

What the scheduled Source (`packages/floor/src/sources/scheduled.ts`, `source-scheduled`) reads, and what the writer of the
records, the heartbeat outside this repository, must write. The schema is `OccurrenceRecordSchema`; it is the one authority,
and this page restates it for the writer.

## The inbox

One file per due occurrence, in `inbox/scheduled` beside the floor's state directory (for the default
`~/.agency/state/master/factory-floor`, that is `~/.agency/state/master/inbox/scheduled`), owned by the floor's user and
writable by no one else. The writer makes each record appear whole under its final name, by a rename or a link from a
temporary file the Source does not read (a dot-file, or one outside the inbox). The Source reads every `*.json` name that does
not start with `.`, oldest name first. The heartbeat names a record `<namespace, '/' as '+'>~<item>@<due as
yyyymmddThhmmZ>.json`, and a manual run's `<namespace, '/' as '+'>~<item>@run~<run>.json`; the name, without `.json`, names
the occurrence's Thread, and what tells one occurrence from another is in the record, not in its name.

The Source moves a record it received to `.done/`, and one it refuses to `.bad/` with a one-line `<name>.json.error` beside
it: `ls .bad` lists what was refused and why. `.done/` means received, never that the work ended.

## The record, version 1

A JSON object with exactly these keys; any other key refuses the record.

| Key | Type | |
|---|---|---|
| `v` | `1` | required |
| `kind` | `"schedule"` or `"manual"` | required |
| `namespace` | string, `[A-Za-z0-9._-]` parts joined by `/` | required: the agency |
| `item` | slug `[a-z0-9-]`, 1 to 32 characters | required |
| `name` | string, 1 to 80 characters | optional |
| `cwd` | absolute path of an existing directory | required: the agency root, where the work runs |
| `file` | absolute path | optional, for people |
| `due` | ISO 8601 instant with an offset | required |
| `run` | 26-character ULID | required for `manual`, absent for `schedule` |
| `missed` | integer 0 to 100000 | required |
| `revision` | 12 lowercase hex digits | required |
| `text` | string, 1 to 32768 characters | the work, as a prompt: **exactly one of `text` and `workflow`** |
| `workflow` | object, below | the work, as a typed workflow request: **exactly one of `text` and `workflow`** |
| `recipe` | recipe name (`pair` is its former name) | optional: the worker recipe |
| `by` | string, 1 to 64 characters | required |
| `at` | ISO 8601 instant with an offset | required: when the record was written |

A record with both `text` and `workflow`, or with neither, is refused: its `.error` says `text and workflow are both given`
or `neither text nor workflow is given`.

### `workflow`

```json
{ "script": "flows/nightly.workflow.js", "args": { "tag": "nightly" }, "recipe": "claude" }
```

- `script`, required: the script's path relative to `cwd` (the item's agency), inside it. An absolute path or a `..` refuses the record.
- `args`, optional: any JSON value, at most 32768 characters; the script reads it as `args`.
- `recipe`, optional: the default worker recipe of the run's nodes; when absent, the record's own `recipe`, else the Executor's default.
- No other key: the directory is the record's `cwd`.

### An example

```json
{
  "v": 1, "kind": "schedule", "namespace": "agency/communications", "item": "nightly-flow", "name": "Nightly flow",
  "cwd": "/home/me/agencies/communications", "file": "/home/me/agencies/communications/.agency/scheduled/nightly-flow.jsonc",
  "due": "2026-11-29T02:00:00.000Z", "missed": 0, "revision": "5a1c7e9b3d20",
  "workflow": { "script": "flows/nightly.workflow.js", "args": { "tag": "nightly" }, "recipe": "claude" },
  "by": "scheduled-heartbeat", "at": "2026-11-29T02:00:04.000Z"
}
```

## What the Source does with a workflow occurrence

- It makes no Ticket and no worker of the occurrence, and hands no prose prompt to a chat. It stores the occurrence as a
  Trigger (its id is a hash of namespace, `cwd`, item and due, as for any occurrence) that its scope filters with the reason
  `workflow`.
- It starts the run through the workflow Source's own tool, `orchestrator_workflow_start`, the one `agency workflow start`
  calls, with `trigger_id` set to the occurrence's Trigger id. Each `agent()` call of the run is a node Ticket admitted by the
  run, under the request's `recipe`.
- It notes the run under that Trigger id (`scheduled-run:<Trigger id>` in the Store) before it moves the record to `.done/`. A
  record replayed after a restart, or under another file name, is received as a duplicate and starts nothing, even if the
  script has changed since.
- Only the latest due occurrence of an item starts a run. Older ones read in the same round are superseded, and counted in
  its `missed` unless they already ran. A manual run always starts one.
- If the run cannot be started (the workflow Source is off, the script cannot be read, its meta is wrong), the record stays in
  the inbox and the next round tries again. Meanwhile the Source's health is `error`, which `agency status` lists as a problem,
  with `workflow not started`, the record's name and the reason.
- To read the outcome against the item: `agency scheduled outcomes <item>` (below), or the Source's health detail, which names
  the last record that started a run and the run's id (`runs started 1, last: <record> as wf-…`). `agency workflow status
  <run>` shows how the run ended and, under `occurrence`, which record started it. In the Store, the run's `requestedBy` is
  the occurrence's Trigger id, whose meta holds namespace, item and due.

## What did the item do?

`agency scheduled outcomes [<item>] [--agency <id>] [--limit <n>]` lists the newest occurrences the floor read (default 20),
newest due first, each with the earlier due occurrences it stands for (`missed`), what it became and how that ended. It is a
read over the floor's own records (the occurrence's Trigger, the Decisions on its Thread, the Ticket or the run the Source
noted for it), so it cannot disagree with them, and it writes nothing. `--agency` takes the agency's id, which is the
record's `namespace`. The `state` of a row is one of:

- `superseded`: a later due record of the item was read with it, so it never ran; for a workflow request, also one whose run
  had not started when a later due record of the item came, as the Source then starts the later one in its place;
- `open`: it became a Ticket or a run that has not ended (`became` names which);
- `ended`: it became a Ticket or a run that ended, with `outcome` (`completed`, `merged`, `closed`, `dropped`, `stopped` for a
  Ticket; `completed` or `failed` for a run) and `ended_at`;
- `refused`: it started no Ticket, and the Source's scope or its newest Decision turned it away, with the reason;
- `queued`: nothing was made of it yet (no Decision, a Decision of `unavailable`, or a workflow request whose run has not started), with why;
- `unknown`: it names a Ticket or run the Store does not hold.

What an occurrence became is the Ticket its first accept started, as the floor's core reads it: a later Decision on the same
Trigger does not hide it.

An accepted record is not a finished run: `open` says so. The item files, the clock and `scheduled ls`, `show`, `run` and
`history` belong to the heartbeat's own `scheduled` CLI, which reads the item files and the records it dropped; this command
answers what the floor made of those records. The two meet at the occurrence's name (the record's file name without `.json`,
as `agency scheduled outcomes` prints it in `--json`) and its Trigger id.
