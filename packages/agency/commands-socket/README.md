# @agency/commands-socket

Serves the command table on a local Unix control socket (`ctx.commandsSocket`), with the identity of each connection coming from its `hello`.

## Use this package

- A Service class, default-exported: it listens when it starts and closes (and removes its socket file) when it is disposed. Its `path` is `config.path`, else `controlSocketPath({ profile })`: `$AGENCY_FLOOR_SOCKET`, else `$XDG_RUNTIME_DIR/agency-floor/<profile>.sock`, for the profile `config.profile` names, else the one `agency serve` runs, else `floor`.
- `identify(resolver)` adds an identity resolver for `hello`: `undefined` means "not mine", a thrown `ControlError` refuses the connection. On this socket a `hello` that nothing claims is the person.
- `listen({ path, roles, identify })` serves the same table on a second path with its own resolvers and no implicit person: the floor's worker-only socket.
- A resolver and a second socket belong to the plugin that added them, as a row of the table does: they go when it is disposed, or earlier through their disposer and `close`.
- `rpc.discover` answers `commands.schema`. A `CommandError` crosses as a `ControlError` of the same kind, hint, data, uncertain flag and JSON-RPC code.

## Known Limitations and Deferred Work

- A connection keeps the identity its `hello` earned; removing a resolver changes new connections only.
- The person's socket is protected by the private directory and the socket mode, not by a credential. A transport that is not local needs its own identity proof.
- Cordis 4.1.0 has no optional `inject`, so the served profile is read from `ctx.profileContext` where it is used, not declared as an injection.
