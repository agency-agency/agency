# Scheduled occurrence records

What the scheduled Source (`packages/floor/src/sources/scheduled.ts`, `source-scheduled`) reads, and what the writer of the
records, the heartbeat outside this repository, must write. The schema is `OccurrenceRecordSchema`; it is the one authority,
and this page restates it for the writer.

## The inbox

One file per due occurrence, in `inbox/scheduled` beside the floor's state directory (for the default
`~/.agency/state/master/factory-floor`, that is `~/.agency/state/master/inbox/scheduled`). The writer writes a dot-file, then
renames it to `<namespace, '/' as '+'>~<item>@<due, to the minute>.json`, so the Source never reads half a record. The Source
moves a record it received to `.done/`, and one it refuses to `.bad/` with a one-line `<name>.json.error` beside it: `ls
.bad` lists what was refused and why. `.done/` means received, never that the work ended.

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
  Trigger (its id is namespace, `cwd`, item and due, as for any occurrence) that its scope filters with the reason `workflow`.
- It starts the run through the workflow Source's own tool, `orchestrator_workflow_start`, the one `agency workflow start`
  calls, with `trigger_id` set to the occurrence's Trigger id. Each `agent()` call of the run is a node Ticket admitted by the run.
- It notes the run in its own state under that Trigger id. A record replayed after a restart, or under another file name, is
  received as a duplicate and starts nothing, even if the script has changed since.
- Only the latest due occurrence of an item starts a run; older ones read in the same round are superseded, and counted in
  its `missed`. A manual run always starts one.
- If the run cannot be started (the workflow Source is off, the script cannot be read, its meta is wrong), the record stays in
  the inbox, the Source's health detail says `workflow not started` with the file and the reason, and the next round tries again.
- To read the outcome against the item: `agency workflow ls` shows the run, and the run's `requestedBy` in the Store is the
  occurrence's Trigger id, which names namespace, item and due.
