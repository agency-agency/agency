// Derived from deepseek-ai/deepseek-harness@4b399c3 (MIT), packages/boot/app-boot/src/profile.ts
// Ported and reduced: no runtime resolution, compatibility gate or home layer; root template from apps/cli/src/profile-boot.ts; rows need ids.
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { format } from 'node:util'
import { writeFileAtomic } from '@agency/atomic-write'
import { applyEntryPatches, entryListSchema, type PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import type { EntryOptions } from '@deepseek-ai/cordis-plugin-loader'
import yaml from 'js-yaml'
import { MANIFEST_KEY, type PackageJson } from './manifest.ts'

/** Directory under the floor home that holds every named profile. */
export const PROFILES_DIR = 'profiles'
/** The root config inside a profile directory: always the empty template below. */
export const PROFILE_ROOT_FILENAME = 'cordis.yml'
/** The profile's own patch layer, applied after every bundle layer. */
export const PROFILE_PATCH_FILENAME = 'cordis.patch.yml'

/**
 * The empty root every profile tree patches over. It is rewritten on every boot: the Loader can write runtime
 * changes back into a file-owned tree, and composed rows baked into the root would be inserted twice next boot.
 */
export const PROFILE_ROOT_CONFIG = `# agency profile root: an empty entry list. The tree is composed as patches:
# each bundle in package.json's agency.profile.bundles, then cordis.patch.yml, then any
# --patch overlays. Edit cordis.patch.yml, not this file.
[]
`

/** The profile's own layer as `ensureProfile` first writes it. */
export const PROFILE_PATCH_TEMPLATE = `# The profile's own patch layer, applied after the bundles and before any --patch overlay.
# A patch is a list item: \`- insert: [rows]\`, or \`- id: <row>\` with the keys to override
# (config replaces the row's whole config). An empty layer is \`[]\`.
[]
`

/**
 * The bundles a profile created by `ensureProfile` lists, in application order: the core's rows (logger, timer, the command
 * table and its socket, storage, agencies, inventory), then the floor's, then the headless chat (its page row is off). No web
 * or UI bundle: a profile that wants the panel lists `@factory-floor/bundle-web` itself.
 */
export const DEFAULT_BUNDLES: readonly string[] = ['@agency/bundle-core', '@factory-floor/bundle-base', '@factory-floor/bundle-chat']

/** A profile or layer that cannot be read. The launcher prints the message and exits 1. */
export class ProfileError extends Error {
  override name = 'ProfileError'
}

/** One patch layer: a bundle file, the profile's own file, or a `--patch` overlay. */
export interface Layer {
  /** `bundle <package>`, `profile` or `overlay`. */
  source: string
  /** Absolute path of the patch file. */
  file: string
  patches: PatchOptions[]
}

/** A loaded profile: its locations, its layers in application order and the rows its bundles require. */
export interface Profile {
  name: string
  dir: string
  rootPath: string
  patchPath: string
  /** The bundle names as `agency.profile.bundles` lists them. */
  bundles: string[]
  /** Bundle layers, then the profile layer, then the overlays. */
  layers: Layer[]
  /** Absolute overlay paths, in argv order. */
  overlayPaths: string[]
  /** Required row ids: every bundle's `agency.bundle.required`, in bundle order, without duplicates. */
  required: string[]
}

/** Where a `--profile` argument points. */
export interface ProfileLocation {
  name: string
  dir: string
  /** True for a bare name under the floor home, which `agency serve` creates when missing. */
  named: boolean
}

/** The floor home: `$AGENCY_FLOOR_HOME`, else `~/.local/state/agency-floor`. */
export function floorHome(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env['AGENCY_FLOOR_HOME']
  if (configured !== undefined && configured !== '') {
    if (!isAbsolute(configured)) throw new ProfileError(`AGENCY_FLOOR_HOME must be an absolute path, got ${JSON.stringify(configured)}`)
    return configured
  }
  return join(homedir(), '.local', 'state', 'agency-floor')
}

const PROFILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

/**
 * Resolve `--profile`: a bare name is `<home>/profiles/<name>`; anything with a `/` (or `.`, `..`) is a directory.
 * @throws {ProfileError} for a bare name outside `[A-Za-z0-9._-]`.
 */
export function resolveProfile(spec: string, home: string = floorHome()): ProfileLocation {
  if (spec.includes('/') || spec === '.' || spec === '..') {
    const dir = resolve(spec)
    return { name: basename(dir), dir, named: false }
  }
  if (!PROFILE_NAME.test(spec)) {
    throw new ProfileError(`profile name ${JSON.stringify(spec)} must match ${PROFILE_NAME.source} (or give a directory path)`)
  }
  return { name: spec, dir: join(home, PROFILES_DIR, spec), named: true }
}

function readJson(file: string): PackageJson {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    throw new ProfileError(`cannot read ${file}: ${(error as Error).message}`, { cause: error })
  }
  try {
    return JSON.parse(text) as PackageJson
  } catch (error) {
    throw new ProfileError(`${file}: ${(error as Error).message}`, { cause: error })
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Every inserted row needs a stable string id without `:` (the Loader's path separator, cordis-node24 G2), or
 * an edit elsewhere in the file remounts it. Rows nested in a `cordis:group` row's config are checked too.
 */
function checkRows(rows: unknown, file: string, where: string): void {
  if (!Array.isArray(rows)) throw new ProfileError(`${file}: ${where}: insert must be a list of rows`)
  for (const row of rows) {
    if (!isRecord(row)) throw new ProfileError(`${file}: ${where}: a row must be a mapping`)
    const id = row['id']
    if (typeof id !== 'string' || id === '') {
      throw new ProfileError(`${file}: ${where}: row ${JSON.stringify(row['name'] ?? '(no name)')} has no id; every row needs a stable id`)
    }
    if (id.includes(':')) throw new ProfileError(`${file}: ${where}: row id ${JSON.stringify(id)} contains ':', which the Loader uses as its path separator`)
    if (typeof row['name'] !== 'string' || row['name'] === '') throw new ProfileError(`${file}: ${where}: row ${JSON.stringify(id)} has no name`)
    if (isGroupRow(row)) checkRows(row['config'], file, `group ${id}`)
  }
}

function isGroupRow(row: Record<string, unknown>): row is Record<string, unknown> & { config: unknown[] } {
  return (row['group'] === true || row['name'] === 'cordis:group') && Array.isArray(row['config'])
}

/**
 * A row named by a file path (`./x.ts`, `../x.ts`, `/abs/x.ts`) loads from beside the patch file that inserts it,
 * not from the profile directory (DSH anchorInsertedPluginNames). Package names and `cordis:` builtins stay as
 * written.
 */
function anchorRowNames(rows: Record<string, unknown>[], file: string): void {
  const base = dirname(file)
  for (const row of rows) {
    const name = row['name']
    if (typeof name === 'string' && (isAbsolute(name) || name.startsWith('./') || name.startsWith('../'))) {
      row['name'] = pathToFileURL(resolve(base, name)).href
    }
    if (isGroupRow(row)) anchorRowNames(row['config'] as Record<string, unknown>[], file)
  }
}

/**
 * Parse one patch file with the Include's own YAML dialect (JSON schema plus `!!js`). include 1.1.0 exports
 * `entryListSchema` but no `parseEntryYaml` (cordis-node24 T3). Inserted rows named by a path are anchored beside
 * the file.
 * @throws {ProfileError} when the file is unreadable, is not a YAML list (an empty layer is `[]`), or inserts a
 * row without a usable id.
 */
export function readPatchFile(file: string): PatchOptions[] {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    throw new ProfileError(`cannot read patch file ${file}: ${(error as Error).message}`, { cause: error })
  }
  let data: unknown
  try {
    data = yaml.load(text, { schema: entryListSchema, filename: file })
  } catch (error) {
    throw new ProfileError(`${file}: ${(error as Error).message}`, { cause: error })
  }
  if (!Array.isArray(data)) throw new ProfileError(`${file}: a patch file must be a YAML list (write [] for an empty layer)`)
  data.forEach((patch: unknown, index) => {
    if (!isRecord(patch)) throw new ProfileError(`${file}: patch ${index + 1} must be a mapping`)
    if (patch['insert'] === undefined) return
    checkRows(patch['insert'], file, `patch ${index + 1}`)
    anchorRowNames(patch['insert'] as Record<string, unknown>[], resolve(file))
  })
  return data as PatchOptions[]
}

/**
 * Resolve a bundle to its package.json: a path relative to the profile, else the profile scope, else the CLI's.
 * @throws {ProfileError} when it resolves nowhere.
 */
export function resolveBundle(bundle: string, profileDir: string, installAnchor: string): string {
  if (bundle.startsWith('.') || bundle.startsWith('/')) {
    const manifest = join(resolve(profileDir, bundle), 'package.json')
    if (!existsSync(manifest)) throw new ProfileError(`bundle ${JSON.stringify(bundle)}: no package.json at ${manifest}`)
    return manifest
  }
  const errors: string[] = []
  for (const anchor of [join(profileDir, 'package.json'), installAnchor]) {
    try {
      return createRequire(anchor).resolve(`${bundle}/package.json`)
    } catch (error) {
      errors.push(`from ${dirname(anchor)}: ${(error as NodeJS.ErrnoException).code ?? (error as Error).message}`)
    }
  }
  throw new ProfileError(`bundle ${JSON.stringify(bundle)} cannot be resolved (${errors.join('; ')}); a bundle must export ./package.json`)
}

function stringList(value: unknown, what: string): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || !value.every(item => typeof item === 'string')) throw new ProfileError(`${what} must be a list of strings`)
  return value
}

/** Options for {@link loadProfile}. */
export interface LoadProfileOptions {
  /** `--patch` overlay files, in argv order (relative paths resolve against the working directory). */
  overlays?: readonly string[]
  /** The CLI installation's package.json: the second scope bundle names resolve from. */
  installAnchor: string
  /** Compose this bundle list instead of the manifest's (`agency plugin` checks a change before it writes it). */
  bundles?: readonly string[]
}

/**
 * Read a profile directory and every layer it composes: each bundle's patch files in `agency.profile.bundles`
 * order, then the profile's `cordis.patch.yml` (an absent file is an empty layer), then the overlays.
 * @throws {ProfileError} for a missing or malformed manifest, an unresolvable bundle, a bundle without
 * `agency.bundle.patch`, or an unreadable or malformed layer. A broken layer is never skipped.
 */
export function loadProfile(location: Pick<ProfileLocation, 'name' | 'dir'>, options: LoadProfileOptions): Profile {
  const { name, dir } = location
  const manifestPath = join(dir, 'package.json')
  if (!existsSync(manifestPath)) throw new ProfileError(`profile ${JSON.stringify(name)}: no package.json in ${dir}`)
  const manifest = readJson(manifestPath)
  const profile = manifest[MANIFEST_KEY]?.profile
  if (profile !== undefined && !isRecord(profile)) throw new ProfileError(`${manifestPath}: ${MANIFEST_KEY}.profile must be an object`)
  const bundles = options.bundles !== undefined ? [...options.bundles] : stringList(profile?.bundles, `${manifestPath}: ${MANIFEST_KEY}.profile.bundles`)
  const layers: Layer[] = []
  const required: string[] = []
  for (const bundle of bundles) {
    const bundleManifestPath = resolveBundle(bundle, dir, options.installAnchor)
    const declared = readJson(bundleManifestPath)[MANIFEST_KEY]?.bundle
    if (!isRecord(declared) || declared.patch === undefined) {
      throw new ProfileError(`bundle ${JSON.stringify(bundle)} (${bundleManifestPath}) declares no ${MANIFEST_KEY}.bundle.patch`)
    }
    const files = typeof declared.patch === 'string' ? [declared.patch] : stringList(declared.patch, `${bundleManifestPath}: ${MANIFEST_KEY}.bundle.patch`)
    for (const file of files) {
      const path = resolve(dirname(bundleManifestPath), file)
      layers.push({ source: `bundle ${bundle}`, file: path, patches: readPatchFile(path) })
    }
    for (const id of stringList(declared.required, `${bundleManifestPath}: ${MANIFEST_KEY}.bundle.required`)) {
      if (!required.includes(id)) required.push(id)
    }
  }
  const patchPath = join(dir, PROFILE_PATCH_FILENAME)
  layers.push({ source: 'profile', file: patchPath, patches: existsSync(patchPath) ? readPatchFile(patchPath) : [] })
  const overlayPaths = (options.overlays ?? []).map(file => resolve(file))
  for (const file of overlayPaths) layers.push({ source: 'overlay', file, patches: readPatchFile(file) })
  return { name, dir, rootPath: join(dir, PROFILE_ROOT_FILENAME), patchPath, bundles, layers, overlayPaths, required }
}

/** The flat patch list the root Include receives, in layer order. */
export function layerPatches(layers: readonly Layer[]): PatchOptions[] {
  return layers.flatMap(layer => layer.patches)
}

/**
 * Render an include patch warning (`%C` is the Cordis logger's highlight format) as plain text.
 * @returns the warning line.
 */
export function formatPatchWarning(template: string, ...args: unknown[]): string {
  return format(template.replaceAll('%C', '%s'), ...args)
}

/**
 * The composed tree, as the root Include builds it: the layers applied in order over the empty root.
 * include 1.1.0's `applyEntryPatches` returns the rows themselves (cordis-node24 G3).
 * @param warn - receives each patch warning (a missing id, a name mismatch) as one plain line.
 * @returns the composed rows.
 */
export function composeEntries(layers: readonly Layer[], warn: (line: string) => void = () => {}): EntryOptions[] {
  return applyEntryPatches([], structuredClone(layerPatches(layers)), (template, ...args) => warn(formatPatchWarning(template, ...args)))
}

/** Options for {@link ensureProfile}. */
export interface EnsureProfileOptions {
  /** Bundles a new profile lists; ignored when the profile already has a package.json. */
  bundles?: readonly string[]
  /** The CLI installation's `node_modules`, which the profile's `node_modules` links to. */
  nodeModules: string
}

/**
 * Create a profile that does not exist yet (package.json with the bundle list, an empty `cordis.patch.yml`),
 * then prepare it for a boot ({@link prepareProfileDir}). An existing package.json or patch file is kept.
 * @returns whether a new package.json was written.
 */
export async function ensureProfile(dir: string, options: EnsureProfileOptions): Promise<boolean> {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const manifestPath = join(dir, 'package.json')
  let created = false
  if (!existsSync(manifestPath)) {
    const manifest = { private: true, type: 'module', [MANIFEST_KEY]: { profile: { bundles: [...(options.bundles ?? DEFAULT_BUNDLES)] } } }
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
    created = true
  }
  const patchPath = join(dir, PROFILE_PATCH_FILENAME)
  if (!existsSync(patchPath)) await writeFileAtomic(patchPath, PROFILE_PATCH_TEMPLATE, { mode: 0o600 })
  await prepareProfileDir(dir, options.nodeModules)
  return created
}

/**
 * Make a profile directory bootable: rewrite the empty root `cordis.yml`, and point `node_modules` at the CLI
 * installation's, so row and bundle names resolve from the profile's own scope (the communications launcher's
 * shape). A real `node_modules` directory (a profile with its own installs) is left alone.
 */
export async function prepareProfileDir(dir: string, nodeModules: string): Promise<void> {
  await writeFileAtomic(join(dir, PROFILE_ROOT_FILENAME), PROFILE_ROOT_CONFIG, { mode: 0o600 })
  const link = join(dir, 'node_modules')
  let stat
  try {
    stat = lstatSync(link)
  } catch {
    stat = undefined
  }
  if (stat?.isSymbolicLink()) {
    if (readlinkSync(link) === nodeModules) return
    unlinkSync(link)
  } else if (stat !== undefined) {
    return
  }
  symlinkSync(nodeModules, link, 'dir')
}
