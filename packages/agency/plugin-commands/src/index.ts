// Donors: deepseek-ai/deepseek-harness@841f76d3 packages/boot/plugin-manager/src/tools.ts (91-99 and 123-): the lowercase action names `list_plugins`, `list_bundles`, `set_plugin`, `set_bundle`, `install_bundle`, `remove_bundle`, their parameter names `target`, `enabled`, `approvedBuilds`, `registry`, the options install passes (only those given), the target cast to `PluginEntryId`, and the way `list_*` leave out each row's `meta` and a bundle's `update` and `listedByDefault`; packages/boot/plugin-manager/src/index.ts (`installBundle` 1015, `setPluginEnabled` 975, `setBundleEnabled` 993, `removeBundle` 1194, `listVersions` 705, `updateBundle` 763, `listPlugins` 490, `listBundles` 516) and src/types.ts (`InstallBundleOptions` with its `expected`, `UpdateBundleOptions`) for what each verb calls; packages/client/ui-plugin-manager/src/client/manager-store.ts (975, 1008: `listVersions(name, {})`, then `updateBundle(name, to, { registry })` with the registry that answered); packages/settings/settings/src/index.ts `update(ns, patch)` (348) for `settings.update`; packages/sdk/server/src/index.ts for the function-plugin shape.
// Changed: no donor registers these verbs on a command table (DSH exposes them as a model tool, which is cut as agentic), so each handler is a thin call that returns the manager's own result, without the tool's `withNextStep` text, its offset and limit, or its two actions on version exemptions (`list_version_exemptions`, `set_version_exemption`), which are not carried; `install_bundle` also takes `expected`, which the tool does not pass, so a listed package can be installed with the manager's `unexpected-package` refusal; `update_bundle` is `listVersions` then `updateBundle` as DSH's plugin page does, with the version optional (absent, the first listed, which the manager lists newest first); `settings.update` calls the `settings` service, read with `get` at call time.
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { CommandError, type CommandSpec } from '@agency-agency/commands'
import type { InstallBundleOptions, PluginEntryId, PluginManager, UpdateBundleOptions } from '@agency-agency/plugin-manager'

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
      handler: params => manager().installBundle(text(params.target), givenInstall(params)),
    },
    {
      name: 'remove_bundle',
      summary: 'Remove an installed bundle.',
      params: { target: { ...target, description: 'Bundle package name.' } },
      handler: params => manager().removeBundle(text(params.target)),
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
