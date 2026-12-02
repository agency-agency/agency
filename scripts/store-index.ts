// scripts/store-index: agency's curated store index, made from a list of sources and checked against the rules of the curated store.
// Donors: deepseek-ai/deepseek-harness@841f76d3 apps/plugin-market-generator (the index of format 1, run as it is: `src/bin.ts`, and its README "Usage"); Orca's community catalog (stablyai/orca-community-plugins: `cover` and `screenshots` with `alt`, `caption` and `theme`; the publisher is the repository owner, never the manifest's text); VS Code's `categories` and `publisher`; npm's `license` and `bugs`.
// Changed: DSH's generator lists the head of the default branch as a version beside the version tags; agency's index lists version tags only (a version whose commit is no version tag's is dropped, and a source with no version tag fails the build). No donor adds members to a generated index. The generator's index is read back, each plugin's package.json is read at the commit its highest version lists (through packages/agency/repo-facts, without running any code), and the optional members, the `first-party` label and the rules of the store are applied here.
//
// Registry packages: a version of a plugin that an agency-agency repository lists under the name `@agency-agency/<x>` also carries `package`, the built package of the same name and version on the npm registry and its integrity, when the registry has exactly that version and it passes the checks of `registryForm`. DSH's generator lists a registry version as a version of its own (`source.type` npm); agency keeps every `source` a Git repository at a commit and adds the member, so every rule and standing of the Git form is unchanged. The registry filter is the generator's (`generate.ts`: not deprecated, not private, declares a bundle, has a publish time) and the tarball is read and checked by its `npmTarball` (integrity, name, version).
//
// This module is a library: scripts/store-publish makes the index through `build` (on a temporary folder) and publishes it to the store service. No index or source list is committed to this repository.
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MAX_INLINE_ICON_BYTES, parseMarketIndex } from '@agency-agency/plugin-market-index'
import { AGENCY_INDEX_URL } from '../packages/agency/repo-facts/src/agency-index.ts'
import { parseAddress } from '../packages/agency/repo-facts/src/address.ts'
import { gitRefs, type GitOptions } from '../packages/agency/repo-facts/src/git.ts'
import { manifestFacts } from '../packages/agency/repo-facts/src/manifest.ts'
import { resolveRef } from '../packages/agency/repo-facts/src/resolve.ts'
import { readAt } from '../packages/agency/repo-facts/src/read.ts'
import { entryWords, missingEntries, packageEntries } from '../packages/agency/repo-facts/src/build.ts'
import { npmPackument, npmTarball, PUBLIC_NPM_REGISTRY, type FetchLimits, type Packument } from '../apps/plugin-market-generator/src/fetchers.ts'
import { isBundle, isPrivate, type Manifest } from '../apps/plugin-market-generator/src/packages.ts'
import { STORE_SECRET_NAME } from './store-service.ts'

/** The owner whose entries are first-party (repo-facts' `FIRST_PARTY_OWNER`, not imported: its module pulls in the plugin manager). */
const FIRST_PARTY_OWNER = 'agency-agency'
/** The label the index declares for entries of that owner. Display only: a client computes standing from the repository owner. */
export const FIRST_PARTY_LABEL = 'first-party'
const INDEX_TITLE = 'agency'
const INDEX_DESCRIPTION = 'The plugins agency lists.'

/** One failed rule: the entry (or `index`), the rule, and what is wrong; `source`, the repository it is about, when one is. */
export interface Problem {
  readonly entry: string
  readonly rule: string
  readonly message: string
  readonly source?: string
}

export const describeProblem = (problem: Problem): string => `store-index: ${problem.entry}: ${problem.rule}: ${problem.message}`

type Json = Record<string, unknown>
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)
const asArray = (value: unknown): unknown[] => Array.isArray(value) ? value : []

/** The owner and repository of a GitHub address, else undefined. */
function githubRepository(address: string): { owner: string; repo: string } | undefined {
  if (!URL.canParse(address)) return undefined
  const url = new URL(address)
  if (url.hostname !== 'github.com') return undefined
  const [owner, repo] = url.pathname.split('/').filter(part => part !== '')
  return owner === undefined || repo === undefined ? undefined : { owner, repo: repo.replace(/\.git$/u, '') }
}

/** The owner a repository address names: the first path segment, on any host. */
function ownerOf(address: string): string | undefined {
  return URL.canParse(address) ? new URL(address).pathname.split('/').find(part => part !== '') : undefined
}

const isFirstParty = (address: string): boolean => ownerOf(address)?.toLowerCase() === FIRST_PARTY_OWNER

/** The npm scope that belongs to the organisation: a package `@agency-agency/<x>` is first-party only from a repository of the organisation. */
export const FIRST_PARTY_SCOPE = `@${FIRST_PARTY_OWNER}/`
const inFirstPartyScope = (name: string): boolean => name.startsWith(FIRST_PARTY_SCOPE) && name.length > FIRST_PARTY_SCOPE.length && !name.slice(FIRST_PARTY_SCOPE.length).includes('/')
/** What npm's `dist.integrity` of a package is: a SHA-512 subresource integrity value (64 bytes, base64). */
const SHA512_INTEGRITY = /^sha512-[A-Za-z0-9+/]{86}==$/u

/** The address of `path` in a GitHub repository at `commit`, as raw.githubusercontent.com serves it. */
function rawAddress(github: { owner: string; repo: string }, commit: string, path: string): string {
  return `https://raw.githubusercontent.com/${github.owner}/${github.repo}/${commit}/${path.split('/').map(encodeURIComponent).join('/')}`
}

/** A path a manifest names for an image: relative, inside the repository. */
const safeRelativePath = (path: string): boolean =>
  path !== '' && !path.startsWith('/') && !path.includes('\\') && !/[\u0000-\u001f\u007f]/u.test(path)
  && !path.split('/').some(part => part === '..' || part === '' || part === '.')

/** The most screenshots an entry may carry (Orca's limit). */
export const MAX_SCREENSHOTS = 6

interface Shot {
  readonly path: string
  readonly alt: string
  readonly caption?: string
  readonly theme?: 'light' | 'dark'
}

const nonEmptyText = (value: unknown): value is string => typeof value === 'string' && value.trim() !== ''

/**
 * Read `agency.cover` and `agency.screenshots` of a package.json the way Orca reads its manifest: strictly. A member that
 * is present and wrong is a problem naming it, never silently left out, because a picture without its alt text or with
 * a made-up theme would reach a frontend as the plugin's own words.
 */
function readImages(manifest: Json, problem: (rule: string, message: string) => void): { cover?: Shot; screenshots: Shot[] } {
  const agency = isObject(manifest.agency) ? manifest.agency : {}
  const image = (value: unknown, label: string): Shot | undefined => {
    if (!isObject(value)) { problem('image-shape', `${label} must be an object with a path and an alt text`); return undefined }
    const { path, alt, caption, theme } = value
    if (!nonEmptyText(path)) { problem('image-shape', `${label} needs a path (text inside the repository)`); return undefined }
    if (!nonEmptyText(alt)) { problem('image-shape', `${label} (${path}) needs an alt text`); return undefined }
    if (caption !== undefined && !nonEmptyText(caption)) { problem('image-shape', `${label} (${path}) caption must be text`); return undefined }
    if (theme !== undefined && theme !== 'light' && theme !== 'dark') { problem('image-shape', `${label} (${path}) theme must be light or dark, not ${JSON.stringify(theme)}`); return undefined }
    return { path, alt, ...caption === undefined ? {} : { caption }, ...theme === undefined ? {} : { theme } }
  }
  const cover = agency.cover === undefined ? undefined : image(agency.cover, 'agency.cover')
  let screenshots: Shot[] = []
  if (agency.screenshots !== undefined) {
    if (!Array.isArray(agency.screenshots)) {
      problem('image-shape', 'agency.screenshots must be a list')
    } else if (agency.screenshots.length > MAX_SCREENSHOTS) {
      problem('image-count', `agency.screenshots lists ${String(agency.screenshots.length)} pictures; at most ${String(MAX_SCREENSHOTS)}`)
    } else {
      screenshots = agency.screenshots.flatMap((item: unknown, position) => image(item, `agency.screenshots[${String(position)}]`) ?? [])
    }
  }
  return { ...cover === undefined ? {} : { cover }, screenshots }
}

/** The entries of a generated index that this script decorates: the raw plugin objects. */
function plugins(document: Json): Json[] {
  return asArray(document.plugins).filter(isObject)
}

const nameOf = (plugin: Json, position: number): string => typeof plugin.name === 'string' ? plugin.name : `plugins[${String(position)}]`

/** The version a plugin's display fields and optional members come from: the first the generator lists, the highest. */
function listedVersion(plugin: Json): { address: string; commit: string } | undefined {
  const source = asArray(plugin.versions).filter(isObject)[0]?.source
  if (!isObject(source) || source.type !== 'git' || typeof source.url !== 'string' || typeof source.commit !== 'string') return undefined
  return { address: source.url, commit: source.commit }
}

export interface DecorateOptions {
  /** Git transports and deadline for the reads; tests allow `file`. */
  readonly git?: GitOptions
}

/**
 * Add the optional members to a generated index: the `first-party` label, and per plugin `publisher`, `license`, `bugs`, `categories`, `cover`, `screenshots` and `changelog`.
 * @param generated - the generator's index document; it is not changed.
 * @param options - the Git settings of the reads.
 * @returns the decorated document, the problems met while reading a plugin's repository (each fails the build), and the warnings: members left out because they were unusable.
 */
export async function decorate(generated: unknown, options: DecorateOptions = {}): Promise<{ document: Json; problems: Problem[]; warnings: string[] }> {
  const problems: Problem[] = []
  const warnings: string[] = []
  const document = structuredClone(generated) as Json
  if (!isObject(document)) return { document: {}, problems: [{ entry: 'index', rule: 'format', message: 'the generated index is not an object' }], warnings }
  const metadata = isObject(document.metadata) ? document.metadata : {}
  const labels = isObject(metadata.labels) ? metadata.labels : {}
  document.metadata = { ...metadata, labels: { ...labels, [FIRST_PARTY_LABEL]: { title: 'First-party' } } }
  const decorated: Json[] = []
  for (const [position, plugin] of plugins(document).entries()) {
    const name = nameOf(plugin, position)
    const listed = listedVersion(plugin)
    const problem = (rule: string, message: string): void => { problems.push({ entry: name, rule, message, ...listed === undefined ? {} : { source: listed.address } }) }
    const warn = (message: string): void => { warnings.push(`store-index: ${name}: ${message}`) }
    const owner = listed === undefined ? undefined : ownerOf(listed.address)
    const extra: Json = {}
    if (listed !== undefined && owner !== undefined) {
      extra.publisher = owner
      try {
        const first = await readAt(listed.address, listed.commit, ['package.json', 'CHANGELOG.md'], options.git)
        const manifest = first.get('package.json')
        if (manifest === undefined) {
          problem('manifest', `no package.json at ${listed.commit}`)
        } else {
          const facts = manifestFacts(manifest)
          const written = JSON.parse(new TextDecoder().decode(manifest)) as Json
          const github = githubRepository(listed.address)
          // npm's and VS Code's members are read the way they read them: leniently. One that is unusable is left out, and said.
          const license = facts.license?.trim()
          if (license !== undefined && license !== '') extra.license = license
          else if (written.license !== undefined) warn(`license ${JSON.stringify(written.license)} is not text; it is left out`)
          if (facts.bugs !== undefined && /^https?:\/\//u.test(facts.bugs)) extra.bugs = facts.bugs
          else if (written.bugs !== undefined) warn(`bugs ${JSON.stringify(written.bugs)} is not an http(s) address; it is left out`)
          const categories = facts.categories.map(category => category.trim()).filter(category => category !== '')
          if (Array.isArray(written.categories) ? categories.length < written.categories.length : written.categories !== undefined) {
            warn(`categories ${JSON.stringify(written.categories)} holds something that is not text; only the text is kept`)
          }
          if (categories.length > 0) extra.categories = [...new Set(categories)]
          // agency's own members are read strictly.
          const { cover, screenshots } = readImages(written, problem)
          const images = [...cover === undefined ? [] : [cover], ...screenshots]
          for (const image of images) {
            if (!safeRelativePath(image.path)) problem('image-path', `${image.path} is not a path inside the repository`)
          }
          if (images.length > 0 && github === undefined) problem('image-host', 'cover and screenshots are turned into addresses at the commit, which this script knows for github.com only')
          if (github !== undefined && !problems.some(found => found.entry === name)) {
            if (images.length > 0) {
              const files = await readAt(listed.address, listed.commit, [...new Set(images.map(image => image.path))], options.git)
              for (const image of images) if (files.get(image.path) === undefined) problem('image-missing', `${image.path} is not a file at ${listed.commit}`)
            }
            if (!problems.some(found => found.entry === name)) {
              if (cover !== undefined) extra.cover = { url: rawAddress(github, listed.commit, cover.path), alt: cover.alt }
              if (screenshots.length > 0) {
                extra.screenshots = screenshots.map(shot => ({
                  url: rawAddress(github, listed.commit, shot.path), alt: shot.alt,
                  ...shot.caption === undefined ? {} : { caption: shot.caption }, ...shot.theme === undefined ? {} : { theme: shot.theme },
                }))
              }
            }
            if (first.get('CHANGELOG.md') !== undefined) extra.changelog = rawAddress(github, listed.commit, 'CHANGELOG.md')
          }
        }
      } catch (error) {
        problem('read', (error as Error).message)
      }
    }
    const own = isObject(plugin.metadata) ? plugin.metadata : {}
    const given = asArray(own.labels).filter((label): label is string => typeof label === 'string')
    const withLabel = listed !== undefined && isFirstParty(listed.address) && !given.includes(FIRST_PARTY_LABEL)
    decorated.push({ ...plugin, ...extra, ...withLabel ? { metadata: { ...own, labels: [...given, FIRST_PARTY_LABEL] } } : {} })
  }
  document.plugins = decorated
  return { document, problems, warnings }
}

/** The addresses of store/sources.txt: one per line, blank lines and `#` lines ignored. */
export function parseSources(contents: string): string[] {
  return contents.split(/\r?\n/u).map(line => line.trim()).filter(line => line !== '' && !line.startsWith('#'))
}

const isHttps = (value: unknown): boolean => typeof value === 'string' && URL.canParse(value) && new URL(value).protocol === 'https:'

/** What is wrong with the `package` member of one version, in words; none when it is as the publisher writes it. */
function packageProblems(name: string, source: Json, member: unknown): string[] {
  const found: string[] = []
  if (!inFirstPartyScope(name)) found.push(`package is for a plugin named ${FIRST_PARTY_SCOPE}<x>, not ${name}`)
  if (typeof source.url !== 'string' || !isFirstParty(source.url)) found.push(`package is only for a version of a repository of ${FIRST_PARTY_OWNER}`)
  if (!isObject(member)) return [...found, 'package must be {"type": "npm", "integrity": "sha512-..."}']
  if (member.type !== 'npm') found.push(`package.type must be "npm", not ${JSON.stringify(member.type)}`)
  if (typeof member.integrity !== 'string' || !SHA512_INTEGRITY.test(member.integrity)) found.push(`package.integrity must be a sha512- value, not ${JSON.stringify(member.integrity)}`)
  for (const other of Object.keys(member).filter(key => key !== 'type' && key !== 'integrity')) found.push(`package has a member ${JSON.stringify(other)}: it carries type and integrity only (it never names a registry)`)
  return found
}

/**
 * The rules of the curated store, with no network.
 * @param contents - the text of an index file.
 * @param sources - the addresses of store/sources.txt, or undefined to skip the check that each entry comes from one.
 * @returns every problem found; none means the index passes.
 */
export function checkIndex(contents: string, sources?: readonly string[]): Problem[] {
  const problems: Problem[] = []
  let document: unknown
  try {
    document = JSON.parse(contents)
  } catch (error) {
    return [{ entry: 'index', rule: 'parse', message: `not JSON: ${(error as Error).message}` }]
  }
  try {
    parseMarketIndex(document, AGENCY_INDEX_URL)
  } catch (error) {
    return [{ entry: 'index', rule: 'parse', message: (error as Error).message }]
  }
  const labelDeclared = isObject((document as Json).metadata) && isObject(((document as Json).metadata as Json).labels)
    && Object.hasOwn(((document as Json).metadata as Json).labels as Json, FIRST_PARTY_LABEL)
  if (!labelDeclared) problems.push({ entry: 'index', rule: 'first-party-label', message: `the ${FIRST_PARTY_LABEL} label is not declared in metadata.labels` })
  const known = new Set(sources?.map(source => source.replace(/\.git$/u, '').toLowerCase()))
  for (const [position, plugin] of plugins(document as Json).entries()) {
    const name = nameOf(plugin, position)
    const versions = asArray(plugin.versions).filter(isObject)
    const from = isObject(versions[0]?.source) && typeof versions[0].source.url === 'string' ? versions[0].source.url : undefined
    const problem = (rule: string, message: string): void => { problems.push({ entry: name, rule, message, ...from === undefined ? {} : { source: from } }) }
    let owner: string | undefined
    const sourceOwners = new Set<string | undefined>()
    for (const version of versions) {
      const label = `version ${typeof version.version === 'string' ? version.version : '?'}`
      const source = isObject(version.source) ? version.source : {}
      if (source.type !== 'git') {
        problem('git-source', `${label} is not a Git repository (source.type ${JSON.stringify(source.type)})`)
        continue
      }
      // A commit that is not a full lowercase 40-hex one fails the lifted parser above, which names the member.
      if (source.path !== undefined) problem('root', `${label} names a path (${JSON.stringify(source.path)}): the repository root only, because the account cannot carry a subdirectory`)
      if (version.engines !== undefined) problem('no-engines', `${label} declares engines (${JSON.stringify(version.engines)}): agency is unversioned, so a range would be compared with DSH's number`)
      if (version.package !== undefined) for (const message of packageProblems(name, source, version.package)) problem('package', `${label}: ${message}`)
      if (typeof source.url === 'string') {
        sourceOwners.add(ownerOf(source.url)?.toLowerCase())
        owner ??= ownerOf(source.url)
        if (sources !== undefined && !known.has(source.url.replace(/\.git$/u, '').toLowerCase())) problem('listed-source', `${source.url} is not in store/sources.txt`)
      }
    }
    if (inFirstPartyScope(name) && [...sourceOwners].some(found => found !== FIRST_PARTY_OWNER)) {
      problem('scope-owner', `the name is in the ${FIRST_PARTY_SCOPE} scope, which only repositories of ${FIRST_PARTY_OWNER} may use (a plugin cannot call itself first-party), and it comes from ${[...sourceOwners].filter(found => found !== FIRST_PARTY_OWNER).map(found => String(found)).join(', ')}`)
    }
    const url = typeof (versions[0]?.source as Json | undefined)?.url === 'string' ? (versions[0]?.source as Json).url as string : undefined
    if (url !== undefined) {
      const labels = isObject(plugin.metadata) ? asArray(plugin.metadata.labels) : []
      if (isFirstParty(url) !== labels.includes(FIRST_PARTY_LABEL)) {
        problem('first-party-label', isFirstParty(url) ? `a repository of ${FIRST_PARTY_OWNER} lacks the ${FIRST_PARTY_LABEL} label` : `the ${FIRST_PARTY_LABEL} label is on a repository that ${FIRST_PARTY_OWNER} does not own`)
      }
      if (plugin.publisher !== ownerOf(url)) problem('publisher', `publisher ${JSON.stringify(plugin.publisher)} is not the repository owner ${JSON.stringify(ownerOf(url))}`)
    }
    if (plugin.license !== undefined && (typeof plugin.license !== 'string' || plugin.license === '')) problem('license', 'must be text')
    if (plugin.bugs !== undefined && !/^https?:\/\//u.test(String(plugin.bugs))) problem('bugs', 'must be an http(s) address')
    if (plugin.categories !== undefined && (!Array.isArray(plugin.categories) || plugin.categories.some(category => typeof category !== 'string'))) problem('categories', 'must be a list of text')
    if (plugin.changelog !== undefined && !isHttps(plugin.changelog)) problem('changelog', 'must be an https address')
    const images = [...isObject(plugin.cover) ? [plugin.cover] : [], ...asArray(plugin.screenshots).filter(isObject)]
    if (plugin.cover !== undefined && !isObject(plugin.cover)) problem('cover', 'must be {url, alt}')
    if (plugin.screenshots !== undefined && !Array.isArray(plugin.screenshots)) problem('screenshots', 'must be a list')
    if (asArray(plugin.screenshots).length > MAX_SCREENSHOTS) problem('image-count', `${String(asArray(plugin.screenshots).length)} screenshots; at most ${String(MAX_SCREENSHOTS)}`)
    // An address in an entry names the commit its version pins, so a published entry never changes under a frontend.
    const first = isObject(versions[0]?.source) ? versions[0].source : {}
    const home = typeof first.url === 'string' ? githubRepository(first.url) : undefined
    const pins = (address: unknown): boolean => home !== undefined && typeof first.commit === 'string' && typeof address === 'string'
      && address.startsWith(`https://raw.githubusercontent.com/${home.owner}/${home.repo}/${first.commit}/`)
    for (const [label, address] of [...images.map(image => ['image', image.url] as const), ...plugin.changelog === undefined ? [] : [['changelog', plugin.changelog] as const]]) {
      if (typeof address === 'string' && !pins(address)) problem('pin', `${label} ${address} is not an address at the commit the entry lists (raw.githubusercontent.com/<owner>/<repo>/${String(first.commit)}/...)`)
    }
    for (const image of images) {
      if (!isHttps(image.url) || typeof image.alt !== 'string' || image.alt === '') problem('image', `an image needs an https url and an alt text (${JSON.stringify(image)})`)
      if (image.theme !== undefined && image.theme !== 'light' && image.theme !== 'dark') problem('image', `theme must be light or dark (${JSON.stringify(image.theme)})`)
    }
  }
  return problems
}

/** The limits of a read of the registry: the generator's own (`cli.ts`). */
const REGISTRY_LIMITS: FetchLimits = { timeoutMs: 30_000, maxTarballBytes: 64 * 1024 * 1024 }

export interface RegistryOptions {
  /** The registry's address (`https://registry.npmjs.org/`); tests give a loopback stand-in. */
  readonly registry?: string
  /** Receives each line about a version that is listed without its registry form, and each that is listed with it. */
  readonly warn?: (message: string) => void
}

/** Why a manifest, from the registry's document or from the tarball, keeps a version from being installed in one step; none when it may be. */
function manifestReasons(manifest: Manifest & { readonly scripts?: unknown }): string[] {
  const why: string[] = []
  if (typeof manifest.deprecated === 'string' && manifest.deprecated !== '') why.push('it is deprecated')
  if (isPrivate(manifest)) why.push('it is private')
  if (!isBundle(manifest)) why.push('it declares no agency.bundle')
  if (isObject(manifest.engines) && manifest.engines.agency !== undefined) why.push(`it declares engines.agency (${JSON.stringify(manifest.engines.agency)}): agency is unversioned`)
  const peers = isObject(manifest.peerDependencies) ? Object.entries(manifest.peerDependencies).filter(([peer, range]) => peer.startsWith(FIRST_PARTY_SCOPE) && range !== '*') : []
  if (peers.length > 0) why.push(`it has a peer dependency on ${peers.map(([peer, range]) => `${peer}@${String(range)}`).join(', ')}: only "*" is allowed on an agency package`)
  const scripts = isObject(manifest.scripts) ? manifest.scripts : {}
  const installs = ['preinstall', 'install', 'postinstall'].filter(script => scripts[script] !== undefined)
  if (installs.length > 0) why.push(`it declares ${installs.join(', ')}: an install script is not run for a listed package`)
  return why
}

/** A read that failed for a reason that says nothing about the package: the network, a deadline, the registry's own failure. */
function unreadable(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return error instanceof TypeError || (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError'))
    || /answered HTTP (?:5\d\d|429|408|401|403)\b/u.test(message) || error instanceof SyntaxError
}

/**
 * Whether one listed version has a registry form.
 * @returns its integrity; or the words for why it has none; or `read` when the registry could not be read, which is not an answer about the version.
 */
async function registryForm(name: string, version: string, packument: Packument | undefined): Promise<{ integrity: string } | { why: string } | { read: string }> {
  if (packument === undefined) return { why: `the registry has no package ${name}` }
  const entry = packument.versions?.[version]
  if (!isObject(entry)) return { why: `the registry has no version ${version}` }
  const first = manifestReasons(entry as Manifest)
  if (first.length > 0) return { why: first.join('; ') }
  const published = packument.time?.[version]
  if (typeof published !== 'string' || Number.isNaN(Date.parse(published))) return { why: 'the registry gives it no publish time' }
  const integrity = (entry.dist as { integrity?: unknown } | undefined)?.integrity
  if (typeof integrity !== 'string' || !SHA512_INTEGRITY.test(integrity)) return { why: 'its registry integrity is not a sha512- value' }
  let tarball
  try {
    tarball = await npmTarball(name, version, entry.dist as { tarball?: unknown; integrity?: unknown } | undefined, REGISTRY_LIMITS)
  } catch (error) {
    return unreadable(error) ? { read: (error as Error).message } : { why: (error as Error).message }
  }
  const second = manifestReasons(tarball.manifest)
  if (second.length > 0) return { why: `its tarball's package.json: ${second.join('; ')}` }
  const missing = missingEntries(packageEntries(tarball.manifest), file => tarball.files.file(file) !== undefined)
  if (missing.length > 0) return { why: `its tarball holds no file for ${entryWords(missing)}, so it would install and not start` }
  return { integrity }
}

/**
 * Add `package` to each version of an `agency-agency` repository's plugin named `@agency-agency/<x>` that the registry has, as the built package of the same name and version.
 * A version that fails a check gets none and is named; a registry that cannot be read is a `read` problem, which stops the run (the current index stays).
 * @param document - the decorated index document; it is not changed.
 * @returns the document, and the problems.
 */
export async function addRegistryForms(document: Json, options: RegistryOptions = {}): Promise<{ document: Json; problems: Problem[] }> {
  const problems: Problem[] = []
  const warn = options.warn ?? ((message: string) => { console.error(message) })
  const registry = (options.registry ?? PUBLIC_NPM_REGISTRY).replace(/\/*$/u, '/')
  const out: Json[] = []
  for (const plugin of plugins(document)) {
    const name = typeof plugin.name === 'string' ? plugin.name : ''
    const listed = listedVersion(plugin)
    if (listed === undefined || !isFirstParty(listed.address) || !inFirstPartyScope(name)) { out.push(plugin); continue }
    let packument: Packument | undefined
    let stopped = false
    try {
      packument = await npmPackument(registry, name, REGISTRY_LIMITS)
    } catch (error) {
      if (!/registry answered HTTP 404$/u.test((error as Error).message)) {
        problems.push({ entry: name, rule: 'read', message: `the registry ${registry} could not be read: ${(error as Error).message}`, source: listed.address })
        stopped = true
      }
    }
    if (stopped) { out.push(plugin); continue }
    const versions: Json[] = []
    for (const version of asArray(plugin.versions).filter(isObject)) {
      const number = typeof version.version === 'string' ? version.version : ''
      const found = await registryForm(name, number, packument)
      if ('read' in found) {
        problems.push({ entry: name, rule: 'read', message: `the registry ${registry} could not be read: ${found.read}`, source: listed.address })
        versions.push(version)
      } else if ('why' in found) {
        warn(`store-index: listed ${name} ${number} without its registry form: ${found.why}`)
        versions.push(version)
      } else {
        warn(`store-index: listed ${name} ${number} with its registry form (${found.integrity})`)
        versions.push({ ...version, package: { type: 'npm', integrity: found.integrity } })
      }
    }
    out.push({ ...plugin, versions })
  }
  return { document: { ...document, plugins: out }, problems }
}

/** The root of the repository this script is in. */
export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

/** The address of a repository as the rules compare it: no `.git`, no trailing slash, no letter case. */
export const sameRepository = (address: string): string => address.replace(/\/+$/u, '').replace(/\.git$/u, '').toLowerCase()

/** Why a commit of a source is not listed, as far as its package.json says. */
async function whyUnlisted(address: string, commit: string, git: GitOptions | undefined): Promise<string> {
  try {
    const manifest = (await readAt(address, commit, ['package.json'], git)).get('package.json')
    if (manifest === undefined) return 'it has no package.json'
    const facts = manifestFacts(manifest)
    if (facts.dshBundle && !facts.agencyBundle) return 'its package declares dsh.bundle and no agency.bundle: it is a DSH plugin, which agency does not install'
    if (!facts.agencyBundle) return 'its package does not declare agency.bundle'
    return 'it is private, or its version differs from its tag, or its package has another name than the other versions'
  } catch (error) {
    return `its package.json could not be read (${(error as Error).message})`
  }
}

/** The repository that lists a plugin named `name` other than `source`, if one does: the generator keeps the first source that lists a name and drops the later ones. */
function otherListing(document: Json, name: string, source: string): string | undefined {
  for (const plugin of plugins(document)) {
    if (plugin.name !== name) continue
    for (const version of asArray(plugin.versions).filter(isObject)) {
      const from = isObject(version.source) ? version.source.url : undefined
      if (typeof from === 'string' && sameRepository(from) !== sameRepository(source)) return from
    }
  }
  return undefined
}

/** The name a source's package at `commit` has and the repository that already lists it, when the generator dropped the source for that reason. */
async function nameTakenBy(document: Json, source: string, commit: string, git: GitOptions | undefined): Promise<{ name: string; by: string } | undefined> {
  try {
    const manifest = (await readAt(source, commit, ['package.json'], git)).get('package.json')
    const name = manifest === undefined ? undefined : manifestFacts(manifest).name
    const by = name === undefined ? undefined : otherListing(document, name, source)
    return name === undefined || by === undefined ? undefined : { name, by }
  } catch {
    return undefined
  }
}

/**
 * Every source must be listed as it is installed by pointing at it: it must give at least one entry, and the commit that
 * pointing at the repository installs (the newest release tag, else the default branch's head) must be a listed version.
 * The generator drops a repository or a release that declares no `agency.bundle` with a warning only, so without this
 * a curated plugin would vanish from the index, or its newest release would, in a run that looks successful.
 */
export async function checkSources(document: Json, sources: readonly string[], git: GitOptions | undefined): Promise<Problem[]> {
  const problems: Problem[] = []
  for (const source of sources.filter(line => line.includes('://'))) {
    const commits = new Set(plugins(document).flatMap(plugin => asArray(plugin.versions).filter(isObject)
      .flatMap(version => isObject(version.source) && typeof version.source.url === 'string' && sameRepository(version.source.url) === sameRepository(source) && typeof version.source.commit === 'string' ? [version.source.commit] : [])))
    try {
      const { commit, ref } = await resolveRef(source, undefined, git)
      if (commits.has(commit)) continue
      const taken = await nameTakenBy(document, source, commit, git)
      if (taken !== undefined) {
        problems.push({ entry: source, rule: 'duplicate-name', message: `its package is named ${taken.name}, which ${taken.by} already lists: one name is one repository, and the first source the index reads keeps it (the organisation's repositories, then the approved list in order)`, source })
        continue
      }
      const why = await whyUnlisted(source, commit, git)
      problems.push(commits.size === 0
        ? { entry: source, rule: 'source-empty', message: `the source lists no plugin; what pointing at it installs (${ref}, ${commit}) is not one: ${why}`, source }
        : { entry: source, rule: 'newest-unlisted', message: `${ref} (${commit}), which pointing at the repository installs, is not a listed version: ${why}`, source })
    } catch (error) {
      problems.push({ entry: source, rule: 'read', message: (error as Error).message, source })
    }
  }
  return problems
}

/** A tag that names a release: `vX.Y.Z` or `X.Y.Z`, with a prerelease or build part (the generator's `releaseTag` without its `name@` form, which agency's installs do not read). */
const VERSION_TAG = /^v?(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u

/**
 * Keep the versions that come from a version tag. The generator also lists the head of the default branch as a version; installing it by
 * name would install a commit that `install_bundle owner/repo` (the newest tag) never installs.
 * @param document - the generator's index document; it is not changed.
 * @param sources - the addresses of store/sources.txt.
 * @param git - the Git settings of the reads.
 * @returns the document without the versions of an untagged commit (a plugin left with none is dropped), and a `no-version-tag` problem for each source that has no version tag.
 */
export async function keepVersionTags(document: unknown, sources: readonly string[], git: GitOptions | undefined): Promise<{ document: unknown; problems: Problem[] }> {
  const problems: Problem[] = []
  if (!isObject(document)) return { document, problems }
  const tagged = new Map<string, Set<string>>()
  for (const source of sources.filter(line => line.includes('://'))) {
    try {
      const address = parseAddress(source)
      if (address === undefined) throw new Error(`${source}: not a repository address`)
      const { tags } = await gitRefs(address.url, git ?? {})
      const commits = new Set([...tags].filter(([tag]) => VERSION_TAG.test(tag)).map(([, commit]) => commit))
      tagged.set(sameRepository(source), commits)
      if (commits.size === 0) problems.push({ entry: source, rule: 'no-version-tag', message: `${source} has no version tag, so nothing of it can be listed: push a version tag (vX.Y.Z or X.Y.Z) on the commit to list`, source })
    } catch (error) {
      problems.push({ entry: source, rule: 'read', message: (error as Error).message, source })
    }
  }
  const kept = plugins(document).flatMap((plugin) => {
    const versions = asArray(plugin.versions).filter(isObject).filter((version) => {
      const source = isObject(version.source) ? version.source : {}
      const commits = typeof source.url === 'string' ? tagged.get(sameRepository(source.url)) : undefined
      // A repository that is not a source is left for the `listed-source` rule to name.
      return commits === undefined || (typeof source.commit === 'string' && commits.has(source.commit))
    })
    return versions.length === 0 ? [] : [{ ...plugin, versions }]
  })
  return { document: { ...document, plugins: kept }, problems }
}

export interface BuildOptions extends DecorateOptions {
  /** The npm registry the registry forms are read from; defaults to registry.npmjs.org. */
  readonly registry?: string
  /** Receives each warning (a member left out because it was unusable); defaults to standard error. */
  readonly warn?: (message: string) => void
  /** Runs the generator over `sources`, writing `output` (and `icons/` beside it); returns its exit status. */
  readonly generate?: (sources: string, output: string, cache: string) => number
}

/**
 * The environment the generator runs in. Without `GITHUB_TOKEN` it asks GitHub for nothing, so the index it writes depends only on the
 * repositories: with one, star counts become sort keys that change on every run, and a rate-limited run drops them with a warning.
 * Without the store's publish secret, which the generator has no use for: it reads other people's repositories.
 */
export function generatorEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const { GITHUB_TOKEN: _token, TSX_TSCONFIG_PATH: _config, [STORE_SECRET_NAME]: _secret, ...rest } = env
  return rest
}

/** The generator, as its package starts it. */
function spawnGenerator(sources: string, output: string, cache: string): number {
  const run = spawnSync('pnpm', [
    '-s', '--filter', '@agency-agency/plugin-market-generator', 'start',
    '--input', sources, '--output', output, '--inline-icon-bytes', String(MAX_INLINE_ICON_BYTES), '--title', INDEX_TITLE, '--description', INDEX_DESCRIPTION, '--cache', cache,
  ], { cwd: ROOT, stdio: 'inherit', env: generatorEnvironment(process.env) })
  return run.status ?? 1
}

/** A file name the generator gives an icon under icons/: a content hash and an image extension. */
const GENERATED_ICON = /^[0-9a-f]{16,}\.(?:svg|png|jpe?g|webp)$/u

/**
 * Make the store index.
 * @param root - the folder that holds `store/`.
 * @param options - the generator step and the Git settings, for tests.
 * @returns the problems; the files under `store/` are written only when there are none.
 */
export async function build(root: string, options: BuildOptions = {}): Promise<Problem[]> {
  const store = join(root, 'store')
  const sourcesFile = join(store, 'sources.txt')
  const work = mkdtempSync(join(tmpdir(), 'store-index-'))
  try {
    const output = join(work, 'out', 'index.json')
    mkdirSync(dirname(output), { recursive: true })
    const status = (options.generate ?? spawnGenerator)(sourcesFile, output, join(work, 'cache'))
    if (status !== 0) {
      const message = status === 1
        ? 'the generator could not read every source (each warning above names the source and why), so no index is made'
        : `the generator exited with status ${String(status)} (its message is above), so no index is made`
      return [{ entry: 'index', rule: 'generator', message }]
    }
    const sources = parseSources(readFileSync(sourcesFile, 'utf8'))
    const tagged = await keepVersionTags(JSON.parse(readFileSync(output, 'utf8')), sources, options.git)
    const decorated = await decorate(tagged.document, options)
    const { problems, warnings } = decorated
    problems.unshift(...tagged.problems)
    for (const warning of warnings) (options.warn ?? console.error)(warning)
    const registered = await addRegistryForms(decorated.document, { ...options.registry === undefined ? {} : { registry: options.registry }, ...options.warn === undefined ? {} : { warn: options.warn } })
    const document = registered.document
    problems.push(...registered.problems)
    const contents = `${JSON.stringify(document, null, 2)}\n`
    problems.push(...checkIndex(contents, sources))
    if (problems.length === 0) problems.push(...await checkSources(document, sources, options.git))
    if (problems.length > 0) return problems
    writeFileSync(join(store, 'index.json'), contents)
    const made = join(dirname(output), 'icons')
    const kept = existsSync(made) ? readdirSync(made) : []
    const folder = join(store, 'icons')
    if (kept.length > 0) mkdirSync(folder, { recursive: true })
    for (const file of kept) copyFileSync(join(made, file), join(folder, file))
    if (existsSync(folder)) {
      for (const file of readdirSync(folder)) if (GENERATED_ICON.test(file) && !kept.includes(file)) rmSync(join(folder, file), { force: true })
    }
    return []
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}
