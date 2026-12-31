// Donors: deepseek-ai/deepseek-harness@841f76d3 packages/boot/plugin-manager/src/tools.ts (91-99 and 123-): the lowercase action names `list_plugins`, `list_bundles`, `set_plugin`, `set_bundle`, `install_bundle`, `remove_bundle`, their parameter names `target`, `enabled`, `approvedBuilds`, `registry`, the options install passes (only those given), the target cast to `PluginEntryId`, and the way `list_*` leave out each row's `meta` and a bundle's `update` and `listedByDefault`; packages/boot/plugin-manager/src/index.ts (`installBundle` 1015, `setPluginEnabled` 975, `setBundleEnabled` 993, `removeBundle` 1194, `listVersions` 705, `updateBundle` 763, `listPlugins` 490, `listBundles` 516, `inspect` 538) and src/types.ts (`InstallBundleOptions` with its `expected`, `UpdateBundleOptions`) for what each verb calls; packages/client/ui-plugin-manager/src/client/manager-store.ts (975, 1008: `listVersions(name, {})`, then `updateBundle(name, to, { registry })` with the registry that answered); packages/settings/settings/src/index.ts `update(ns, patch)` (348) for `settings.update`; packages/sdk/server/src/index.ts for the function-plugin shape. Orca src/cli/specs/plugin-install.ts and skill-guides/orca-cli/references/plugins.md for pointing at a repository (`owner/repo[@ref]`, a Git URL), the two steps of a third-party install (`approval_required` with the facts and the exact command, `--approve <fingerprint>`, `approval_stale`) and its update rule ("Git installs from a version tag move to the newest version tag"; "Pushes without a new tag change nothing"); lazy.nvim's `"owner/repo"` with an optional branch, tag or commit; packages/agency/repo-facts for reading a repository and deciding standing.
// Changed: no donor registers these verbs on a command table (DSH exposes them as a model tool, which is cut as agentic), so each handler is a thin call that returns the manager's own result, without the tool's `withNextStep` text, its offset and limit, or its two actions on version exemptions (`list_version_exemptions`, `set_version_exemption`), which are not carried; `install_bundle` also takes `expected`, which the tool does not pass, so a listed package can be installed with the manager's `unexpected-package` refusal; `update_bundle` is `listVersions` then `updateBundle` as DSH's plugin page does, with the version optional (absent, the first listed, which the manager lists newest first); `settings.update` calls the `settings` service, read with `get` at call time. `install_bundle` of an absolute folder also adds the folder to the hot reload row's `root` through DSH's `configEditor` service (`entries`, `edit`; packages/boot/config-editor/src/index.ts), which writes the profile patch and applies it while running, and `remove_bundle` of a bundle the manager lists with a `link:` source takes the folder out again and removes the link pnpm leaves under the profile's `node_modules`; no donor does either (DSH has a plugin page, not a hot reload root). For the plugin store, before the manager is called and with nothing written: a repository address is resolved to a commit and installed pinned to it, its package.json is read at that commit and gives `expected` when the caller gave none, a registry package is read through the manager's `inspect` and `pnpm view`, a package that declares `dsh.bundle` and no `agency.bundle` is refused as a DSH plugin, and anything that is not a folder and is not listed in agency's index (repo-facts' `agencyIndexUrl`, read when the plugin starts) installs only on a second call that carries `--approve` with the token the first answer gave; a registry package is installed as `name@<the version read>`, saved exact (DSH's `saveExact` of its own registry targets) and expected with the integrity read, and is listed when agency's index lists that name and version with a `package` of equal integrity (repo-facts' `registryStandingOf`), its own install scripts staying pnpm's `pendingBuilds` either way; an install the manager undid with the bare code `unexpected-package` is said in the manager's own line from the run's output, what was installed and what was expected; `update_bundle` of a plugin installed from a Git commit, with no version, moves a listed plugin to the newest version agency's index lists, and any other to the newest version tag whose package.json declares a higher version, else, unlike Orca, to the head of the branch it was installed from (branches.ts keeps it, and `--branch` carries it through the two steps) unless that declares a lower version, through the same two steps, and with `--spec` to any other commit of its repository, whatever its version, the commit installed being answered as up to date; `update_bundle` of a plugin installed from a registry, without `--spec`, stands by its name, the exact version saved and the integrity the profile's lockfile records (repo-facts' `installedStandingOf`): a listed copy moves, with no version, to the newest version agency's index lists with its built package, any other to the newest its registry lists, and the target is read with `pnpm view` first, installed at once when the index lists it with the integrity read and otherwise through the same two steps, the integrity read expected of what pnpm installs (the plugin manager's `integrity`, VENDORED.md P67); with `--spec` a registry copy is refused before anything is read, in words that say it updates by `--version` only (the manager refuses such a spec too, but only after a newer version was looked for), so no update moves a copy between the registry and a repository. A Git package whose package.json names no package the registry accepts or declares no exact SemVer version is refused before the two steps, since pnpm and the `expected` check need both, and so is an update whose target declares another package than the one installed or, given with `--spec`, is in another repository than the one it was installed from. A refusal the manager gives as a bare code (`already-installed`, `not-removable`, `management-required`) is given words here, and its inspection's shorter refusal of a registry name the profile already has gets the same words as any second install, as does a repository whose package.json names a package the profile has from a registry (the manager cannot tell that name before pnpm runs, and pnpm would put the repository in place of the registry copy), so a plugin installed in one form refuses the other alike, as Orca's install refusals are sentences, and `remove_bundle` says whether a `not-removable` name is not installed or ships with agency, by the manager's own `listBundles`; an absolute path that is not a plugin folder (nothing there, not a folder, no package.json, no agency.bundle, or a DSH plugin) is refused before the manager is called, since pnpm links whatever the path holds and the link stays when the install then fails. An install that was written but whose plugin did not start says, after the manager's words, that it stays installed and how to remove it. `remove_bundle` leaves out of the manager's warnings those of rows that were not running before the removal (the manager reports every row of the profile that does not run; a row the removal left waiting for a service stays), removes the empty scope folder a scoped link leaves, and takes a folder out of the roots however its path is spelled (a trailing slash); `install_bundle` of a folder lists the root once and without a trailing slash. A plugin that builds at install (build.ts): a Git package whose entry file is not at the commit and which has no `prepare` script is refused before the manager is called, by install and by update (a listed version is read for it too); when pnpm stops for the plugin's own build at the commit an install or update pins, the call runs once more allowing that key alone, as DSH's "Allow these scripts and retry" does, since what allowed the install allows that build; a build that fails is said in words that name the plugin and the log, one that ends without an entry file is removed again, and a folder whose entry file is missing says agency does not build a folder.
import { readFileSync } from 'node:fs'
import { lstat, readFile, rmdir, stat, unlink } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import semver from 'semver'
import type { Context } from '@deepseek-ai/cordis'
import { CommandError, type CommandSpec } from '@agency-agency/commands'
import {
  InvalidInstallSpecError, parseInstallSpec, pinnedGitOrigin,
  type ChangeResult, type InstallBundleOptions, type ManagementError, type PluginEntryId, type PluginManager, type PluginUpdateResult, type Registry, type UpdateBundleOptions,
} from '@agency-agency/plugin-manager'
import { viewProfilePackage } from '@agency-agency/plugin-manager/operations'
import type { MarketIndex } from '@agency-agency/plugin-market-index'
import {
  agencyIndexUrl, entryWords, fetchAgencyIndex, installedStandingOf, listedPackage, manifestFacts, parseAddress, pinnedCommit, printable, registryStandingOf, RepoFactsError, resolveRef, standingOf,
  type IndexListing, type Standing,
} from '@agency-agency/repo-facts'
import { approvalError, approvalOf, shellWord, type IndexRead } from './approval.ts'
import { followedBranch, recordBranch, samePin } from './branches.ts'
import { allowingOwnBuild, buildFailed, endedWithout, installedWithout, PLUGIN_FORMAT, unbuiltRefusal } from './build.ts'
import { dshPackages } from './dsh.ts'
import { gitFacts, packageFacts, Refusal, refusalOf, registryVersionFacts, type Facts, type View } from './facts.ts'

export const name = 'plugin-commands'
export const inject = ['commands', 'pluginManager']

/** The plugin manager methods the verbs call, as the manager declares them. */
export type PluginManagerMethods = Pick<PluginManager,
  'installBundle' | 'setPluginEnabled' | 'setBundleEnabled' | 'removeBundle' | 'listVersions' | 'updateBundle'
  | 'listPlugins' | 'listBundles' | 'inspect'>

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
const approve = { type: 'string', description: 'For a third-party plugin: the token the first answer gave (approval-required); one that no longer matches what is read now answers stale-approval with the new facts.' } as const

const branch = { type: 'string', description: 'For a Git repository: the branch later updates follow; absent, the branch the spec names, if it names one. The second command of a third-party install carries it.' } as const

/** DSH's `inspectTimeoutMs` default, the bound on one `pnpm view` (packages/boot/plugin-manager/src/index.ts, `Config`). */
const VIEW_TIMEOUT_MS = 20000
/** What `askRegistries` removes from `pnpm view`'s output before reading it as JSON. */
const ANSI_SEQUENCE = /\x1b\[[0-9;]*m/g

/** What the verbs read of the profile: its directory and the pnpm it runs, as DSH's `profileContext` service gives them. */
interface ProfileFacts {
  dir: string
  packageManager?: { command: string; args: readonly string[]; env: Readonly<Record<string, string>> }
}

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
  // One folder is one root however it was spelled: `/a/b/` and `/a/b` are the same, so it is listed once and without the slash.
  await changeRoots(ctx, roots => roots.some(root => resolve(root) === resolve(folder)) ? roots : [...roots, resolve(folder)])
}

/** Stop watching `folder`: the reverse of `watchFolder`, whichever way the folder or the root was spelled. */
async function unwatchFolder(ctx: Context, folder: string): Promise<void> {
  await changeRoots(ctx, roots => roots.filter(root => resolve(root) !== resolve(folder)))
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
  // A scoped name sits in a folder of its scope: when the link was the last thing there, the empty folder goes too.
  if (name.startsWith('@')) {
    try { await rmdir(dirname(link)) } catch (error) {
      if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
    }
  }
}

/**
 * What pnpm printed on stdout as a refusal with `--json` (`{"error": {"code", "message"}}`, with nothing on stderr), as the plugin
 * manager's `printedError` reads it (packages/boot/plugin-manager/src/index.ts, not exported): the code and the message, else nothing.
 */
function printedError(printed: string): string {
  let parsed: unknown
  try { parsed = JSON.parse(printed || 'null') } catch { return '' }
  const error = typeof parsed === 'object' && parsed !== null ? (parsed as { error?: unknown }).error : undefined
  if (typeof error !== 'object' || error === null) return ''
  const { code, message } = error as { code?: unknown; message?: unknown }
  return [code, message].filter((part): part is string => typeof part === 'string').join('  ')
}

/**
 * `pnpm view` in the profile, as the plugin manager runs it for an inspection (`viewProfilePackage`, the profile's own pnpm,
 * one registry, no retries); a refusal pnpm printed as JSON is said in its code and message, as the manager says it.
 */
function profileView(ctx: Context): View {
  return async (spec, fields, registry, signal) => {
    const profile = ctx.get('profileContext') as ProfileFacts | undefined
    if (profile === undefined) throw new Error('the profile is not running')
    const view = await viewProfilePackage(profile.dir, spec, {
      ...profile.packageManager ?? { command: 'pnpm' }, fields, timeoutMs: VIEW_TIMEOUT_MS, registry, ...signal === undefined ? {} : { signal },
    })
    const printed = view.stdout.replace(ANSI_SEQUENCE, '').trim()
    if (view.exitCode !== 0 || view.cause !== undefined || view.timedOut) {
      throw new Error(view.timedOut ? `pnpm view timed out after ${String(VIEW_TIMEOUT_MS)}ms` : view.stderr.trim() || printedError(printed) || printed || `pnpm view exited with ${String(view.exitCode)}`)
    }
    const answer: unknown = JSON.parse(printed || 'null')
    // pnpm prints a range's highest match as one object; npm's array of every match is read by its last entry.
    const latest: unknown = Array.isArray(answer) ? answer.at(-1) : answer
    if (typeof latest !== 'object' || latest === null) throw new Error('pnpm view answered no package')
    return latest as Record<string, unknown>
  }
}

/**
 * What `update_bundle` answers when it moved nothing and nothing failed, so the command exits 0 (npm and apt do), and the words say why.
 * `upToDate` is false when there is another commit to move to and the person has to name it: the message holds the command.
 */
export interface UpToDate {
  readonly name: string
  readonly installed: string
  readonly upToDate: boolean
  readonly message: string
}

function upToDate(name: string, installed: string, why: string): UpToDate {
  return { name, installed, upToDate: true, message: `${name} is up to date at ${installed}: ${why}` }
}

/** The answer of an update that needs the person to name its target: why it moved nothing, and the exact command that does. */
function notMoved(name: string, installed: string, why: string, spec: string): UpToDate {
  return { name, installed, upToDate: false, message: `${name} stays at ${installed}: ${why}, run: ${updateCommand(name, spec)}` }
}

/** The `update_bundle` that moves a Git install to `spec`, as one line to type. */
function updateCommand(name: string, spec: string): string {
  return ['agency', 'update_bundle', name, '--spec', spec].map(word => shellWord(printable(word))).join(' ')
}

/** A failure before the plugin manager was called, as the manager's own `ChangeResult` of an installation that did not start. */
function notInstalled(target: string, error: Record<string, unknown>, failedAt?: 'registry' | 'spec-host'): ChangeResult {
  return { changed: false, application: 'failed', stage: 'install', target, error: error as never, ...failedAt === undefined ? {} : { failedAt } }
}

/** A failure before the plugin manager was called, as the manager's own `PluginUpdateResult` of an update refused at its check. */
function notUpdated(name: string, from: string, to: string, error: Record<string, unknown>, failedAt?: 'registry' | 'spec-host'): PluginUpdateResult {
  return { from, to, step: 'check', result: notInstalled(name, error, failedAt) }
}

/**
 * The refusal of a package that declares `dsh.bundle` and no `agency.bundle`: it says so, names each DSH package it
 * mentions with what agency has, says what was read to find them, and what an agency plugin is instead.
 */
function dshRefusal(facts: Omit<Facts, 'kind' | 'bundle'> & { kind: Facts['kind'] | 'folder' }): Record<string, unknown> {
  const named = printable(`${facts.name ?? facts.spec}${facts.version === undefined ? '' : `@${facts.version}`}`)
  const packages = facts.dsh ?? []
  const listed = packages.map(found => `${found.name} (${found.agency === null ? 'agency has no such package' : `agency has it as ${found.agency}`})`)
  // A registry package's patch files are not read before installing: only its peers and dependencies are.
  const read = facts.kind === 'git' ? 'Its peers, dependencies and patch rows' : 'Its peers and dependencies'
  const unread = facts.unreadPatches ?? []
  return {
    code: 'not-bundle',
    diagnostic: [
      `${named} is a DSH plugin: it declares dsh.bundle and no agency.bundle, so agency does not install it. Nothing was written.`,
      packages.length > 0 ? `The DSH packages ${facts.kind === 'git' ? 'it names' : 'its peers and dependencies name'}: ${listed.join(', ')}.` : `${read} name no DSH package.`,
      ...unread.length === 0 ? [] : [`Patch files it names that are not files in the package at this commit, so their rows were not read: ${printable(unread.join(', '))}.`],
      `It is built for DSH. An agency plugin is a package of its own that declares agency.bundle in its package.json; what one must contain: ${PLUGIN_FORMAT}`,
    ].join('\n'),
    dsh: packages,
  }
}

/**
 * The refusal of an absolute path that is not a plugin folder, read before pnpm links it (pnpm links whatever the path
 * holds, and the link stays when the install then fails): nothing there, a file, a folder with no package.json, or one
 * whose package.json declares no agency.bundle, a DSH plugin's said to be one. Else the package name a plugin folder's
 * package.json declares. A tarball's path never comes here: its facts are read as a package's.
 * @param spec - the absolute path, as typed, or after `file:` or `link:`.
 */
async function readFolder(spec: string): Promise<{ refusal: Record<string, unknown> } | { name?: string }> {
  const path = spec.replace(/^(?:file|link):/, '')
  const shown = printable(path)
  const found = await stat(path).catch(() => undefined)
  if (found === undefined) return { refusal: { code: 'invalid-spec', diagnostic: `Nothing is at ${shown}: a plugin folder is given by its absolute path. Nothing was written.` } }
  if (!found.isDirectory()) return { refusal: { code: 'invalid-spec', diagnostic: `${shown} is not a folder: a plugin folder is given by its absolute path. Nothing was written.` } }
  const bytes = await readFile(join(path, 'package.json')).catch(() => undefined)
  if (bytes === undefined) return { refusal: { code: 'not-bundle', diagnostic: `${shown} holds no package.json, so it is not a plugin: a plugin folder's package.json declares agency.bundle. Nothing was written.` } }
  let facts
  try { facts = manifestFacts(bytes) } catch (error) {
    if (error instanceof RepoFactsError) return { refusal: { code: 'invalid-spec', diagnostic: `${shown}: ${printable(error.message)}. Nothing was written.` } }
    throw error
  }
  if (facts.agencyBundle) return facts.name === undefined ? {} : { name: facts.name }
  if (facts.dshBundle) {
    const dsh = dshPackages([...Object.keys(facts.peers), ...Object.keys(facts.dependencies)])
    return { refusal: dshRefusal({ kind: 'folder', spec: path, ...facts.name === undefined ? {} : { name: facts.name }, ...facts.version === undefined ? {} : { version: facts.version }, dsh }) }
  }
  return { refusal: notBundle({ spec: path, ...facts.name === undefined ? {} : { name: facts.name } }) }
}

/** The refusal of a package that declares neither bundle key, read before pnpm runs. */
function notBundle(facts: Pick<Facts, 'name' | 'spec'>): Record<string, unknown> {
  return { code: 'not-bundle', diagnostic: `${printable(facts.name ?? facts.spec)} declares no agency.bundle. Nothing was written.` }
}

/** What a second install of a plugin the profile has is answered, whichever form either is in. */
function alreadyInstalled(name: string): string {
  return `${printable(name)} is already installed in this profile: update_bundle changes its version, remove_bundle removes it.`
}

/** What `update_bundle --spec` of a copy installed from a registry is answered: a registry copy updates by version only, and never changes its form. */
function registrySpecRefusal(name: string): string {
  const shown = printable(name)
  return `${shown} is installed from a registry: update_bundle takes --version for it, not --spec, since an update never moves a copy to a repository; remove_bundle ${shown}, then install the repository, does. Nothing was written.`
}

/** The package name a registry spec names, by the plugin manager's own reading of it; undefined for any other spec. */
function registryName(spec: string): string | undefined {
  try {
    const parsed = parseInstallSpec(spec)
    return parsed.kind === 'registry' ? parsed.name : undefined
  } catch (error) {
    if (error instanceof InvalidInstallSpecError) return undefined
    throw error
  }
}

/** Whether `name` is a package name the registry accepts, by the plugin manager's own reading of a spec. */
function isPackageName(name: string): boolean {
  try {
    const parsed = parseInstallSpec(name)
    return parsed.kind === 'registry' && parsed.name === name && parsed.range === undefined
  } catch (error) {
    if (error instanceof InvalidInstallSpecError) return false
    throw error
  }
}

/** Why a Git package cannot be installed as what its package.json declares, or undefined: pnpm and the `expected` check need a package name and an exact SemVer version. */
function declaredProblem(facts: Facts): Record<string, unknown> | undefined {
  const where = printable(`${facts.repository ?? facts.spec} at commit ${facts.commit ?? ''}`)
  const problem = facts.name === undefined ? 'has no name'
    : !isPackageName(facts.name) ? `names "${printable(facts.name)}", which is not a package name the registry accepts`
      : facts.version === undefined ? 'has no version'
        : semver.valid(facts.version) !== facts.version ? `declares the version "${printable(facts.version)}", which is not a SemVer version` : undefined
  return problem === undefined ? undefined : { code: 'invalid-spec', diagnostic: `${where}: its package.json ${problem}. Nothing was written.` }
}

/** How agency's index was read, and the parsed index with the entries as the file wrote them when it could be. */
async function readIndex(url: string): Promise<{ read: IndexRead; index: MarketIndex | undefined; listing: IndexListing | undefined }> {
  const result = await fetchAgencyIndex(url)
  // JSON.parse quotes the start of a file it cannot read, so the reason can hold the index's own text.
  return result.ok
    ? { read: { url: result.url }, index: result.index, listing: { index: result.index, entries: result.entries } }
    : { read: { url: result.url, error: printable(result.error) }, index: undefined, listing: undefined }
}

/**
 * Where a package about to be installed stands, against agency's index: a Git package by its repository and commit, a registry
 * package by its name, version and integrity, a tarball never listed.
 * @returns the standing, and for a registry package the integrity agency's index lists for that name and version when it differs from the one read.
 */
function standingOfFacts(facts: Facts, listing: IndexListing | undefined): { standing: Standing; listedIntegrity?: string; listedFrom?: string } {
  if (facts.kind === 'git') return { standing: standingOf(facts.spec, listing?.index) }
  if (facts.kind !== 'registry' || facts.name === undefined || facts.version === undefined) return { standing: 'third-party' }
  const found = { name: facts.name, version: facts.version, ...facts.integrity === undefined ? {} : { integrity: facts.integrity } }
  const listed = listing === undefined ? undefined : listedPackage(listing, facts.name, facts.version)
  if (listed !== undefined) return { standing: registryStandingOf(found, listing), ...listed.integrity === facts.integrity ? {} : { listedIntegrity: listed.integrity } }
  // A plugin of the same name that the index lists from its repository is another thing than this package: the answer names it.
  const plugin = listing?.index.plugins.find(candidate => candidate.name === facts.name)
  const from = plugin?.versions.map(version => version.source).find(source => source.type === 'git')
  return { standing: 'third-party', ...from?.type === 'git' ? { listedFrom: from.url } : {} }
}

/** How agency's index was read, with what it lists under a registry package's name when it does not list that package. */
function indexWords(read: IndexRead | undefined, standing: { listedIntegrity?: string; listedFrom?: string }): IndexRead | undefined {
  if (read === undefined) return undefined
  return {
    ...read, ...standing.listedIntegrity === undefined ? {} : { listedIntegrity: standing.listedIntegrity },
    ...standing.listedFrom === undefined ? {} : { listedFrom: standing.listedFrom },
  }
}

/**
 * The options of an install whose facts were read: `expected` is the caller's, else the package read; a registry package is saved
 * exact, as DSH saves its own registry targets, and its integrity is expected too, so that pnpm installing other bytes than those
 * read, from the registry, is undone before the plugin loads.
 */
function installOptions(facts: Facts, options: InstallBundleOptions): InstallBundleOptions {
  const expected = options.expected ?? (facts.name === undefined || facts.version === undefined ? undefined : { name: facts.name, version: facts.version })
  const pinned = facts.kind === 'registry' && facts.integrity !== undefined && expected !== undefined && expected.name === facts.name && expected.version === facts.version
  return {
    ...options,
    ...facts.kind === 'registry' ? { saveExact: true } : {},
    ...expected === undefined ? {} : { expected: pinned ? { ...expected, integrity: facts.integrity } : expected },
  }
}

/**
 * Read what an install spec that is not a folder names, before anything is installed.
 * @returns the facts, or undefined for a folder or a path the plugin manager handles as today.
 * @throws {Refusal} for a spec that cannot be read or is not one the store installs.
 */
async function factsOf(manager: PluginManagerMethods, view: View, spec: string, registry: Registry | undefined, signal: AbortSignal): Promise<Facts | undefined> {
  let address
  try { address = parseAddress(spec) } catch (error) {
    if (error instanceof RepoFactsError) throw refusalOf(error)
    throw error
  }
  if (address !== undefined) return gitFacts(spec)
  let parsed
  try { parsed = parseInstallSpec(spec) } catch (error) {
    if (error instanceof InvalidInstallSpecError) throw new Refusal({ code: 'invalid-spec', diagnostic: error.reason })
    throw error
  }
  if (parsed.kind === 'path') return undefined
  if (parsed.kind === 'git') {
    throw new Refusal({
      code: 'invalid-spec',
      diagnostic: `${spec}: point at the repository as owner/repo[@ref], github:owner/repo[#ref], https://host/owner/repo[#ref], git+https://… or git+ssh://…, so that agency can read it before it is installed`,
    })
  }
  return packageFacts(manager, view, spec, registry, signal)
}

/** The flags of an install call, as a person types them, so the second command is the same install. */
function installFlags(params: Record<string, unknown>): string[] {
  return [
    ...params.enabled === undefined ? [] : [params.enabled === true ? '--enabled' : '--no-enabled'],
    ...params.registry === undefined ? [] : ['--registry', text(params.registry)],
    ...((params.approvedBuilds ?? []) as unknown[]).flatMap(name => ['--approvedBuilds', text(name)]),
    ...params.expected === undefined ? [] : ['--expected', JSON.stringify(params.expected)],
  ]
}

/** The branch a Git install or update leaves the bundle following: the one the call names, else the branch its commit was read from. */
function branchOf(facts: Facts, params: Record<string, unknown>): string | undefined {
  if (params.branch !== undefined) return text(params.branch)
  return facts.refKind === 'branch' || facts.refKind === 'head' ? facts.ref : undefined
}

/** The branch as the second command carries it, whose spec names the commit alone. */
function branchFlags(followed: string | undefined): string[] {
  return followed === undefined ? [] : ['--branch', followed]
}

/** Refuse a `--branch` that names nothing, or that is given for a bundle that is not a whole Git repository. */
function checkBranch(params: Record<string, unknown>, git: boolean): void {
  if (params.branch === undefined) return
  if (text(params.branch) === '') throw new CommandError('invalid_params', 'parameter "branch" must name a branch')
  if (!git) throw new CommandError('invalid_params', 'parameter "branch" is only for a plugin installed from a Git repository')
}

/** The flags of an update call that the second command carries over. */
function updateFlags(params: Record<string, unknown>): string[] {
  return [
    ...params.registry === undefined ? [] : ['--registry', text(params.registry)],
    ...((params.approvedBuilds ?? []) as unknown[]).flatMap(name => ['--approvedBuilds', text(name)]),
  ]
}

/**
 * The newest version agency's index lists from a repository, as the spec that pins it there.
 * @param index - agency's index.
 * @param repository - the repository part of an installed bundle's saved spec, before its `#`.
 */
function newestListed(index: MarketIndex, repository: string): { version: string; spec: string } | undefined {
  const listed = index.plugins.flatMap(plugin => plugin.versions.flatMap((version) => {
    if (version.source.type !== 'git' || semver.valid(version.version) === null) return []
    const spec = `${repository}#${version.source.commit}`
    // The same comparison of repository and commit that decides standing, on this one version.
    return standingOf(spec, { ...index, plugins: [{ ...plugin, versions: [version] }] }) === 'third-party' ? [] : [{ version: version.version, spec }]
  }))
  return listed.sort((left, right) => semver.rcompare(left.version, right.version))[0]
}

/**
 * The newest version agency's index lists of a plugin with its built package (its `package` member), which a registry copy installs.
 * @param listing - agency's index as read.
 * @param name - the package name.
 */
function newestListedPackage(listing: IndexListing, name: string): string | undefined {
  const versions = listing.index.plugins.find(plugin => plugin.name === name)?.versions ?? []
  return versions.map(version => version.version)
    .filter(version => semver.valid(version) !== null && listedPackage(listing, name, version) !== undefined)
    .sort((left, right) => semver.rcompare(left, right))[0]
}

/**
 * A refusal of the plugin manager that carries a code and no words, given the words `words` holds for its code. A refusal
 * with words of its own, and any other result, is left as it is.
 */
function inWords(result: ChangeResult, words: Partial<Record<ManagementError['code'], string>>): ChangeResult {
  const error = result.error
  if (error === undefined || error.diagnostic !== undefined) return result
  const diagnostic = words[error.code]
  return diagnostic === undefined ? result : { ...result, error: { ...error, diagnostic } }
}

/**
 * An install the manager undid because pnpm installed another package, version or integrity than expected (`unexpected-package`,
 * which it answers as a bare code): its own line from the run's output, what was installed and what was expected, is the refusal's words.
 */
function undoneInWords(result: ChangeResult): ChangeResult {
  const error = result.error
  if (error?.code !== 'unexpected-package' || error.diagnostic !== undefined) return result
  const output = result.packageResult?.output ?? ''
  const rejected = /^agency: installation rejected: (.+)$/mu.exec(output)?.[1]
  if (rejected === undefined) return result
  const restored = /^agency: (restored .+?)\.?$/mu.exec(output)?.[1]
  return { ...result, error: { ...error, diagnostic: printable(`${rejected}, so it was undone before it loaded${restored === undefined ? '' : `: ${restored}`}.`) } }
}

/**
 * An install that was written but whose plugin did not start: the manager's words say why, and what is left is said here, since
 * the plugin stays installed and switched on.
 */
function notStarted(result: ChangeResult): ChangeResult {
  if (!result.changed || result.application !== 'failed' || result.bundle === undefined || result.error?.diagnostic === undefined) return result
  const left = `${result.bundle} is installed but did not start; \`agency remove_bundle ${result.bundle}\` removes it.`
  return { ...result, error: { ...result.error, diagnostic: `${result.error.diagnostic.trimEnd()}\n${left}` } }
}

/**
 * A folder install whose plugin did not start, and whose entry files are not in the folder: the words say agency does not build a
 * folder (DSH: a checkout is built by the person working in it). Any other answer is left as it is.
 * @param result - the plugin manager's answer.
 * @param spec - the folder, as given.
 */
function folderUnbuilt(result: ChangeResult, spec: string): ChangeResult {
  if (!result.changed || result.application !== 'failed' || result.error === undefined) return result
  const folder = spec.replace(/^(?:file|link):/, '')
  const missing = installedWithout(folder)
  if (missing.length === 0) return result
  let prepare: unknown
  try { prepare = (JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')) as { scripts?: { prepare?: unknown } }).scripts?.prepare } catch { prepare = undefined }
  const how = typeof prepare === 'string' ? ` (its prepare script: ${prepare})` : ''
  const words = `${folder} has no ${entryWords(missing)}, which its package.json names as its entry: agency does not build a folder. Build it there${how}.`
  return { ...result, error: { ...result.error, diagnostic: `${(result.error.diagnostic ?? result.error.code).trimEnd()}\n${printable(words)}` } }
}

/**
 * The rows that are not running now (switched on and not active, or with a `disabled` expression that throws), each as the manager's
 * warnings begin for it after a change: `<row id> (<module>): `, the row id as its patch declares it, which is the last part of the
 * entry id. When the rows cannot be read there are none, so every warning is kept.
 */
async function notRunning(manager: Pick<PluginManagerMethods, 'listPlugins'>): Promise<string[]> {
  try {
    return (await manager.listPlugins()).filter(row => row.fiberPhase !== 'active' && (row.enabled || row.fiberPhase === 'failed'))
      .map(row => `${row.entryId.slice(row.entryId.lastIndexOf(':') + 1)} (${row.moduleName}): `)
  } catch {
    return []
  }
}

/** What the manager's refusals to switch a row or a bundle off, or remove it, mean. */
const NEEDED = (target: string): string => `${target} cannot be switched off or removed: agency needs it to manage its plugins.`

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
 * @param index The address of agency's index, against which a Git install's standing is decided.
 * @param view `pnpm view` in the profile (or a stand-in), for a registry package's facts.
 * @returns The specs to register.
 */
export function pluginCommands(
  ctx: Context, manager: () => PluginManagerMethods = () => ctx.pluginManager, index: string = agencyIndexUrl(), view: View = profileView(ctx),
): CommandSpec[] {
  const indexUrl = (): string => index

  /**
   * Install a package whose facts were read. A Git package is installed with pnpm's key for its own build at that commit allowed when
   * pnpm stops for it, and one that builds at install, whose build failed or ended without its entry files, is said so in words, and in
   * the second case removed again.
   */
  const installRead = async (facts: Facts, options: InstallBundleOptions): Promise<ChangeResult> => {
    if (facts.kind !== 'git') return manager().installBundle(facts.spec, options)
    const run = (approved?: string[]) => manager().installBundle(facts.spec, approved === undefined ? options : { ...options, approvedBuilds: approved })
    const result = buildFailed(await allowingOwnBuild(run, facts.name, facts.spec), facts)
    if (facts.scripts?.prepare === undefined || !result.changed || result.bundle === undefined) return result
    const profile = ctx.get('profileContext') as ProfileFacts | undefined
    if (profile === undefined) return result
    const missing = installedWithout(join(profile.dir, 'node_modules', result.bundle))
    if (missing.length === 0) return result
    const removal = await manager().removeBundle(result.bundle).catch((error: unknown) => error instanceof Error ? error.message : String(error))
    return endedWithout(result, facts, missing, removal)
  }

  /** Update a Git install to the commit `options.spec` pins, with pnpm's key for the plugin's own build there allowed when pnpm stops for it. */
  const updateGit = async (name: string, version: string, options: UpdateBundleOptions & { spec: string }, facts?: Facts): Promise<PluginUpdateResult> => {
    const run = (approved?: string[]) => manager().updateBundle(name, version, approved === undefined ? options : { ...options, approvedBuilds: approved })
    const update = await allowingOwnBuild(run, name, options.spec)
    return { ...update, result: buildFailed(update.result, facts ?? { name, version, spec: options.spec }) }
  }

  /** Record the branch an install or update leaves `name` following, once the profile holds the commit `spec` pins; an undone one leaves the record as it was. */
  const follow = async (name: string, spec: string, followed: string | undefined): Promise<void> => {
    const profile = ctx.get('profileContext') as ProfileFacts | undefined
    if (profile === undefined) return
    const source = (await manager().listBundles()).find(bundle => bundle.name === name)?.source
    if (source === undefined || !samePin(source, spec)) return
    await recordBranch(profile.dir, name, followed === undefined ? undefined : { source, branch: followed })
  }

  /**
   * `update_bundle` of a bundle installed from a Git commit, where an update is a move to another commit than the one installed, whether or
   * not its version differs. With no target named: a listed one moves to the newest version agency's index lists, at once; any other to
   * the newest version tag whose package.json declares a higher version; and with neither, one installed from a branch moves to the head
   * of that branch, unless that declares a lower version. With `--spec` (or `--branch`), to the commit it names, whatever its version.
   * A target agency's index does not list is installed once approved.
   */
  const gitUpdate = async (name: string, source: string, installed: string, params: Record<string, unknown>): Promise<PluginUpdateResult | UpToDate> => {
    const options: UpdateBundleOptions = {
      ...params.registry === undefined ? {} : { registry: text(params.registry) },
      ...params.approvedBuilds === undefined ? {} : { approvedBuilds: (params.approvedBuilds as unknown[]).map(text) },
    }
    const asked = params.version === undefined ? undefined : text(params.version)
    const { read, index } = await readIndex(indexUrl())
    const unread = read.error === undefined ? '' : `; agency's index could not be read (${read.error})`
    // The repository part of the saved spec, so the target keeps the form and the origin the plugin manager compares.
    const repository = source.slice(0, source.lastIndexOf('#'))
    const commit = pinnedCommit(source)
    const spec = params.spec !== undefined ? text(params.spec) : params.branch !== undefined ? `${repository}#${text(params.branch)}` : undefined
    const update = async (version: string, target: Facts, followed: string | undefined): Promise<PluginUpdateResult> => {
      const moved = await updateGit(name, version, { ...options, spec: target.spec }, target)
      return { ...moved, result: await afterChange(moved.result, () => follow(name, target.spec, followed), `the branch ${name} follows is not recorded`) }
    }
    let facts: Facts
    let followed: string | undefined
    try {
      if (spec !== undefined) {
        facts = await gitFacts(spec)
        followed = branchOf(facts, params)
      } else {
        const profile = ctx.get('profileContext') as ProfileFacts | undefined
        followed = profile === undefined ? undefined : followedBranch(profile.dir, name, source)
        let next: Facts | undefined
        if (index !== undefined && standingOf(source, index) !== 'third-party') {
          const newest = newestListed(index, repository)
          if (newest !== undefined && semver.gt(newest.version, installed)) {
            // A listed version is read too before pnpm runs, so one that would install and not start is refused as an install is.
            const target = await gitFacts(newest.spec)
            const unbuilt = unbuiltRefusal(target)
            if (unbuilt !== undefined) return notUpdated(name, installed, newest.version, unbuilt)
            // Moved to a version, the bundle follows that repository's versions from here, not the branch it came from.
            return await update(newest.version, target, undefined)
          }
          if (followed === undefined) return upToDate(name, installed, `no version of ${name} is newer than ${installed} in agency's index`)
        } else {
          const newest = await gitFacts(repository)
          if (newest.refKind === 'tag' && semver.valid(newest.version) !== null && semver.gt(newest.version ?? '', installed)) {
            next = newest
            followed = undefined
          } else if (followed === undefined) return await unfollowed(name, installed, repository, commit, newest, unread)
        }
        if (next === undefined && followed !== undefined) {
          const head = await gitFacts(repository, followed)
          const where = `${printable(followed)} of ${printable(head.repository ?? repository)}`
          if (head.refKind !== 'branch' && head.refKind !== 'head') {
            return notUpdated(name, installed, '', { code: 'invalid-spec', diagnostic: `${name} follows the branch ${where}, which is now also the name of a tag: name the commit to move to with --spec. Nothing was written.` })
          }
          if (head.commit === commit) return upToDate(name, installed, `the head of ${where} is the commit installed, ${commit ?? ''}${unread}`)
          if (semver.valid(head.version) !== null && semver.lt(head.version ?? '', installed)) {
            return notMoved(name, installed, `the head of ${where} declares the lower version ${printable(head.version ?? '')}${unread}. To move to it`, head.spec)
          }
          next = head
        }
        facts = next as Facts
      }
    } catch (error) {
      if (error instanceof Refusal) return notUpdated(name, installed, asked ?? '', error.error, error.failedAt)
      throw error
    }
    const version = asked ?? facts.version ?? ''
    // The plugin manager updates a Git install only from the repository it came from: a spec elsewhere is not asked about first.
    if (spec !== undefined && pinnedGitOrigin(facts.spec) !== pinnedGitOrigin(source)) {
      return notUpdated(name, installed, version, {
        code: 'invalid-spec', diagnostic: `${printable(spec)} is not in the repository ${name} is installed from, ${repository}. Nothing was written.`,
      })
    }
    if (facts.commit === commit) {
      // Naming a branch whose head is installed already still leaves the bundle following it.
      await follow(name, facts.spec, followed)
      return upToDate(name, installed, `${printable(spec ?? facts.spec)} is the commit installed, ${commit ?? ''}`)
    }
    if (facts.dsh !== undefined) return notUpdated(name, installed, version, dshRefusal(facts))
    if (facts.bundle === false) return notUpdated(name, installed, version, notBundle(facts))
    const declared = declaredProblem(facts)
    if (declared !== undefined) return notUpdated(name, installed, version, declared)
    const unbuilt = unbuiltRefusal(facts)
    if (unbuilt !== undefined) return notUpdated(name, installed, version, unbuilt)
    const where = printable(`${facts.repository ?? facts.spec} at commit ${facts.commit ?? ''}`)
    if (facts.name !== name) {
      return notUpdated(name, installed, version, { code: 'invalid-spec', diagnostic: `${where} declares the package ${facts.name ?? ''}, not ${name}. Nothing was written.` })
    }
    // The plugin manager would find it only after it removed the installed version.
    if (facts.version !== version) {
      return notUpdated(name, installed, version, { code: 'invalid-spec', diagnostic: `${where} declares the version ${facts.version ?? ''}, not ${printable(version)}. Nothing was written.` })
    }
    if (standingOf(facts.spec, index) === 'third-party') {
      const approval = approvalOf(facts, read, ['update_bundle', name, '--version', version, '--spec', facts.spec, ...branchFlags(followed), ...updateFlags(params)])
      const given = params.approve === undefined ? undefined : text(params.approve)
      if (given !== approval.token) return notUpdated(name, installed, version, approvalError(approval, given))
    }
    return update(version, facts, followed)
  }

  /**
   * The answer of `update_bundle` of a Git install with no newer version tag and no branch recorded: when the default branch is at another
   * commit, it says no branch is recorded and gives the command that moves the bundle there, which records the branch too.
   */
  const unfollowed = async (
    name: string, installed: string, repository: string, commit: string | undefined, newest: Facts, unread: string,
  ): Promise<UpToDate> => {
    // This message is printed as it is, not as JSON: what the repository wrote is written out.
    const where = printable(newest.repository ?? repository)
    const why = `no version of ${name} is newer than ${installed}: ${newest.refKind === 'tag'
      ? `the newest version tag of ${where}, ${printable(newest.ref ?? '')}, declares ${printable(newest.version ?? 'no version')}` : `${where} has no version tag`}${unread}`
    const head = newest.refKind === 'head' ? { commit: newest.commit, ref: newest.ref ?? 'HEAD' } : await resolveRef(repository, 'HEAD').catch(() => undefined)
    if (head === undefined || head.commit === commit) return upToDate(name, installed, why)
    const move = `The branch it was installed from is not recorded. The default branch, ${printable(head.ref)}, is at another commit, ${head.commit ?? ''}. To move to it`
    const spec = `${repository}#${head.ref}`
    // Installed at the newest version tag there is nothing newer to have; the default branch is only offered.
    if (newest.refKind === 'tag' && newest.commit === commit) return upToDate(name, installed, `${why}. ${move}, run: ${updateCommand(name, spec)}`)
    return notMoved(name, installed, `${why}. ${move}`, spec)
  }

  /**
   * `update_bundle` of a bundle installed from a registry, without `--spec`. A copy agency's index lists (its name, the exact version saved
   * and the integrity the profile's lockfile records) moves, with no version, to the newest version the index lists with its built package;
   * any other to the newest version its registry lists, as DSH's plugin page does. The target is read with `pnpm view` before anything
   * changes: one the index lists with the integrity read is installed at once, any other once approved, and the integrity read is expected
   * of what pnpm installs.
   */
  const registryUpdate = async (name: string, source: string, installed: string, params: Record<string, unknown>, signal: AbortSignal): Promise<PluginUpdateResult | UpToDate> => {
    const { read, listing } = await readIndex(indexUrl())
    const profile = ctx.get('profileContext') as ProfileFacts | undefined
    let version = params.version === undefined ? undefined : text(params.version)
    let registry: Registry | undefined = params.registry === undefined ? undefined : text(params.registry)
    if (version === undefined && listing !== undefined && installedStandingOf(source, listing, profile?.dir) !== 'third-party') {
      const newest = newestListedPackage(listing, name)
      if (newest === undefined || !semver.gt(newest, installed)) return upToDate(name, installed, `no version of ${name} is newer than ${installed} in agency's index`)
      version = newest
    } else if (version === undefined) {
      const listed = await manager().listVersions(name, registry === undefined ? {} : { registry }, signal)
      if (listed.status === 'refused') throw new CommandError(listed.problem, listed.reason)
      const newest = listed.versions[0]
      if (newest === undefined) return upToDate(name, listed.installed, `no version of ${name} is newer than ${listed.installed}`)
      version = newest.version
      registry = listed.registry
    }
    const options: UpdateBundleOptions = {
      ...registry === undefined ? {} : { registry },
      ...params.approvedBuilds === undefined ? {} : { approvedBuilds: (params.approvedBuilds as unknown[]).map(text) },
    }
    // The plugin manager refuses a version that is not newer before anything changes: there is nothing to read or approve.
    if (semver.valid(version) === null || !semver.gt(version, installed)) return manager().updateBundle(name, version, options)
    let target: Facts
    try { target = await registryVersionFacts(view, name, version, registry ?? null, signal) } catch (error) {
      if (error instanceof Refusal) return notUpdated(name, installed, version, error.error, error.failedAt)
      throw error
    }
    if (target.dsh !== undefined) return notUpdated(name, installed, version, dshRefusal(target))
    if (target.bundle === false) return notUpdated(name, installed, version, notBundle(target))
    const { standing, ...said } = standingOfFacts(target, listing)
    if (standing === 'third-party') {
      // The second command names the version read and the registry that answered, so it reads the same target again.
      const next = [
        'update_bundle', name, '--version', version, ...typeof registry === 'string' ? ['--registry', registry] : [],
        ...((params.approvedBuilds ?? []) as unknown[]).flatMap(build => ['--approvedBuilds', text(build)]),
      ]
      const approval = approvalOf(target, indexWords(read, said), next)
      const given = params.approve === undefined ? undefined : text(params.approve)
      if (given !== approval.token) return notUpdated(name, installed, version, approvalError(approval, given))
    }
    return manager().updateBundle(name, version, { ...options, ...target.integrity === undefined ? {} : { integrity: target.integrity } })
  }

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
      handler: async params => inWords(await manager().setPluginEnabled(text(params.target) as PluginEntryId, params.enabled === true), { 'management-required': NEEDED(text(params.target)) }),
    },
    {
      name: 'set_bundle',
      summary: 'Switch a bundle on or off by its package name, as `list_bundles` prints it.',
      params: { target: { ...target, description: 'Bundle package name, as `list_bundles` prints it.' }, enabled: { ...enabled, required: true } },
      handler: async params => inWords(await manager().setBundleEnabled(text(params.target), params.enabled === true), { 'management-required': NEEDED(text(params.target)) }),
    },
    {
      name: 'install_bundle',
      summary: 'Install a bundle from a package spec or a repository address; it loads without a restart. A plugin agency\'s index does not list, unless it is a folder, needs a second call with --approve.',
      params: {
        target: { ...target, description: 'An installation spec: a repository (owner/repo, owner/repo@ref, owner/repo#ref, github:owner/repo[#ref], https://host/owner/repo[#ref], git+https://… or git+ssh://…), a registry package, an absolute folder, or a tarball.' },
        enabled,
        registry,
        approvedBuilds,
        expected: { type: 'json', description: 'The package and version the spec must install, as {"name": ..., "version": ...}; anything else is undone and refused. Absent, what was read before installing.' },
        branch,
        approve,
      },
      handler: async (params, call) => {
        const spec = text(params.target)
        const options = givenInstall(params)
        let facts: Facts | undefined
        try {
          facts = await isFolder(spec) ? undefined : await factsOf(manager(), view, spec, options.registry, call.signal)
        } catch (error) {
          if (!(error instanceof Refusal)) throw error
          // The inspection of a registry name the profile already has refuses it in its own few words; it is said as any second install is.
          const words = error.error.code === 'already-installed' ? { ...error.error, diagnostic: alreadyInstalled(registryName(spec) ?? spec) } : error.error
          return notInstalled(spec, words, error.failedAt)
        }
        checkBranch(params, facts?.kind === 'git')
        // A path: a folder that is not a plugin is refused here, before pnpm links it.
        const folder = facts === undefined ? await readFolder(spec) : {}
        if ('refusal' in folder) return notInstalled(spec, folder.refusal)
        const installed = { 'already-installed': alreadyInstalled(facts?.name ?? folder.name ?? spec) }
        // A repository whose package the profile has from a registry is refused as a second install is: the plugin manager refuses only a
        // spec whose name it can tell before pnpm runs, and a repository's is known once it is read, so pnpm would put the repository in
        // place of the registry copy. (A registry name the profile has is the manager's own refusal, above.)
        const named = facts?.kind === 'git' ? facts.name : undefined
        if (named !== undefined && (await manager().listBundles()).some(bundle => bundle.name === named && bundle.installed && bundle.update === 'registry')) {
          return notInstalled(spec, { code: 'already-installed', diagnostic: alreadyInstalled(named) })
        }
        if (facts === undefined) {
          const result = notStarted(folderUnbuilt(inWords(await manager().installBundle(spec, options), installed), spec))
          // A folder is also left watched by hot reload, so an edit to it reloads the plugin, now and after a restart.
          if (!result.changed || result.error !== undefined || result.application === 'failed' || !await isFolder(spec)) return result
          return afterChange(result, () => watchFolder(ctx, spec), `${spec} is installed but not watched for edits`)
        }
        if (facts.dsh !== undefined) return notInstalled(spec, dshRefusal(facts))
        if (facts.bundle === false) return notInstalled(spec, notBundle(facts))
        const declared = facts.kind === 'git' ? declaredProblem(facts) : undefined
        if (declared !== undefined) return notInstalled(spec, declared)
        const unbuilt = unbuiltRefusal(facts)
        if (unbuilt !== undefined) return notInstalled(spec, unbuilt)
        const install = installOptions(facts, options)
        const followed = facts.kind === 'git' ? branchOf(facts, params) : undefined
        // Standing comes from agency's own index, read here, never from the list of indexes a person configured: a Git commit and a
        // registry package's name, version and integrity can be listed, a tarball cannot.
        const { read, listing } = facts.kind === 'tarball' ? { read: undefined, listing: undefined } : await readIndex(indexUrl())
        const { standing, ...said } = standingOfFacts(facts, listing)
        if (standing === 'third-party') {
          const approval = approvalOf(facts, indexWords(read, said), ['install_bundle', facts.spec, ...branchFlags(followed), ...installFlags(params)])
          const given = params.approve === undefined ? undefined : text(params.approve)
          if (given !== approval.token) return notInstalled(spec, approvalError(approval, given))
        }
        const result = notStarted(undoneInWords(inWords(await installRead(facts, install), installed)))
        const name = facts.name
        if (facts.kind !== 'git' || name === undefined) return result
        return afterChange(result, () => follow(name, facts.spec, followed), `the branch ${name} follows is not recorded`)
      },
    },
    {
      name: 'remove_bundle',
      summary: 'Remove an installed bundle.',
      params: { target: { ...target, description: 'Bundle package name.' } },
      handler: async (params) => {
        const name = text(params.target)
        const folder = await folderOf(manager(), name)
        const idle = await notRunning(manager())
        const removed = await manager().removeBundle(name)
        // The manager refuses a name it does not list and a bundle agency ships with one code; which it was is said.
        const listed = removed.error?.code === 'not-removable' && removed.error.diagnostic === undefined && (await manager().listBundles()).some(bundle => bundle.name === name)
        const words = inWords(removed, {
          'not-removable': listed ? `${name} is part of the profile agency ships and cannot be removed.` : `${name} is not installed in this profile; list_bundles lists the bundles there are.`,
          'management-required': NEEDED(name),
        })
        // The manager reads the whole profile again after a removal and reports every row that does not run, as `<row id> (<module>): <why>`.
        // A row that did not run before the removal either is not the removal's news (`tree` shows it); a row the removal left waiting
        // for a service, and any other warning, stays.
        const result = words.warnings === undefined ? words : { ...words, warnings: words.warnings.filter(warning => !idle.some(row => warning.startsWith(row))) }
        if (!result.changed || result.error !== undefined || result.application === 'failed') return result
        const profile = ctx.get('profileContext') as ProfileFacts | undefined
        if (folder === undefined) {
          return profile === undefined ? result : afterChange(result, () => recordBranch(profile.dir, name, undefined), `the branch ${name} followed is still recorded`)
        }
        // The folder's install is undone whole: it is no longer watched and its link under `node_modules` goes.
        return afterChange(await afterChange(result, () => unwatchFolder(ctx, folder), `${folder} is still watched for edits`),
          () => removeLink(ctx, name), `the link to ${name} is still in node_modules`)
      },
    },
    {
      name: 'update_bundle',
      summary: 'Update an installed bundle to a version, or to the newest: one agency\'s index lists, to the newest version the index lists in the same form (its built package for a copy from the registry, its repository for one from a Git commit), at once; any other to the newest its registry lists, or for a Git install the newest version tag that declares a higher version, else the head of the branch it was installed from, once approved. A Git install moves to any other commit --spec names, whatever its version.',
      params: {
        target: { ...target, description: 'Bundle package name.' },
        version: { type: 'string', description: 'The version to install; absent, the newest agency\'s index lists for a listed copy, else the newest the registry lists, or for a Git install the newest tagged, else the head of its branch.' },
        registry,
        spec: { type: 'string', description: 'For a bundle installed from Git: the spec of the target, in its repository, at a tag, a branch or a full commit.' },
        branch,
        approvedBuilds,
        approve,
      },
      handler: async (params, call) => {
        const name = text(params.target)
        const bundle = (await manager().listBundles()).find(item => item.name === name)
        // A bundle installed from a Git commit, with no version or with a spec: its target is read first, and a third-party target is approved.
        // A copy from a directory of its repository (`&path:`) keeps the plugin manager's own update, which takes a spec and a version, below.
        const source = bundle?.update === 'git' && !/#[^#]*&/.test(bundle.source ?? '&') ? bundle.source : undefined
        checkBranch(params, source !== undefined)
        if (source !== undefined && bundle?.version !== undefined && (params.spec !== undefined || params.branch !== undefined || params.version === undefined)) {
          return gitUpdate(name, source, bundle.version, params)
        }
        if (bundle?.update === 'git' && bundle.source !== undefined && params.spec !== undefined && samePin(text(params.spec), bundle.source)) {
          return upToDate(name, bundle.version ?? '', `${printable(text(params.spec))} is the commit installed`)
        }
        // What a directory of a repository holds cannot be read before the install, so there is nothing to show a person for an approval:
        // only a commit agency's index lists is installed there.
        if (bundle?.update === 'git' && source === undefined && params.spec !== undefined && params.version !== undefined
          && standingOf(text(params.spec), (await readIndex(indexUrl())).index) === 'third-party') {
          return notUpdated(name, bundle.version ?? '', text(params.version), {
            code: 'invalid-spec', diagnostic: `${name} is installed from a directory of its repository, and agency's index does not list ${printable(text(params.spec))}. Nothing was written.`,
          })
        }
        // A bundle installed from a registry: its target is read first, and one agency's index does not list is approved. A spec is refused
        // before anything is read, as the plugin manager refuses one for a registry copy, so a copy never changes its form.
        if (bundle?.update === 'registry' && bundle.version !== undefined && params.spec !== undefined) {
          const to = params.version === undefined ? bundle.version : text(params.version)
          return notUpdated(name, bundle.version, to, { code: 'invalid-spec', diagnostic: registrySpecRefusal(name) })
        }
        if (bundle?.update === 'registry' && bundle.source !== undefined && bundle.version !== undefined) {
          return registryUpdate(name, bundle.source, bundle.version, params, call.signal)
        }
        let version = params.version === undefined ? undefined : text(params.version)
        let asked: UpdateBundleOptions['registry'] = params.registry === undefined ? undefined : text(params.registry)
        if (version === undefined) {
          const listed = await manager().listVersions(name, asked === undefined ? {} : { registry: asked }, call.signal)
          if (listed.status === 'refused') throw new CommandError(listed.problem, listed.reason)
          const newest = listed.versions[0]
          if (newest === undefined) return upToDate(name, listed.installed, `no version of ${name} is newer than ${listed.installed}`)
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

/** Register the verbs, with agency's index as the core's environment names it now, at the start. They leave the command table with this plugin, which is off while the plugin manager is. */
export function apply(ctx: Context): void {
  for (const spec of pluginCommands(ctx, undefined, agencyIndexUrl())) ctx.commands.register(spec)
}
