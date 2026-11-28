# @factory-floor/control

The floor's rows on the core's command table: each method of `protocol.ts` registered on `ctx.commands` with its roles, its summary and the parameters the generic client builds a command line from.

## Use this package

- The `control` plugin adds the floor's rows, resolves the floor's identities (the person, a Ticket's worker) for `ctx.commandsSocket`, and opens the worker-only socket beside the core's. `ctx.control.register(method, handler, { roles })` lets another plugin add a method.
- A start that fails (a method taken, a floor already on the worker socket) logs `start_failed` and rejects, so the row fails. At startup the launcher's audit (control is a required row) disposes the tree under its bound and exits 1; after a recompose it warns and the other rows keep running.
- `events.watch` streams event rows after `since`, or the workers as relay frames with `{ frames: 'relay' }`; a read that fails is reported to `onError` and ends that watch.

## Known Limitations and Deferred Work

- Each handler still validates its params with zod; the table's parameter list is a description for discovery and a first check.
- The package and the floor and mcp packages depend on one another's types (a cyclic workspace dependency pnpm warns about).
