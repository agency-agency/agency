# @agency/commands

The command table: one `commands` service that every plugin registers its rows on, and that every transport (the control socket, the CLI) dispatches through.

## Use this package

- `ctx.commands.register({ name, summary, params, roles, stream, handler })` adds a row for the lifetime of the calling plugin. Its disposer removes it earlier; a disposed plugin's rows leave the table without the plugin keeping the disposer. `mapError` follows the same lifetime.
- A name is dotted lowercase (`COMMAND_NAME`). `roles` defaults to `['person']`; `'*'` means every role. `commands.ls` and `commands.schema` are built in and answer every role, each its own caller's view.
- `dispatch(name, params, call)` refuses an unknown name (`not_found`, JSON-RPC code -32601), a caller outside the row's roles (`forbidden`), and params that are not a plain object, name an unknown key, miss a required one or have the wrong type (`invalid_params`). A parameter may be `nullable`, which lets `null` through its type check.
- A refusal is a `CommandError`: an `AgencyError` whose `code` is its `kind`, with `hint`, `data`, `uncertain` and the `rpcCode` a wire answer carries.

## Known Limitations and Deferred Work

- The table is flat: no per-agent or per-session layer, as DSH's command scopes have. Two plugins cannot register one name.
- Parameter checks cover the top level only; a `json` parameter is checked for JSON-compatibility, not for shape. A handler validates the rest (the floor's handlers use zod).
- The table keeps rows in memory and records nothing about a call.
