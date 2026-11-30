# @agency-agency/commands

The command table of a running agency core. A plugin registers named commands with `ctx.commands.register(spec)`; a transport (the socket plugin) calls `ctx.commands.dispatch(name, params, call)`.

Donor: the prototype's `packages/agency/commands` (nov-spike `0c1631b`), itself a concept from DSH's `packages/interaction/commands` at `841f76d3`. See the first lines of each file.

```ts
// In a plugin's apply: the command leaves the table when this plugin is disposed.
ctx.commands.register({
  name: 'install_bundle',
  summary: 'Install a bundle.',
  params: { target: { type: 'string', description: 'A package spec.', required: true, positional: true } },
  handler: async (params, call) => ({ ok: true }),
})
```

Built in: `commands.ls` (a table) and `commands.schema` (`{ version: 1, commands }`).
