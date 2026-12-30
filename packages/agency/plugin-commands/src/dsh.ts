// Donors: scripts/names/forward.pl of this repository (VENDORED.md B1, the name table: `@deepseek-ai/dsh-<x>` becomes `@agency-agency/<x>` when `<x>` is a lifted package, its list `$L`, and `@deepseek-ai/dsh` becomes `@agency-agency/agency`); deepseek-ai/deepseek-harness@841f76d3 packages/boot/app-boot/src/profile.ts (`bundlePatchFiles`: the bundle key's `patch` is one file or a list of files) and vendor/include `parseEntryYaml` (the patch file's YAML dialect, `!!js` included).
// Changed: no donor reads a DSH plugin from agency; this names the DSH packages a package mentions (its peers, its dependencies and the rows its patch inserts) and, by the name table's own rule, the name agency has each under, or none. The list of lifted packages is the name table's, copied: tests/dsh.spec.ts fails when the two differ. Every patch file named is listed too, so a reader can say which ones it did not read.
import { parseEntryYaml } from '@deepseek-ai/cordis-plugin-include'

/** `$L` of scripts/names/forward.pl: the DSH packages agency lifted, each under `@agency-agency/<x>`. */
export const LIFTED: readonly string[] = [
  'app-boot', 'atomic-write', 'base', 'brand', 'cmdline', 'error', 'hmr', 'home-paths', 'host-plugin-inventory', 'http-proxy',
  'launch-environment', 'official-bundles', 'package-manifest', 'plugin-manager', 'plugin-market-generator', 'plugin-market-index', 'plugin-market', 'plugin-detail',
  'util-values', 'credentials-local', 'credentials', 'authorization', 'experimental-plugin-market-bundle', 'timeout', 'subprocess',
  'typert-protocol', 'native-command', 'config-editor', 'settings', 'sdk-protocol', 'scope', 'skill-filesystem', 'skill',
]

/** A DSH package name: `@deepseek-ai/dsh` or `@deepseek-ai/dsh-<x>`, before any path inside the package. */
const DSH_PACKAGE = /^(@deepseek-ai\/dsh(?:-[a-z0-9][a-z0-9._-]*)?)(?:\/|$)/

/** One DSH package a plugin names, and the name agency has it under by the name table, or null. */
export interface DshPackage {
  readonly name: string
  readonly agency: string | null
}

/**
 * The name agency has a DSH package under, by the name table's rule.
 * @param name - `@deepseek-ai/dsh` or `@deepseek-ai/dsh-<x>`.
 * @returns `@agency-agency/agency` for the DSH command's package, `@agency-agency/<x>` for a lifted package, else null.
 */
export function agencyName(name: string): string | null {
  if (name === '@deepseek-ai/dsh') return '@agency-agency/agency'
  const lifted = name.slice('@deepseek-ai/dsh-'.length)
  return LIFTED.includes(lifted) ? `@agency-agency/${lifted}` : null
}

/**
 * The DSH packages among `names`, once each, in name order, with what agency has.
 * @param names - package names and module specifiers, such as the keys of `peerDependencies` and the `name` of each patch row.
 */
export function dshPackages(names: Iterable<string>): DshPackage[] {
  const found = new Set<string>()
  for (const name of names) {
    const match = DSH_PACKAGE.exec(name)
    if (match !== null) found.add(match[1] as string)
  }
  return [...found].sort().map(name => ({ name, agency: agencyName(name) }))
}

/**
 * Every file a bundle key's `patch` names, as written but for a leading `./`.
 * @param bundle - `agency.bundle` or `dsh.bundle` as the package.json wrote it.
 * @returns the names; none when `patch` is neither a string nor a list of strings.
 */
export function namedPatchFiles(bundle: unknown): string[] {
  const patch = (bundle as { patch?: unknown } | undefined)?.patch
  const declared = typeof patch === 'string' ? [patch] : Array.isArray(patch) && patch.every(file => typeof file === 'string') ? patch as string[] : []
  return declared.map(file => file.replace(/^(?:\.\/)+/, ''))
}

/**
 * The files a bundle key's `patch` names, as paths from the package root.
 * @param bundle - `agency.bundle` or `dsh.bundle` as the package.json wrote it.
 * @returns the paths, without a leading `./`; none when `patch` is neither a string nor a list of strings, or names a path outside the package.
 */
export function patchFiles(bundle: unknown): string[] {
  return namedPatchFiles(bundle).filter(file => file !== '' && !file.startsWith('/') && !file.split('/').includes('..'))
}

/** One row a patch inserts: its id and the module it names. */
export interface PatchRow {
  readonly id?: string
  readonly name: string
}

/** What a bundle's patch files do: the rows they insert (group members included) and the ids of the rows they change without inserting. */
export interface PatchFacts {
  readonly rows: PatchRow[]
  readonly overrides: string[]
}

/**
 * Read patch files without loading them.
 * @param texts - each patch file's text.
 * @returns the rows and overrides; a file that does not parse, or is not a list, adds nothing.
 */
export function patchFacts(texts: Iterable<string>): PatchFacts {
  const rows: PatchRow[] = []
  const overrides: string[] = []
  const visit = (entry: unknown): void => {
    if (typeof entry !== 'object' || entry === null) return
    const { id, name, group, config } = entry as { id?: unknown; name?: unknown; group?: unknown; config?: unknown }
    if (typeof name === 'string') rows.push({ ...typeof id === 'string' ? { id } : {}, name })
    // A group row carries its members as its config, as app-boot's `anchorInsertedPluginNames` walks them.
    if (group === true && Array.isArray(config)) for (const child of config) visit(child)
  }
  for (const text of texts) {
    let patches: unknown
    try { patches = parseEntryYaml(text) } catch { continue }
    if (!Array.isArray(patches)) continue
    for (const patch of patches as { id?: unknown; insert?: unknown }[]) {
      if (Array.isArray(patch?.insert)) for (const entry of patch.insert) visit(entry)
      else if (typeof patch?.id === 'string') overrides.push(patch.id)
    }
  }
  return { rows, overrides }
}
