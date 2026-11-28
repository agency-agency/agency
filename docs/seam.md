# The seam: where the core ends and the floor begins

agency is one program. The **core** (`packages/agency/*`, `@agency/*`) is the part that knows nothing about work: it
holds a table of commands, serves it on a socket, knows which agencies are on the machine and keeps storage. The
**floor** (`packages/floor`, `core`, `store`, `control`, `hc`, and the Sources) is the part that knows about work: it
turns a request into a Ticket and runs it as a worker. They meet at a few places, and only those. This page says what
each place is, as the code stands.

Both halves load from one profile with one binary (`bin/agency`), one socket and one home. There is no second program.

## The command table

`ctx.commands` is a Cordis service (`@agency/commands`). It is a flat table of commands, and it is the only way anything
is asked of the program: a person at the shell, a worker, the stdio bridge `agency mcp` and the panel all end up in it.

A plugin registers a command as an effect, so it goes away when the plugin does:

```ts
ctx.effect(() => ctx.commands.register({
  name: 'widgets.ls',                        // dotted lower-case words; a name that is taken throws `conflict`
  summary: 'List the widgets.',              // required
  params: { all: { type: 'boolean', description: 'Include retired widgets.' } },
  roles: ['person'],                         // the default; '*' admits everyone
  handler: (params, call) => ({ ok: true }), // `call` carries the caller, a signal and, for a stream, notify
}))
```

- A **param** has a type (`string`, `number`, `boolean`, `json`), a description, and optionally `required`, `many`,
  `positional` and a one-letter `short`. The table refuses a call that names a parameter the command does not list, or
  gives it the wrong type, before the handler runs.
- A **role** is who may call it. The socket decides the caller, never the caller itself: `person` is anyone who connects
  to the local socket, and `worker` is known only by a launch token the floor handed out.
- A **stream** command keeps its connection open and sends notifications until the caller closes it (`events.watch`).
- Errors are `CommandError`s with a kind (`not_found`, `invalid_params`, `forbidden`, `conflict` ...). A plugin can map
  its own errors onto them with `ctx.commands.mapError`, as the floor does for its refusals.
- The table lists itself: `commands.ls` and `commands.schema` are built in. `bin/agency` writes out only the floor's
  verbs (`packages/cli/src/verbs.ts`), so they print as text and `docs/cli.md` is generated from them. Any other word
  goes to the generic client (`@agency/cli`), which asks the running table for its schema and turns the arguments into
  one call, so a command that a plugin registers is there as soon as the plugin loads.

`agency commands ls` prints the table as it is now. The core registers a handful (`commands.*`, `agencies.*`, `tree`).
The floor's `control` plugin registers a few dozen (`status`, `say`, `ticket.*`, `workflow.*`, `recipe.*`, `view`,
`ps`, `worker.*`, `events.watch` ...), each with the roles, summary and error mapping it always had, and the handlers
under `packages/control/src/handlers/`. Nothing is served twice: the floor has no socket of its own.

## The socket

`@agency/commands-socket` serves the table at one path: `$AGENCY_FLOOR_SOCKET`, else
`$XDG_RUNTIME_DIR/agency-floor/<profile>.sock`, mode 0600 in a directory of 0700. The protocol is newline-delimited
JSON-RPC (`@agency/rpc`). The floor takes part in two ways, both through `ctx.commandsSocket`:

- `identify(resolver)` says who a connecting program is from its `hello`. The floor's resolver reads the terminal id and
  launch token a worker sends and answers with the worker's Ticket, Assignment and recipe, or refuses the connection.
- `listen({ path, roles, identify })` serves the same table on another path with its own resolvers. The floor opens
  `<profile>.worker.sock` this way: the socket every worker gets, with no implicit person and only the `worker` role.

## A plugin row

A **row** is one entry of a profile's `cordis.patch.yml`: an `id`, the `name` of the package (and subpath) the Cordis
Loader imports, an optional `config`, and `disabled: true` to switch it off. The `id` is stable, so a profile can
override a row by id. A row's `config` replaces the bundle's whole config for that row: restate every key it needs.

```yaml
- id: commands-socket
  name: '@agency/commands-socket'
- id: source-github
  name: '@factory-floor/floor/sources/github'
  disabled: true
```

A **bundle** is a package that holds only a patch of rows. A **profile** is a folder whose `package.json` lists bundles
(`agency.profile.bundles`) and whose own `cordis.patch.yml` is applied last. `bin/agency serve --profile <name|dir>`
composes them in order and fails loudly when a bundle's required row is absent or inactive (`packages/boot`).

- `@agency/bundle-core` is the core: `logger`, `timer`, `commands`, `commands-socket`, `storage`, `storage-json`,
  `agencies`, `agencies-commands`, `protocols`, `inventory`. It has no herdr-core row.
- `@factory-floor/bundle-base` is the floor: `store`, `hc`, `orchestrator`, `control`, the row of standing workers, the
  Sources and the workflow engine. It adds no second `logger` or `timer`. `agency --dump-config` prints every row.
- `bundle-web` adds the panel; the default profile does not list it. `bundle-chat` is in the default profile with the chat
  service only (`agency chat ls|read`); its page row `chat-web` is off.

`agency tree` shows the rows as the Loader has them (id, package, enabled, phase). `agency plugin ls|add|remove` edits a
profile's bundle list, and a serving program recomposes on its own.

A plugin is a function plugin that names-exports `name`, `inject`, `Config` and `apply`, or a Service class that
default-exports itself. Whatever it registers goes through `ctx.effect`, so disposing its fiber removes it
([`conventions.md`](conventions.md#code-rules)).

## A Source

A Source is how work enters the floor. It is a function plugin that injects `orchestrator` and, while it lives,
registers a **source kind** on it: `ctx.effect(() => ctx.orchestrator.sources.register(kind))`. The kind is the
contract of `packages/floor/src/sources/kind.ts`: its id, a config schema, the names of the health entries it owns, how
a Trigger's scope is judged (`scope`), and optionally a reply channel, a thread-context reader and extra tools.

What a Source does is record **Triggers**: one immutable event with a sender, on a Thread. It never decides what to do
with one. The Sources today:

| Source (row id) | Records |
|---|---|
| `source-direct` | What the owner says: `agency say` |
| `source-intent` | Each scoped version of an Intent file under `<agency>/.agency/intent/`, read-only |
| `source-scheduled` | Due occurrence records from the heartbeat's inbox |
| `source-workflow` | Each `agent()` call of a workflow run, as a node |
| `source-github` | A pull request's lifecycle (off by default). A profile may list the Source again under another row id with a `name`, to follow another repository: each copy keeps its own health, keys and Triggers (see `bundle-base`'s patch) |

## What the floor adds

Past those meeting points the floor is its own domain, described in [`concepts.md`](concepts.md):

- **Admission by rule** (`packages/floor/src/sources/rule-admission.ts`). A request becomes a Ticket by rule, with no
  agent and no person in front of it and no number limiting how many workers run. A typed request from the owner, a
  scoped Intent and a due scheduled occurrence are admitted; anything else is ignored, and the Decision says why. A
  workflow's nodes are admitted by the run that started them (`workflow-admission.ts`), with no Eval per node.
- **The store** (`packages/store`): one SQLite file, an append-only event log and a queue of durable effects, so a
  restart picks each job up where it stopped. The floor is its only writer.
- **The executor** (`packages/floor/src/executor`): launches each Assignment as a herdr-core terminal through `ctx.hc`,
  follows it, nudges it, and adopts or cuts what it finds after a restart. Terminals come from nowhere else.
- **Recipes** (the host file `floor.jsonc`): how a worker is launched, per harness.
- **The control plugin** (`packages/control`): the methods above, and the worker identity.
- **Views and attention**: `view needs-me` and the other named queries over the store.

The core never writes inside an agency's `.agency/` folder. The plugin that owns an agency's state may write that
agency's `.agency/state/`, and no other plugin does: today that is the floor, whose store and scheduled inbox are the
master agency's state. Terminals, Tickets and workers are the floor's: the core has none.
