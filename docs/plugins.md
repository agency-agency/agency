# Writing a plugin

Everything a core does comes from plugins. This page is the short guide to writing one: what it holds, how it is
installed and reloaded, how it adds commands, and the services it can use. What a repository must hold to install from
Git or be listed in the store is in [store.md](store.md); each package's README has the full contract of its service.

## What a plugin is

A plugin is an npm package whose `package.json` names a Cordis patch under `agency.bundle.patch`; the core calls such a
package a bundle. A package that declares `dsh.bundle` and no `agency.bundle` is a DSH plugin and is refused.

- **`package.json`**: `name`, `version`, `description`, `"type": "module"`, `main`, `"peerDependencies":
  { "@deepseek-ai/cordis": "*" }` (add `"@deepseek-ai/schemastery": "*"` to export a `Config`) and
  `"agency": { "bundle": { "patch": "./cordis.patch.yml" } }`. The core supplies its peers: a folder needs no
  `node_modules` for them, whatever pnpm warns when it links one. `"private": true` keeps a repository out of the
  store's index.
- **`cordis.patch.yml`**: a list of patches. `- insert: [{ id, name, config?, disabled? }]` adds rows; `name` is the
  module the row loads, `id` is the row's address. A patch that names an existing `id` replaces that row's whole
  `config`, and the last layer wins. The layers apply in this order: each bundle's patch, the profile's own
  `profiles/<profile>/cordis.patch.yml`, the home's `cordis.patch.yml`, then `--patch` files given to the launcher.
- **The module** exports `name`, `inject` (the services it needs, such as `['commands']`), optionally `Config`, and
  `apply(ctx, config)`. Without a `Config` the row's config reaches `apply` as written.

Rules that follow from Cordis (`vendor/cordis`):

- Cordis calls a plain `function apply` with `new`, so a promise it returns is dropped. When `apply` awaits anything,
  write it as an arrow function or an `async function`; then a rejection fails the row, as a throw does.
- A row whose `inject` names a service nobody provides stays `pending` in `agency tree` until one appears. Cordis has no
  optional inject: for a part that needs an optional service, use `ctx.inject(['name'], (ctx) => { ... })` (that child
  runs while the service exists), or read it once with `ctx.get('name')`.
- Rows share code only through services: `ctx.provide('name', value)` in one row, `inject: ['name']` in another.
- Long-lived work goes in `ctx.effect(() => { start(); return stop })`; listeners go through `ctx.on(event, fn)`. Both
  are undone when the row is switched off, reloaded or removed.
- Machine state (caches, locks, indexes) goes under `ctx.agencyPath('data', name)`, which is `<home>/data/<name>`;
  the launcher provides `agencyPath` as a service, so name it in `inject`.

## Install, switch, update, remove

All of these work while the core runs, with no restart ([README](../README.md#plugins-from-a-checkout)):

```sh
agency install_bundle /absolute/path/to/my-plugin   # a folder: linked, and watched by hot reload
agency install_bundle owner/repo@v1.2.0             # Git, pinned to the commit; or a registry name[@version]
agency list_bundles                                 # package names, and whether each is on
agency tree                                         # every row: entryId, moduleName, enabled, fiberPhase, diagnostic
agency set_bundle my-plugin --no-enabled            # the whole bundle off; --enabled turns it on
agency set_plugin include:my-plugin --no-enabled    # one row, by the entry id tree prints
agency update_bundle my-plugin                      # Git or registry installs: the newest version
agency remove_bundle my-plugin
```

A folder is installed as it is: the core does not build a folder, so a plugin written in TypeScript keeps its own
`tsc --watch` running there. A repository or registry package that is not listed in agency's index is third-party and
installs on a second call that carries the `--approve <token>` the first call printed. The rows the core needs to
manage its plugins cannot be switched off or removed.

## Hot reload

`install_bundle` of a folder adds it to the `hmr` row's `root` in the profile, which holds after a restart. An edit to a
module under the folder then replaces the plugin in place; an edit whose code throws leaves the previous code running
and prints the error on the core's output, and the next good edit reloads again. `node_modules` and dot files are not
watched. Run `agency remove_bundle <name>` before deleting the folder: that takes it out of `root` and
removes its link under the profile's `node_modules`.

## Commands

A row adds a command with `ctx.commands.register({ name, summary, params, handler })`; the template below has one.

- A command is one dotted name matching `^[a-z][a-z0-9_-]*(\.[a-z][a-z0-9_-]*)*$`. A plugin's verbs are named
  `<plugin>.<verb>`, as `plugin_market.install` and `settings.update` are. The client takes the name as one word or as
  separate words: `agency my-plugin.hello you` and `agency my-plugin hello you` call the same command (the longest
  registered name the words spell wins).
- A param is `string`, `number`, `boolean` or `json`, with `description`, and optionally `required`, `positional`,
  `many` and `short` (one letter). A boolean also takes `--no-<name>`. An unknown or ill-typed param is refused before
  the handler runs.
- `handler(params, call)` returns a JSON value, or `{ columns, rows }`, which the client prints as a table. `call.signal`
  aborts when the caller goes; `call.notify(object)` sends a notification while the call is pending. A thrown error
  reaches the caller as its message, and the client exits 1. An answer whose `application` member is a string other
  than `applied` is printed as a change that did not apply, and the client exits 1 too.
- The command leaves the table when the row is disposed. Registering a name already taken throws a `conflict` error.
- The same table is served on the profile's Unix socket (mode 0600) as newline-delimited JSON-RPC: the method is the
  command name and the params are its params. `agency commands.ls` and `agency commands.schema` list it.

## Settings

Export `Config` as a Schemastery schema (`import Schema from '@deepseek-ai/schemastery'`): the loader writes a
committed config back through Schemastery. Changing an ordinary field restarts the row. A field marked `.volatile()`
changes while the row runs: `apply` receives a reference and reads it with `.get()`, and

```sh
agency settings.update <row id> --patch '{"greeting":"hi"}'
```

merges volatile fields only, into the profile's patch. A field that the home's `cordis.patch.yml` or a `--patch` file
also sets cannot be written that way. `remove_bundle` leaves those settings in the profile's patch, and the core then
logs `root patch: entry "<id>" not found` until they are deleted from it. A field with `.role('secret')` is never shown, only whether it is set; `agency
status` names those of the account's plugins that hold no value on this machine.

## Credentials: `ctx.credentials`

The base bundle mounts `@agency-agency/credentials-local`, which provides `ctx.credentials` (`inject: ['credentials']`).
Configuration names a reference, never a value (`apiKeyEnv: MY_PLUGIN_API_KEY`), and the plugin resolves it at each use,
so a rotated key applies to the next call; `describe` never returns the value:

```js
const hit = await ctx.credentials.resolve(config.apiKeyEnv)      // { value, source } | undefined
const info = await ctx.credentials.describe(config.apiKeyEnv)    // { configured, source?, writable, masked? }
```

A reference is a shell variable name. It is looked up in `<home>/.credentials.yaml` (mode 0600, `refs:`), then the
environment the core started in, then `.env` in the directory the core started in, then `<home>/.env`; `set` and
`unset` write the first. A plugin that keeps a credential of its own (a grant, a token) stores it as a record
`<plugin name>/<id>` with `readRecord`, `modifyRecord` (the only write) and `deleteRecord`. Every plugin runs as the
same OS user, so any plugin can read any key: the store keeps secrets out of configuration, not away from other
plugins. Never read another plugin's records, such as the account's sign-in under the scope `cordis-accounts`. See
[credentials](../packages/credentials/credentials/README.md) and
[credentials-local](../packages/credentials/credentials-local/README.md).

## The account: `ctx.account` (added on branch `skills-seam-20261210`)

At main, the account plugin (row `cordis-accounts`) syncs the plugin list and offers no service. The branch adds the
service `account`, the one way a sibling plugin uses the sign-in, and it never hands out a token. Reach it through
`ctx.inject(['account'], ...)`, so the plugin still loads in a core without it:

- `state()`: `{ signedIn, identity?, deviceId? }`.
- `agencies`: `list(etag?)`, `create(agency)`, `assignKeys(agency, names)`, `skills(agency, { content?, etag? })`,
  `skill(agency, name)`, `putSkill(agency, name, body, ifMatch?)`, `deleteSkill(agency, name, ifMatch?)`.
- `keys`: `list(etag?)`, `putVault(vault, ifMatch?)`, `put(name, record)`, `remove(name)`. Key values are encrypted
  on the device; the service holds ciphertext only.
- Every call resolves to one of `{ status: 'ok', etag?, body }`, `'not-modified'`, `'stale'` (with `current`),
  `'refused'` (with `code`, `check?`), `'too-large'` (with `limit`), `'signed-out'` or `'unreachable'` (with
  `message`). It does not throw for any of these.
- The event `account/check` (no arguments) fires once after the sign-in is restored at core start, after each
  sign-in, and after each heartbeat the service answers. A plugin pulls on that event and pushes when its own data
  changes; it adds no timer of its own. The heartbeat interval is the account row's `heartbeatMs`.

## Skills: `ctx.skills` (lifted on branch `skills-lift-20261210`)

The branch lifts two DSH packages under the name table: `@agency-agency/skill`, the registry that provides
`ctx.skills`, and `@agency-agency/skill-filesystem`, a provider that reads skill folders (`<name>/SKILL.md` with
`name` and `description` in its front matter) from the roots it is given and watches them. Neither is in the base
bundle: the core boots without skills, and the rows that mount them belong to the bundle that uses them.

- Read: `await ctx.skills.list({ cwd })`, `ctx.skills.snapshot({ cwd })`, `ctx.skills.get(name, { cwd })`. The event
  `skills/change` says the catalog changed.
- Contribute: `ctx.skills.registerProvider((control) => ({ name, list, get }))` returns a disposer; the provider calls
  `control.invalidate()` when its source changes.
- The filesystem provider's `includeDefaultRoots: false` leaves only the roots its config names.

## A minimal plugin

Three files, the shape of the core's own test fixture `packages/agency/bundle/tests/chain/fixtures/probe`:

```json
{
  "name": "my-plugin",
  "version": "0.1.0",
  "description": "Says hello.",
  "private": true,
  "type": "module",
  "main": "index.mjs",
  "peerDependencies": { "@deepseek-ai/cordis": "*", "@deepseek-ai/schemastery": "*" },
  "agency": { "bundle": { "patch": "./cordis.patch.yml" } }
}
```

```yaml
- insert:
    - id: my-plugin
      name: my-plugin
```

```js
import Schema from '@deepseek-ai/schemastery'

export const name = 'my-plugin'
export const inject = ['commands']
export const Config = Schema.object({ greeting: Schema.string().default('hello').volatile() })

export const apply = (ctx, config) => {
  ctx.commands.register({
    name: 'my-plugin.hello',
    summary: 'Says hello.',
    params: { who: { type: 'string', description: 'Who to greet.', positional: true } },
    handler: (params) => ({ text: `${config.greeting.get()}, ${params.who ?? 'world'}` }),
  })
  ctx.effect(() => {
    ctx.logger.info('started')
    return () => ctx.logger.info('stopped')
  })
}
```

```sh
agency install_bundle "$PWD"
agency my-plugin hello you          # answers "text": "hello, you"
agency settings.update my-plugin --patch '{"greeting":"hi"}'
agency remove_bundle my-plugin
```

`agency-agency/example-plugin` is the same without settings, installable from Git.
