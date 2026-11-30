# @agency-agency/commands-socket

Donors: DSH's `packages/sdk/server` (the endpoint plugin shape) and `JsonRpcLineTransport` (`841f76d3`), and the prototype's `packages/agency/commands-socket` (nov-spike `0c1631b`). See the first lines of `src/index.ts`.

A plugin that serves `ctx.commands` on the core's Unix socket: newline-delimited JSON-RPC, one `JsonRpcLineTransport` per connection. A request's method is the command name and its params are the command's params. A notification a handler sends with `call.notify(params)` arrives on that connection with the request's method, before the reply. The call's `signal` aborts when the connection ends.

Row: package `@agency-agency/commands-socket`, config `{ path? }`. It needs the `commands` service. The path is `config.path`, else `controlSocketPath` of the launcher's `profileContext.name`. A core that cannot listen (path taken, directory not ours) fails this plugin.
