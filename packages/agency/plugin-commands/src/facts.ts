// Donors: deepseek-ai/deepseek-harness@841f76d3 packages/client/ui-plugin-market/src/client/presentation.ts (`sourceFacts`, 92-105: `package` and `registry` for npm; `repository`, `commit` and `directory` for Git) and packages/boot/plugin-manager/src/index.ts (`inspect`, 538-587: what a spec names, read before installing, from the registry for a name and only the form for a Git spec or a tarball; `askRegistries`, the `pnpm view` of a spec in the profile, with ANSI codes removed and an array read by its last entry); packages/agency/repo-facts (`resolveRef`, `readAt`, `manifestFacts`) for a Git spec; Orca src/cli/specs/plugin-install.ts ("Plugins not from Orca's official catalog also show their publisher (the repository owner) and source repository"; the publisher is never the manifest's text).
// Changed: no donor reads a Git package before pnpm fetches it; this resolves the ref to a commit, reads package.json and the patch files it names at that commit without running anything, and for a package with no `prepare` script the files its entry points name (repo-facts' `packageEntries`), since nothing would build one that is not there, and reads a registry package's manifest fields and `dist.integrity` through `pnpm view` after the plugin manager's own inspection, its spec then pinned to the version read (DSH installs its own registry targets as `name@version`, saved exact), and the target of a registry copy's update the same way without the inspection, which refuses a name the profile has. A tarball is known only by its file name until pnpm installs it. A refusal's words that come from a repository, a registry or pnpm are written through repo-facts' `printable`.
import { basename } from 'node:path'
import { manifestFacts, missingEntries, packageEntries, printable, readAt, RepoFactsError, resolveRef, type ManifestFacts, type PackageEntry, type RefKind, type ScriptFacts } from '@agency-agency/repo-facts'
import { pinnedGitOrigin, type ManagementError, type PluginManager, type Registry } from '@agency-agency/plugin-manager'
import { dshPackages, namedPatchFiles, patchFacts, patchFiles, type DshPackage, type PatchRow } from './dsh.ts'

/** What is known of the package an install or update would bring, read without running any of its code. */
export interface Facts {
  /** How the package is fetched. */
  readonly kind: 'git' | 'registry' | 'tarball'
  /** The spec the plugin manager is given: a Git spec pinned to the commit, a registry spec pinned to the version read (`name@version`), or the tarball. */
  readonly spec: string
  readonly name?: string
  readonly version?: string
  readonly description?: string
  /** Git: the address Git reads the repository from. Registry: the repository the package's manifest declares. */
  readonly repository?: string
  /** Git: the owner of the repository, derived from its address, never read from the manifest. */
  readonly publisher?: string
  /** Git: the full commit. */
  readonly commit?: string
  /** Git: the tag or branch the commit was read from, or the commit itself. */
  readonly ref?: string
  readonly refKind?: RefKind
  /** Registry: the registry that answered; null for the one pnpm's own configuration names. */
  readonly registry?: Registry
  /** Registry: the integrity of the version's tarball, as the registry gives it (`dist.integrity`); absent when it gives none. */
  readonly integrity?: string
  /** Tarball: its file name. */
  readonly file?: string
  /** Whether the package declares `agency.bundle`; null for a tarball, whose manifest is read only when pnpm installs it. */
  readonly bundle: boolean | null
  /** The rows its patch inserts. */
  readonly rows?: PatchRow[]
  /** The ids of the rows its patch changes without inserting them. */
  readonly overrides?: string[]
  /** Git: the patch files its bundle names that are not files in the package at the commit (missing, a link, or outside it); their rows are not in `rows`. */
  readonly unreadPatches?: string[]
  readonly engines?: Readonly<Record<string, string>>
  readonly peers?: Readonly<Record<string, string>>
  /** The scripts pnpm could ask to run: `preinstall`, `install` and `postinstall`, and `prepare` of a Git package. */
  readonly scripts?: ScriptFacts
  readonly license?: string
  readonly author?: string
  /** Present for a package that declares `dsh.bundle` and no `agency.bundle`: the DSH packages it names. */
  readonly dsh?: DshPackage[]
  /**
   * Git, for a package with no `prepare` script: the entry points its package.json names (`main`, `exports`) none of whose
   * files is in the repository at the commit, so nothing would build them; present only when there is one.
   */
  readonly unbuilt?: PackageEntry[]
}

/** A refusal made before the plugin manager is called, with the manager's own error codes. */
export class Refusal extends Error {
  constructor(readonly error: ManagementError & Record<string, unknown>, readonly failedAt?: 'registry' | 'spec-host') {
    super(error.diagnostic ?? error.code)
    this.name = 'Refusal'
  }
}

/** A failed read of a repository, as the refusal the plugin manager would give for it. */
export function refusalOf(error: RepoFactsError): Refusal {
  // A message can quote the repository: JSON.parse quotes the start of a package.json it cannot read.
  return error.code === 'git-failed'
    ? new Refusal({ code: 'operation-error', diagnostic: printable(error.message) }, 'spec-host')
    : new Refusal({ code: 'invalid-spec', diagnostic: printable(error.message) })
}

const decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes)

/** The facts of a manifest that every kind reports. */
function common(facts: ManifestFacts): Pick<Facts, 'name' | 'version' | 'description' | 'engines' | 'peers' | 'license' | 'author'> {
  return {
    ...facts.name === undefined ? {} : { name: facts.name },
    ...facts.version === undefined ? {} : { version: facts.version },
    ...facts.description === undefined ? {} : { description: facts.description },
    engines: facts.engines, peers: facts.peers,
    ...facts.license === undefined ? {} : { license: facts.license },
    ...facts.author === undefined ? {} : { author: facts.author },
  }
}

/** The DSH packages a DSH plugin names: its peers, its dependencies and the rows of its patch. */
function dshOf(facts: ManifestFacts, rows: readonly PatchRow[]): DshPackage[] | undefined {
  if (!facts.dshBundle || facts.agencyBundle) return undefined
  return dshPackages([...Object.keys(facts.peers), ...Object.keys(facts.dependencies), ...rows.map(row => row.name)])
}

/**
 * Read a repository at the commit an address names, without running any of its code.
 * @param address - a repository address, as `parseAddress` of repo-facts reads it.
 * @param ref - a tag, branch or full commit that wins over the address's own; absent, the address's, else the newest version tag, else the default branch.
 * @returns the facts, with `spec` pinned to the commit.
 * @throws {Refusal} when the ref cannot be resolved, the repository cannot be read, or the commit holds no package.json.
 */
export async function gitFacts(address: string, ref?: string): Promise<Facts> {
  try {
    const resolved = await resolveRef(address, ref)
    const first = await readAt(resolved.spec, resolved.commit, ['package.json', 'cordis.patch.yml'])
    const bytes = first.get('package.json')
    if (bytes === undefined) throw new Refusal({ code: 'invalid-spec', diagnostic: `${resolved.url} at commit ${resolved.commit} has no package.json file (a link is not read). Nothing was written.` })
    const facts = manifestFacts(bytes)
    const raw = JSON.parse(decode(bytes)) as Record<string, { bundle?: unknown } | undefined>
    const bundle = facts.agencyBundle ? raw.agency?.bundle : facts.dshBundle ? raw.dsh?.bundle : undefined
    const files = patchFiles(bundle)
    // A package that builds nothing at install runs from what the commit holds: its entry files are read with the patch files.
    const entries = facts.scripts.prepare === undefined ? packageEntries(raw) : []
    const missing = [...new Set([...files, ...entries.flatMap(entry => entry.files)])].filter(file => !first.has(file))
    const more = missing.length === 0 ? new Map<string, Uint8Array | undefined>() : await readAt(resolved.spec, resolved.commit, missing)
    const unbuilt = missingEntries(entries, file => (first.get(file) ?? more.get(file)) !== undefined)
    const patch = patchFacts(files.flatMap((file) => {
      const text = first.get(file) ?? more.get(file)
      return text === undefined ? [] : [decode(text)]
    }))
    // A link is read where it points once installed; a file outside the package is not the package's. Neither is shown as rows.
    const unreadPatches = namedPatchFiles(bundle).filter(file => !files.includes(file) || (first.get(file) ?? more.get(file)) === undefined)
    // The origin is `host/owner/repo#directory`; the publisher is the owner, as Orca derives it.
    const publisher = pinnedGitOrigin(resolved.spec)?.split('/')[1]
    const dsh = dshOf(facts, patch.rows)
    return {
      kind: 'git', spec: resolved.spec, ...common(facts), repository: resolved.url,
      ...publisher === undefined ? {} : { publisher }, commit: resolved.commit, ref: resolved.ref, refKind: resolved.kind,
      bundle: facts.agencyBundle, rows: patch.rows, overrides: patch.overrides, ...unreadPatches.length === 0 ? {} : { unreadPatches },
      scripts: facts.scripts, ...dsh === undefined ? {} : { dsh }, ...unbuilt.length === 0 ? {} : { unbuilt },
    }
  } catch (error) {
    if (error instanceof RepoFactsError) throw refusalOf(error)
    throw error
  }
}

/** `pnpm view <spec> <fields> --json` on one registry: the manifest object it printed. */
export type View = (spec: string, fields: readonly string[], registry: Registry, signal?: AbortSignal) => Promise<Record<string, unknown>>

/** The manifest fields read for a registry package's facts; `dsh` says whether it is a DSH plugin, and `dist` carries the integrity of its tarball. */
export const VIEW_FIELDS = ['name', 'version', 'description', 'agency', 'dsh', 'engines', 'peerDependencies', 'dependencies', 'scripts', 'license', 'repository', 'author', 'dist'] as const

/** The registry package's manifest fields as `manifestFacts` reads a package.json. */
function viewedFacts(viewed: Record<string, unknown>): ManifestFacts {
  return manifestFacts(new TextEncoder().encode(JSON.stringify(viewed)))
}

/** The integrity of the tarball `pnpm view … dist` printed (`dist.integrity`), or undefined when the registry gives none. */
function viewedIntegrity(viewed: Record<string, unknown>): string | undefined {
  const dist = viewed.dist
  const integrity = typeof dist === 'object' && dist !== null ? (dist as { integrity?: unknown }).integrity : undefined
  return typeof integrity === 'string' && integrity !== '' ? integrity : undefined
}

/** What an inspection refusal is as a plugin manager error code. */
function inspectionError(problem: string, said: string): ManagementError {
  const reason = printable(said)
  if (problem === 'invalid-spec' || problem === 'already-installed') return { code: problem, diagnostic: reason }
  if (problem === 'not-a-bundle') return { code: 'not-bundle', diagnostic: reason }
  return { code: 'operation-error', diagnostic: reason }
}

/**
 * Read one version of a registry package through `pnpm view` on one registry, without the plugin manager's inspection, which refuses a
 * name the profile already has: the target of an update of a registry copy.
 * @param view - `pnpm view` in the profile.
 * @param name - the package name.
 * @param version - the exact version.
 * @param registry - the registry asked; null for the one pnpm's own configuration names.
 * @param signal - ends the lookup early.
 * @returns the facts, the spec `name@version`; for a package that declares `dsh.bundle` and no `agency.bundle`, facts with `dsh`.
 * @throws {Refusal} a failed view, in pnpm's words.
 */
export async function registryVersionFacts(view: View, name: string, version: string, registry: Registry, signal?: AbortSignal): Promise<Facts> {
  const spec = `${name}@${version}`
  let viewed
  try { viewed = await view(spec, VIEW_FIELDS, registry, signal) } catch (error) {
    throw new Refusal({ code: 'operation-error', diagnostic: printable((error as Error).message) })
  }
  const facts = viewedFacts(viewed)
  const integrity = viewedIntegrity(viewed)
  const { prepare: _prepare, ...scripts } = facts.scripts
  const dsh = dshOf(facts, [])
  return {
    kind: 'registry', spec, ...common(facts), name, version, ...facts.repository === undefined ? {} : { repository: facts.repository },
    registry, ...integrity === undefined ? {} : { integrity }, bundle: facts.agencyBundle, scripts, ...dsh === undefined ? {} : { dsh },
  }
}

/**
 * Read a registry package or a tarball before installing it: the plugin manager's inspection, then for a registry
 * package its manifest fields and the integrity of its tarball through `pnpm view` of the version the inspection read, from the
 * registry that answered.
 * @param manager - the plugin manager.
 * @param view - `pnpm view` in the profile.
 * @param spec - a registry spec or a tarball.
 * @param registry - the registry asked first, as the caller gave it.
 * @param signal - ends a registry lookup early.
 * @returns the facts, a registry package's spec pinned to `name@version`; for a registry package that declares `dsh.bundle` and no `agency.bundle`, facts with `dsh`.
 * @throws {Refusal} what the inspection refused, or a failed view.
 */
export async function packageFacts(
  manager: Pick<PluginManager, 'inspect'>, view: View, spec: string, registry: Registry | undefined, signal?: AbortSignal,
): Promise<Facts> {
  const inspection = await manager.inspect(spec, registry === undefined ? {} : { registry }, signal)
  const read = async (target: string, from: Registry): Promise<{ facts: ManifestFacts; integrity?: string }> => {
    let viewed
    try { viewed = await view(target, VIEW_FIELDS, from, signal) } catch (error) {
      throw new Refusal({ code: 'operation-error', diagnostic: printable((error as Error).message) })
    }
    const integrity = viewedIntegrity(viewed)
    return { facts: viewedFacts(viewed), ...integrity === undefined ? {} : { integrity } }
  }
  if (inspection.status === 'refused') {
    const registries = inspection.registries === undefined ? {} : { registries: inspection.registries }
    if (inspection.problem === 'not-a-bundle') {
      // A DSH plugin is said to be one: the view of its bundle key, peers and dependencies, from the registry that answered.
      // A view that fails leaves the inspection's own refusal.
      const answered = inspection.registries?.at(-1) ?? null
      const facts = (await read(spec.trim(), answered).catch(() => undefined))?.facts
      const dsh = facts === undefined ? undefined : dshOf(facts, [])
      if (facts !== undefined && dsh !== undefined) return { kind: 'registry', spec, ...common(facts), registry: answered, bundle: false, dsh }
    }
    throw new Refusal({ ...inspectionError(inspection.problem, inspection.reason), ...registries })
  }
  if (inspection.kind === 'tarball') {
    const file = basename(spec.trim().replace(/^(?:file|link):/, '').replace(/[?#].*$/, ''))
    return { kind: 'tarball', spec, repository: spec.trim(), file, bundle: null }
  }
  // The version the inspection read is the one installed: a range or a tag is not resolved again when pnpm runs.
  const exact = inspection.name === undefined || inspection.version === undefined ? spec.trim() : `${inspection.name}@${inspection.version}`
  const { facts, integrity } = await read(exact, inspection.registry)
  const { prepare: _prepare, ...scripts } = facts.scripts
  return {
    kind: 'registry', spec: exact, ...common(facts),
    ...inspection.name === undefined ? {} : { name: inspection.name },
    ...inspection.version === undefined ? {} : { version: inspection.version },
    ...facts.repository === undefined ? {} : { repository: facts.repository },
    registry: inspection.registry, ...integrity === undefined ? {} : { integrity }, bundle: inspection.bundle, scripts,
  }
}
