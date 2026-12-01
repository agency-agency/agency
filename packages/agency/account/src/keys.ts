// Donors: deepseek-ai/deepseek-harness@841f76d3 packages/settings/settings/src/redact.ts (`redactSecrets`: the `role('secret')` fields a plugin's settings schema declares, each with whether it holds a value) and src/index.ts (`describe({ redactSecrets: true })`, `SettingsDescriptor.secrets`), packages/boot/plugin-manager/src/types.ts (`BundleInfo.rows[].rowId`, the id of a plugin's section in the settings).
// Changed: new file. The keys the account's plugins expect that this machine does not have. A plugin declares a key as a `role('secret')` field of its settings schema (packages/settings/settings/src/redact.ts); the settings service lists each such field of a plugin that is running, and whether it holds a value (`describe({ redactSecrets: true })`, `secrets: [{ path, set }]`; the value itself never rides). A key is missing when its field is declared and holds no value. Only plugins that are running are asked: a plugin that is off or did not load declares nothing here.
import type { PluginManagerSeam } from './seams.ts';

/** The slice of the settings service (`ctx.settings`) this reads. */
export interface SettingsSeam {
  describe(options: { redactSecrets: true }): Array<{ ns: string; secrets?: Array<{ path: string[]; set: boolean }> }>;
}

/** One declared key with no value: the plugin's package name and the field's path in its settings. */
export interface MissingKey {
  plugin: string;
  key: string;
}

/**
 * @param manager The plugin manager, which names each bundle's rows (the settings service names a plugin's section by its row id).
 * @param settings The settings service.
 * @param names The package names of the account's plugins.
 * @returns The declared keys of those plugins that hold no value here, in the order of `names`.
 */
export async function missingKeys(manager: Pick<PluginManagerSeam, 'listBundles'>, settings: SettingsSeam, names: readonly string[]): Promise<MissingKey[]> {
  const wanted = new Set(names);
  const bundles = (await manager.listBundles()).filter((b) => wanted.has(b.name));
  const sections = new Map(settings.describe({ redactSecrets: true }).map((d) => [d.ns, d.secrets ?? []]));
  const out: MissingKey[] = [];
  for (const name of names) {
    const bundle = bundles.find((b) => b.name === name);
    if (!bundle) continue;
    for (const row of bundle.rows) {
      for (const secret of sections.get(row.rowId) ?? []) {
        if (!secret.set) out.push({ plugin: name, key: secret.path.join('.') });
      }
    }
  }
  return out;
}
