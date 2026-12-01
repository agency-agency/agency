// Donors: deepseek-ai/deepseek-harness@841f76d3 packages/boot/plugin-manager/src/tools.ts (91-99 and 123-): the lowercase action names `list_plugins`, `list_bundles`, `set_plugin`, `set_bundle`, `install_bundle`, `remove_bundle`, their parameter names `target`, `enabled`, `approvedBuilds`, `registry`, the options install passes (only those given), the target cast to `PluginEntryId`, and the way `list_*` leave out each row's `meta` and a bundle's `update` and `listedByDefault`; packages/boot/plugin-manager/src/index.ts (`installBundle` 1015, `setPluginEnabled` 975, `setBundleEnabled` 993, `removeBundle` 1194, `listVersions` 705, `updateBundle` 763, `listPlugins` 490, `listBundles` 516) and src/types.ts (`InstallBundleOptions` with its `expected`, `UpdateBundleOptions`) for what each verb calls; packages/client/ui-plugin-manager/src/client/manager-store.ts (975, 1008: `listVersions(name, {})`, then `updateBundle(name, to, { registry })` with the registry that answered); packages/settings/settings/src/index.ts `update(ns, patch)` (348) for `settings.update`; packages/sdk/server/src/index.ts for the function-plugin shape.
// Changed: no donor registers these verbs on a command table (DSH exposes them as a model tool, which is cut as agentic), so each handler is a thin call that returns the manager's own result, without the tool's `withNextStep` text, its offset and limit, or its two actions on version exemptions (`list_version_exemptions`, `set_version_exemption`), which are not carried; `install_bundle` also takes `expected`, which the tool does not pass, so a listed package can be installed with the manager's `unexpected-package` refusal; `update_bundle` is `listVersions` then `updateBundle` as DSH's plugin page does, with the version optional (absent, the first listed, which the manager lists newest first); `settings.update` calls the `settings` service, read with `get` at call time. `install_bundle` of an absolute folder also adds the folder to the hot reload row's `root` through DSH's `configEditor` service (`entries`, `edit`; packages/boot/config-editor/src/index.ts), which writes the profile patch and applies it while running, and `remove_bundle` of a bundle the manager lists with a `link:` source takes the folder out again and removes the link pnpm leaves under the profile's `node_modules`; no donor does either (DSH has a plugin page, not a hot reload root).
import { lstat, stat, unlink } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { CommandError, type CommandSpec } from '@agency-agency/commands'
import type { ChangeResult, InstallBundleOptions, PluginEntryId, PluginManager, UpdateBundleOptions } from '@agency-agency/plugin-manager'

export const name = 'plugin-commands'
export const inject = ['commands', 'pluginManager']

export interface Config {}

export const Config: Schema<Config> = Schema.object({})

/** The plugin manager methods the verbs call, as the manager declares them. */
export type PluginManagerMethods = Pick<PluginManager,
  'installBundle' | 'setPluginEnabled' | 'setBundleEnabled' | 'removeBundle' | 'listVersions' | 'updateBundle'
  | 'listPlugins' | 'listBundles'>

/** What `settings.update` calls: DSH's `settings` service (`SettingsForms.update`), which merges the patch into the row's config. */
interface SettingsUpdate {
  update(ns: string, patch: object): Promise<void>
}

/**
 * What `watchFolder` and `unwatchFolder` call: DSH's `configEditor` service (`ConfigEditor.entries` and `edit`, which persist a row's
 * config in the profile patch and apply it through the Loader), read with `get` at call time.
 */
interface ConfigEditing {
  entries(): Array<{ options: { id?: string } }>
  edit(entry: unknown, change: (current: Record<string, unknown>, inherited: Record<string, unknown>) => Record<string, unknown>): Promise<void>
}

/** The id of the hot reload row in the base bundle's patch (`packages/bundle/base/cordis.patch.yml`). */
const HMR_ROW = 'hmr'

const target = { type: 'string', description: 'Plugin entry id, bundle package name, or installation spec, according to the verb.', required: true, positional: true } as const
const enabled = { type: 'boolean', description: 'Switch on (--enabled) or off (--no-enabled).' } as const
const registry = { type: 'string', description: 'The npm registry URL asked first; absent, the configured one.' } as const
const approvedBuilds = { type: 'string', many: true, description: 'Names from pendingBuilds whose install scripts are allowed for this profile.' } as const

function text(value: unknown): string {
  return String(value)
}

/** Build only the options the caller gave, so the manager's own defaults apply to the rest, as DSH's tool does. */
function givenInstall(params: Record<string, unknown>): InstallBundleOptions {
  return {
    ...params.enabled === undefined ? {} : { enabled: params.enabled === true },
    ...params.approvedBuilds === undefined ? {} : { approvedBuilds: (params.approvedBuilds as unknown[]).map(text) },
    ...params.registry === undefined ? {} : { registry: text(params.registry) },
    ...params.expected === undefined ? {} : { expected: expectedPackage(params.expected) },
  }
}

/** The `expected` option as the manager types it, `{ name, version }`, or a refusal before the manager is called. */
function expectedPackage(value: unknown): { name: string; version: string } {
  const expected = value as { name?: unknown; version?: unknown } | null
  if (typeof expected !== 'object' || expected === null || typeof expected.name !== 'string' || typeof expected.version !== 'string') {
    throw new CommandError('invalid_params', 'parameter "expected" must be {"name": string, "version": string}')
  }
  return { name: expected.name, version: expected.version }
}

/** Change the hot reload row's `root` list through the config editor, which writes the profile patch and applies it while running. */
async function changeRoots(ctx: Context, change: (roots: string[]) => string[]): Promise<void> {
  const editor = ctx.get('configEditor') as ConfigEditing | undefined
  const entry = editor?.entries().find(row => row.options.id === HMR_ROW)
  if (editor === undefined || entry === undefined) throw new Error('the hot reload row is not in the profile')
  await editor.edit(entry, (current) => {
    const roots = Array.isArray(current.root) ? current.root.map(text) : []
    return { ...current, root: change(roots) }
  })
}

/** Leave `folder` watched by hot reload, in the profile patch, so it is still watched after a restart. */
async function watchFolder(ctx: Context, folder: string): Promise<void> {
  await changeRoots(ctx, roots => roots.includes(folder) ? roots : [...roots, folder])
}

/** Stop watching `folder`: the reverse of `watchFolder`. */
async function unwatchFolder(ctx: Context, folder: string): Promise<void> {
  await changeRoots(ctx, roots => roots.filter(root => root !== folder))
}

/** Whether an installation spec names a folder (an absolute path to a directory), not a registry package, a Git URL or a tarball. */
async function isFolder(spec: string): Promise<boolean> {
  return isAbsolute(spec) && (await stat(spec).catch(() => undefined))?.isDirectory() === true
}

/** The folder an installed bundle came from, when it was installed from one; the manager lists a pnpm link as the bundle's `source`, `link:<folder>`. */
async function folderOf(manager: PluginManagerMethods, name: string): Promise<string | undefined> {
  const source = (await manager.listBundles()).find(bundle => bundle.name === name)?.source
  return source?.startsWith('link:') === true ? source.slice('link:'.length) : undefined
}

/** Remove the link a folder install leaves under the profile's `node_modules` (pnpm's `remove` leaves it); only a link is removed, never what it points to. */
async function removeLink(ctx: Context, name: string): Promise<void> {
  const profile = ctx.get('profileContext') as { dir: string } | undefined
  if (profile === undefined) return
  const link = join(profile.dir, 'node_modules', name)
  try {
    if ((await lstat(link)).isSymbolicLink()) await unlink(link)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

/** Run a step after a change that already happened; its failure is a warning on the change's result, not a failure of the change. */
async function afterChange(result: ChangeResult, step: () => Promise<void>, what: string): Promise<ChangeResult> {
  try { await step() } catch (error) {
    return { ...result, warnings: [...result.warnings ?? [], `${what}: ${error instanceof Error ? error.message : String(error)}`] }
  }
  return result
}

/**
 * The verbs, as command specs over the manager `manager` returns. `manager` is read at each call, so a manager that was
 * switched off and on again is the one called.
 * @param ctx The plugin's Context.
 * @param manager The plugin manager (or a stand-in with its method signatures).
 * @returns The specs to register.
 */
export function pluginCommands(ctx: Context, manager: () => PluginManagerMethods = () => ctx.pluginManager): CommandSpec[] {
  return [
    {
      name: 'list_plugins',
      summary: 'List the plugins of the profile.',
      handler: async () => (await manager().listPlugins()).map(({ meta: _meta, ...row }) => row),
    },
    {
      name: 'list_bundles',
      summary: 'List the bundles of the profile, installed and available.',
      handler: async () => (await manager().listBundles()).map(({ meta: _meta, update: _update, listedByDefault: _listed, ...bundle }) => ({
        ...bundle, rows: bundle.rows.map(({ meta: _rowMeta, ...declared }) => declared),
      })),
    },
    {
      name: 'set_plugin',
      summary: 'Switch a plugin on or off by its entry id, as `tree` prints it (for example include:store-verbs).',
      params: { target: { ...target, description: 'Plugin entry id, as `tree` prints it.' }, enabled: { ...enabled, required: true } },
      handler: params => manager().setPluginEnabled(text(params.target) as PluginEntryId, params.enabled === true),
    },
    {
      name: 'set_bundle',
      summary: 'Switch a bundle on or off by its package name, as `list_bundles` prints it.',
      params: { target: { ...target, description: 'Bundle package name, as `list_bundles` prints it.' }, enabled: { ...enabled, required: true } },
      handler: params => manager().setBundleEnabled(text(params.target), params.enabled === true),
    },
    {
      name: 'install_bundle',
      summary: 'Install a bundle from a package spec; it loads without a restart.',
      params: {
        target: { ...target, description: 'An installation spec: a registry package, an absolute path, a Git or tarball spec.' },
        enabled,
        registry,
        approvedBuilds,
        expected: { type: 'json', description: 'The package and version the spec must install, as {"name": ..., "version": ...}; anything else is undone and refused.' },
      },
      handler: async (params) => {
        const spec = text(params.target)
        const result = await manager().installBundle(spec, givenInstall(params))
        // A folder is also left watched by hot reload, so an edit to it reloads the plugin, now and after a restart.
        if (!result.changed || result.error !== undefined || result.application === 'failed' || !await isFolder(spec)) return result
        return afterChange(result, () => watchFolder(ctx, spec), `${spec} is installed but not watched for edits`)
      },
    },
    {
      name: 'remove_bundle',
      summary: 'Remove an installed bundle.',
      params: { target: { ...target, description: 'Bundle package name.' } },
      handler: async (params) => {
        const name = text(params.target)
        const folder = await folderOf(manager(), name)
        const result = await manager().removeBundle(name)
        if (folder === undefined || !result.changed || result.error !== undefined || result.application === 'failed') return result
        // The folder's install is undone whole: it is no longer watched and its link under `node_modules` goes.
        return afterChange(await afterChange(result, () => unwatchFolder(ctx, folder), `${folder} is still watched for edits`),
          () => removeLink(ctx, name), `the link to ${name} is still in node_modules`)
      },
    },
    {
      name: 'update_bundle',
      summary: 'Update an installed bundle to a version, or to the newest the registry lists.',
      params: {
        target: { ...target, description: 'Bundle package name.' },
        version: { type: 'string', description: 'The version to install; absent, the newest the registry lists.' },
        registry,
        spec: { type: 'string', description: 'For a bundle installed from Git: the spec pinning a full commit of the target version.' },
        approvedBuilds,
      },
      handler: async (params, call) => {
        const name = text(params.target)
        let version = params.version === undefined ? undefined : text(params.version)
        let asked: UpdateBundleOptions['registry'] = params.registry === undefined ? undefined : text(params.registry)
        if (version === undefined) {
          const listed = await manager().listVersions(name, asked === undefined ? {} : { registry: asked }, call.signal)
          if (listed.status === 'refused') throw new CommandError(listed.problem, listed.reason)
          const newest = listed.versions[0]
          if (newest === undefined) throw new CommandError('up-to-date', `no version of ${name} is newer than ${listed.installed}`)
          version = newest.version
          asked = listed.registry
        }
        const options: UpdateBundleOptions = {
          ...asked === undefined ? {} : { registry: asked },
          ...params.spec === undefined ? {} : { spec: text(params.spec) },
          ...params.approvedBuilds === undefined ? {} : { approvedBuilds: (params.approvedBuilds as unknown[]).map(text) },
        }
        return manager().updateBundle(name, version, options)
      },
    },
    {
      name: 'settings.update',
      summary: 'Merge fields into the configuration of a plugin row of the profile; it applies while running.',
      params: {
        ns: { type: 'string', description: 'The profile row id.', required: true, positional: true },
        patch: { type: 'json', description: 'The fields to merge, as a JSON object.', required: true },
      },
      handler: async (params) => {
        const patch = params.patch
        if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) {
          throw new CommandError('invalid_params', 'parameter "patch" must be a JSON object')
        }
        // Cordis has no optional inject: the service is read with `get`, as DSH's plugin-market reads its optional services.
        const settings = ctx.get('settings') as SettingsUpdate | undefined
        if (settings === undefined) throw new CommandError('unavailable', 'the settings service is not running')
        await settings.update(text(params.ns), patch)
      },
    },
  ]
}

/** Register the verbs. They leave the command table with this plugin, which is off while the plugin manager is. */
export function apply(ctx: Context): void {
  for (const spec of pluginCommands(ctx)) ctx.commands.register(spec)
}
