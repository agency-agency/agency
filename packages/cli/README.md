# @factory-floor/cli

`agency`: the program's one entry (`bin/agency`). It runs `serve`, `--dump-config`, `plugin` and `mcp` itself, and every other word as a call on the program's socket.

## Use this package

- The floor's verbs (`status`, `say`, `ps`, `ticket ...`, `report`, `view`, `attach` and the rest of `verbs.ts`) are calls on the control socket printed as aligned text, or as the answer with `--json`. Any other word is a command of the running program's table, found by `commands.schema` and run by `@agency/cli`.
- The socket is `$AGENCY_FLOOR_SOCKET`, else `$XDG_RUNTIME_DIR/agency-floor/<profile>.sock`, and the profile defaults to `floor`: typed in a shell where the floor runs, it talks to that floor.

## Known Limitations and Deferred Work

- Only `attach` runs hc itself; every other verb goes through the socket.
- The verbs' help is written by hand in `help.ts` and can drift from the table's descriptors.
