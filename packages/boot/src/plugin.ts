// Derived from deepseek-ai/deepseek-harness@4b399c3 (MIT), apps/cli/src/plugin.ts
// Ported: the bundle-list edit of plugin-manager's reconcile() and anchorPathSpec(); no version exemptions, run records or rollback; pnpm runs only in a profile that owns its node_modules.
import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, readFileSync, readlinkSync, renameSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import lockfile from 'proper-lockfile'
import { MANIFEST_KEY, type PackageJson } from './manifest.ts'
import {
  composeEntries,
  ensureProfile,
  loadProfile,
  ProfileError,
  resolveBundle,
  resolveProfile,
  type ProfileLocation,
} from './profile.ts'

export const PLUGIN_USAGE = 'usage: agency plugin --profile <name|dir> [ls | add <spec>... | remove <spec>...]'

/** How long `agency plugin` waits for another one editing the same profile. */
const LOCK_WAIT = { retries: 30, minTimeout: 100, maxTimeout: 1000 }

/** The exit code of `remove` for a bundle the profile does not list: hc's not_found, as the other verbs. */
const EXIT_NOT_FOUND = 3

/** What `agency plugin` needs from its caller. */
export interface PluginInstallation {
  /** The CLI package's package.json: bundle names resolve from its scope after the profile's own. */
  anchor: string
  /** The CLI installation's `node_modules`, which a new named profile links to. */
  nodeModules: string
  binName: string
}

/** Where `agency plugin` writes; injectable for specs. */
export interface PluginIo {
  out: (line: string) => void
  err: (line: string) => void
  cwd: string
  /** Runs pnpm in the profile directory; returns its exit code (null when it did not start). */
  pnpm: (args: readonly string[], cwd: string) => number | null
}

function defaultPnpm(args: readonly string[], cwd: string): number | null {
  const result = spawnSync('pnpm', [...args], {
    cwd,
    stdio: 'inherit',
    // pnpm must not swap itself for another version from the network (cordis-node24 G14).
    env: { ...process.env, npm_config_manage_package_manager_versions: 'false' },
  })
  if (result.error !== undefined) {
    process.stderr.write(`pnpm did not start: ${result.error.message}\n`)
    return null
  }
  return result.status
}

export const processPluginIo = (): PluginIo => ({
  out: line => { process.stdout.write(`${line}\n`) },
  err: line => { process.stderr.write(`${line}\n`) },
  cwd: process.cwd(),
  pnpm: defaultPnpm,
})

/** A command-line mistake: printed with the usage, exit 2. */
class PluginUsage extends Error {}

/** A refusal with its exit code; nothing was written. */
class PluginRefusal extends Error {
  constructor(message: string, readonly code = 1) {
    super(message)
  }
}

/** A directory spec names a local bundle; anything with a protocol or a version is pnpm's. */
const PATH_SPEC = /^(?:\.{1,2}(?:[/\\]|$)|[/\\]|~[/\\])/
const NAME_SPEC = /^(?:@[A-Za-z0-9._~-]+\/)?[A-Za-z0-9._~-]+$/

/** `file:./x` and `link:../x` from the caller's directory, as pnpm would read them from the profile's (DSH anchorPathSpec). */
function anchorPathSpec(spec: string, cwd: string): string {
  const match = /^(?<prefix>(?:file|link):)?(?<path>\.{1,2}(?:[/\\].*)?)$/.exec(spec)
  if (match?.groups?.['path'] === undefined) return spec
  return `${match.groups['prefix'] ?? ''}${resolve(cwd, match.groups['path'])}`
}

function expandHome(spec: string): string {
  return spec.startsWith('~/') || spec.startsWith('~\\') ? join(process.env['HOME'] ?? '', spec.slice(2)) : spec
}

/** A profile's package.json as `agency plugin` reads and rewrites it: every field is kept. */
type ManifestDoc = PackageJson & { dependencies?: Record<string, string>; [field: string]: unknown }

function readManifest(dir: string): ManifestDoc {
  const file = join(dir, 'package.json')
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as ManifestDoc
  } catch (error) {
    throw new ProfileError(`${file}: ${(error as Error).message}`, { cause: error })
  }
}

function bundlesOf(manifest: PackageJson): string[] {
  const bundles = manifest[MANIFEST_KEY]?.profile?.bundles
  if (bundles === undefined) return []
  if (!Array.isArray(bundles) || !bundles.every(item => typeof item === 'string')) {
    throw new ProfileError(`${MANIFEST_KEY}.profile.bundles must be a list of strings`)
  }
  return [...bundles]
}

/** Write package.json with a new bundle list, keeping every other field, by rename (a watcher never reads half). */
function writeBundles(dir: string, bundles: readonly string[]): void {
  const manifest = readManifest(dir)
  const agency = (manifest[MANIFEST_KEY] ?? {}) as Record<string, unknown>
  manifest[MANIFEST_KEY] = { ...agency, profile: { ...(agency['profile'] as object | undefined), bundles: [...bundles] } }
  const file = join(dir, 'package.json')
  const temp = `${file}.agency-plugin-${process.pid}`
  writeFileSync(temp, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 })
  renameSync(temp, file)
}

/** Whether a bundle package declares `agency.bundle` (its package.json, already resolved). */
function declaresBundle(manifestPath: string): boolean {
  try {
    const declared = (JSON.parse(readFileSync(manifestPath, 'utf8')) as PackageJson)[MANIFEST_KEY]?.bundle
    return declared?.patch !== undefined
  } catch {
    return false
  }
}

/**
 * A profile whose `node_modules` is its own directory. A profile `agency serve` prepared links `node_modules` to the
 * CLI installation's: pnpm there would rewrite the installation a running floor loads its rows from.
 */
function ownsModules(dir: string): { owns: boolean; link?: string } {
  try {
    const stat = lstatSync(join(dir, 'node_modules'))
    if (stat.isSymbolicLink()) return { owns: false, link: readlinkSync(join(dir, 'node_modules')) }
    return { owns: stat.isDirectory() }
  } catch {
    return { owns: false }
  }
}

/** The bundle entry a spec stands for, when it needs no install: a bundle directory, or a bundle already resolvable. */
function localBundle(spec: string, location: ProfileLocation, installation: PluginInstallation, cwd: string): { entry: string; matches: (entry: string) => boolean } | undefined {
  if (PATH_SPEC.test(spec)) {
    const dir = resolve(cwd, expandHome(spec))
    const manifest = join(dir, 'package.json')
    if (!existsSync(manifest)) throw new PluginRefusal(`${spec}: no package.json at ${manifest}`)
    if (!declaresBundle(manifest)) throw new PluginRefusal(`${spec}: ${manifest} declares no ${MANIFEST_KEY}.bundle.patch; it is not a bundle`)
    return { entry: dir, matches: entry => (entry.startsWith('.') || entry.startsWith('/')) && resolve(location.dir, entry) === dir }
  }
  if (!NAME_SPEC.test(spec)) return undefined
  let manifest: string
  try {
    manifest = resolveBundle(spec, location.dir, installation.anchor)
  } catch {
    return undefined
  }
  if (!declaresBundle(manifest)) {
    throw new PluginRefusal(`${spec} is installed (${manifest}) but declares no ${MANIFEST_KEY}.bundle.patch: a plain package, not a profile layer`)
  }
  return { entry: spec, matches: entry => entry === spec }
}

function rowIds(location: ProfileLocation, installation: PluginInstallation, bundles: readonly string[], warn: (line: string) => void): string[] {
  const profile = loadProfile(location, { installAnchor: installation.anchor, bundles })
  return composeEntries(profile.layers, warn).map(row => String(row.id))
}

/**
 * Check a new bundle list by composing it, then write it. The serving floor's profile watch sees the manifest change
 * and recomposes; a floor started with `--no-watch` takes SIGHUP, and `agency serve` reads it at its next start.
 * @throws {PluginRefusal} when the new list does not compose; the manifest is left as it was.
 */
function commit(location: ProfileLocation, installation: PluginInstallation, before: readonly string[], after: readonly string[], io: PluginIo): void {
  const warn = (line: string): void => io.err(`${installation.binName} plugin: warning: ${line}`)
  let rowsBefore: string[] = []
  try {
    rowsBefore = rowIds(location, installation, before, () => {})
  } catch {
    // The current list may already be broken (a removed package); the new one is what must compose.
  }
  let rowsAfter: string[]
  try {
    rowsAfter = rowIds(location, installation, after, warn)
  } catch (error) {
    if (!(error instanceof ProfileError)) throw error
    throw new PluginRefusal(`the new bundle list does not compose, so it was not written: ${error.message}`)
  }
  writeBundles(location.dir, after)
  const added = rowsAfter.filter(id => !rowsBefore.includes(id))
  const removed = rowsBefore.filter(id => !rowsAfter.includes(id))
  io.out(`profile ${location.name}: bundles ${after.length === 0 ? '(none)' : after.join(', ')}`)
  if (added.length > 0) io.out(`rows added: ${added.join(', ')}`)
  if (removed.length > 0) io.out(`rows removed: ${removed.join(', ')}`)
  io.out('a floor serving this profile recomposes on its own (profile watch); agency serve reads it at its next start')
}

function add(specs: readonly string[], location: ProfileLocation, installation: PluginInstallation, io: PluginIo): void {
  const before = bundlesOf(readManifest(location.dir))
  const after = [...before]
  const toInstall: string[] = []
  for (const spec of specs) {
    const local = localBundle(spec, location, installation, io.cwd)
    if (local === undefined) {
      toInstall.push(anchorPathSpec(spec, io.cwd))
    } else if (after.some(local.matches)) {
      io.err(`${installation.binName} plugin: ${spec} is already listed`)
    } else {
      after.push(local.entry)
    }
  }
  if (toInstall.length > 0) {
    const modules = ownsModules(location.dir)
    if (!modules.owns) {
      throw new PluginRefusal(`${toInstall.join(', ')}: not installed where profile ${location.name} resolves bundles, and pnpm runs only in a profile that owns its node_modules`
        + (modules.link === undefined ? '' : ` (this one links to the installation's, ${modules.link}, which a running floor loads its rows from)`)
        + '. Give a bundle directory, or a bundle the installation has (packages/cli dependencies).')
    }
    const dependencies = Object.keys(readManifest(location.dir).dependencies ?? {})
    const code = io.pnpm(['add', ...toInstall], location.dir)
    if (code !== 0) throw new PluginRefusal(`pnpm add ${toInstall.join(' ')} failed (exit ${String(code)}) in ${location.dir}; the bundle list is unchanged`)
    // DSH plugin-manager reconcile(): each new dependency that declares a bundle joins the list, in install order.
    for (const name of Object.keys(readManifest(location.dir).dependencies ?? {})) {
      if (dependencies.includes(name) || after.includes(name)) continue
      let manifest: string | undefined
      try {
        manifest = resolveBundle(name, location.dir, installation.anchor)
      } catch {
        manifest = undefined
      }
      if (manifest !== undefined && declaresBundle(manifest)) after.push(name)
      else io.err(`${installation.binName} plugin: warning: ${name} declares no ${MANIFEST_KEY}.bundle; installed as a plain dependency, not a profile layer`)
    }
  }
  if (after.length === before.length) {
    io.out(`profile ${location.name}: bundles unchanged (${before.join(', ') || 'none'})`)
    return
  }
  commit(location, installation, before, after, io)
}

function remove(specs: readonly string[], location: ProfileLocation, installation: PluginInstallation, io: PluginIo): void {
  const manifest = readManifest(location.dir)
  const before = bundlesOf(manifest)
  let after = [...before]
  const uninstall: string[] = []
  for (const spec of specs) {
    const dir = PATH_SPEC.test(spec) ? resolve(io.cwd, expandHome(spec)) : undefined
    const matches = (entry: string): boolean => dir === undefined
      ? entry === spec
      : (entry.startsWith('.') || entry.startsWith('/')) && resolve(location.dir, entry) === dir
    if (!after.some(matches)) throw new PluginRefusal(`profile ${location.name} lists no bundle ${spec} (bundles: ${before.join(', ') || 'none'})`, EXIT_NOT_FOUND)
    after = after.filter(entry => !matches(entry))
    if (dir === undefined && manifest.dependencies?.[spec] !== undefined) uninstall.push(spec)
  }
  // The list goes first, so the serving floor drops the rows before pnpm removes their package.
  commit(location, installation, before, after, io)
  if (uninstall.length > 0 && ownsModules(location.dir).owns) {
    const code = io.pnpm(['remove', ...uninstall], location.dir)
    if (code !== 0) io.err(`${installation.binName} plugin: warning: pnpm remove ${uninstall.join(' ')} failed (exit ${String(code)}); the bundles are off the list, the packages stay installed`)
  }
}

function list(location: ProfileLocation, installation: PluginInstallation, io: PluginIo): void {
  const bundles = bundlesOf(readManifest(location.dir))
  io.out(`profile ${location.name} (${location.dir})`)
  for (const bundle of bundles) io.out(`  ${bundle}`)
  if (bundles.length === 0) io.out('  (no bundles)')
  io.out(`rows: ${rowIds(location, installation, bundles, line => io.err(`${installation.binName} plugin: warning: ${line}`)).join(' ') || '(none)'}`)
}

/**
 * `agency plugin --profile <p> [ls] | add <spec>... | remove <spec>...`: edit a profile's `agency.profile.bundles`.
 * - A spec is a bundle directory (`./x`, `../x`, `/x`, `~/x`), or a bundle package name the profile or the
 *   installation already resolves (`@factory-floor/bundle-chat`): the list is edited, nothing is installed.
 * - Any other spec (`name@version`, `file:`, `git+…`, a name nothing resolves) is `pnpm add` in the profile
 *   directory, then each new dependency that declares `agency.bundle` joins the list. Only in a profile that owns its
 *   `node_modules`; a profile `agency serve` prepared links the installation's, and that is refused.
 * - The new list is composed before it is written; a list that does not compose is refused and nothing changes.
 * - A named profile that does not exist is created as `agency serve` would; a directory must already be a profile.
 * - Concurrent runs on one profile are serialised by a lock on its package.json.
 * @returns the exit code: 0, 1 (refused or failed), 2 (usage), 3 (`remove` of a bundle the profile does not list).
 */
export async function runPlugin(argv: readonly string[], installation: PluginInstallation, io: PluginIo = processPluginIo()): Promise<number> {
  const { binName } = installation
  let command: string
  let specs: string[]
  let location: ProfileLocation
  try {
    let parsed
    try {
      parsed = parseArgs({ args: [...argv], options: { profile: { type: 'string' }, help: { type: 'boolean', short: 'h' } }, strict: true, allowPositionals: true })
    } catch (error) {
      throw new PluginUsage((error as Error).message)
    }
    if (parsed.values.help === true) {
      io.out(PLUGIN_USAGE)
      return 0
    }
    ;[command = 'ls', ...specs] = parsed.positionals
    if (parsed.values.profile === undefined || parsed.values.profile === '') throw new PluginUsage('--profile is required')
    if (command !== 'ls' && command !== 'add' && command !== 'remove') throw new PluginUsage(`unknown subcommand ${JSON.stringify(command)}`)
    if (command === 'ls' && specs.length > 0) throw new PluginUsage('ls takes no spec')
    if (command !== 'ls' && specs.length === 0) throw new PluginUsage(`${command} needs at least one spec`)
    location = resolveProfile(parsed.values.profile)
  } catch (error) {
    if (error instanceof PluginUsage) {
      io.err(`${binName} plugin: ${error.message}\n${PLUGIN_USAGE}`)
      return 2
    }
    if (error instanceof ProfileError) {
      io.err(`${binName} plugin: ${error.message}`)
      return 1
    }
    throw error
  }
  try {
    if (!existsSync(join(location.dir, 'package.json'))) {
      // `add` creates a named profile as `agency serve` would; reading or removing never creates one, nor does a typo'd directory.
      if (!location.named || command !== 'add') throw new ProfileError(`profile ${location.named ? location.name : location.dir}: no package.json in ${location.dir}`)
      ensureProfile(location.dir, { nodeModules: installation.nodeModules })
      io.err(`${binName} plugin: created profile ${location.name} at ${location.dir}`)
    }
    if (command === 'ls') {
      list(location, installation, io)
      return 0
    }
    const release = await lockfile.lock(join(location.dir, 'package.json'), { retries: LOCK_WAIT, stale: 30_000 })
    try {
      if (command === 'add') add(specs, location, installation, io)
      else remove(specs, location, installation, io)
    } finally {
      await release()
    }
    return 0
  } catch (error) {
    if (error instanceof PluginRefusal) {
      io.err(`${binName} plugin: ${error.message}`)
      return error.code
    }
    if (error instanceof ProfileError || (error as NodeJS.ErrnoException).code !== undefined) {
      io.err(`${binName} plugin: ${(error as Error).message}`)
      return 1
    }
    throw error
  }
}
