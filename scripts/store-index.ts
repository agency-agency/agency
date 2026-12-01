// scripts/store-index: agency's curated store index, made from store/sources.txt and checked against the rules of the curated store.
// Donors: deepseek-ai/deepseek-harness@841f76d3 apps/plugin-market-generator (the index of format 1, run as it is: `src/bin.ts`, and its README "Usage"); Orca's community catalog (stablyai/orca-community-plugins: `cover` and `screenshots` with `alt`, `caption` and `theme`; the publisher is the repository owner, never the manifest's text); VS Code's `categories` and `publisher`; npm's `license` and `bugs`.
// Changed: no donor adds members to a generated index. The generator's index is read back, each plugin's package.json is read at the commit its highest version lists (through packages/agency/repo-facts, without running any code), and the optional members, the `first-party` label and the rules of the store are applied here.
//
// Usage: scripts/store-index            write store/index.json (and store/icons/) from store/sources.txt
//        scripts/store-index --check    check the committed store/index.json without the network
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseMarketIndex } from '@agency-agency/plugin-market-index'
import { AGENCY_INDEX_URL } from '../packages/agency/repo-facts/src/agency-index.ts'
import type { GitOptions } from '../packages/agency/repo-facts/src/git.ts'
import { manifestFacts } from '../packages/agency/repo-facts/src/manifest.ts'
import { readAt } from '../packages/agency/repo-facts/src/read.ts'

/** The owner whose entries are first-party (repo-facts' `FIRST_PARTY_OWNER`, not imported: its module pulls in the plugin manager). */
const FIRST_PARTY_OWNER = 'agency-agency'
/** The label the index declares for entries of that owner. Display only: a client computes standing from the repository owner. */
export const FIRST_PARTY_LABEL = 'first-party'
const INDEX_TITLE = 'agency'
const INDEX_DESCRIPTION = 'The plugins agency lists.'

/** One failed rule: the entry (or `index`), the rule, and what is wrong. */
export interface Problem {
  readonly entry: string
  readonly rule: string
  readonly message: string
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

/** The address of `path` in a GitHub repository at `commit`, as raw.githubusercontent.com serves it. */
function rawAddress(github: { owner: string; repo: string }, commit: string, path: string): string {
  return `https://raw.githubusercontent.com/${github.owner}/${github.repo}/${commit}/${path.split('/').map(encodeURIComponent).join('/')}`
}

/** A path a manifest names for an image: relative, inside the repository. */
const safeRelativePath = (path: string): boolean =>
  path !== '' && !path.startsWith('/') && !path.includes('\\') && !path.split('/').some(part => part === '..' || part === '' || part === '.')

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

const text = new TextDecoder()

/**
 * Add the optional members to a generated index: the `first-party` label, and per plugin `publisher`, `license`, `bugs`, `categories`, `cover`, `screenshots` and `changelog`.
 * @param generated - the generator's index document; it is not changed.
 * @param options - the Git settings of the reads.
 * @returns the decorated document, and the problems met while reading a plugin's repository.
 */
export async function decorate(generated: unknown, options: DecorateOptions = {}): Promise<{ document: Json; problems: Problem[] }> {
  const problems: Problem[] = []
  const document = structuredClone(generated) as Json
  if (!isObject(document)) return { document: {}, problems: [{ entry: 'index', rule: 'format', message: 'the generated index is not an object' }] }
  const metadata = isObject(document.metadata) ? document.metadata : {}
  const labels = isObject(metadata.labels) ? metadata.labels : {}
  document.metadata = { ...metadata, labels: { ...labels, [FIRST_PARTY_LABEL]: { title: 'First-party' } } }
  const decorated: Json[] = []
  for (const [position, plugin] of plugins(document).entries()) {
    const name = nameOf(plugin, position)
    const problem = (rule: string, message: string): void => { problems.push({ entry: name, rule, message }) }
    const listed = listedVersion(plugin)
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
          const github = githubRepository(listed.address)
          if (facts.license !== undefined) extra.license = facts.license
          if (facts.bugs !== undefined && /^https?:\/\//u.test(facts.bugs)) extra.bugs = facts.bugs
          if (facts.categories.length > 0) extra.categories = [...facts.categories]
          const images = [...facts.cover === undefined ? [] : [facts.cover], ...facts.screenshots]
          for (const image of images) {
            if (!safeRelativePath(image.path)) problem('image-path', `${image.path} is not a path inside the repository`)
          }
          if (images.length > 0 && github === undefined) problem('image-host', 'cover and screenshots are turned into addresses at the commit, which this script knows for github.com only')
          if (github !== undefined && !problems.some(found => found.entry === name)) {
            if (images.length > 0) {
              const files = await readAt(listed.address, listed.commit, images.map(image => image.path), options.git)
              for (const image of images) if (files.get(image.path) === undefined) problem('image-missing', `${image.path} is not a file at ${listed.commit}`)
            }
            if (facts.cover !== undefined) extra.cover = { url: rawAddress(github, listed.commit, facts.cover.path), alt: facts.cover.alt }
            if (facts.screenshots.length > 0) {
              extra.screenshots = facts.screenshots.map(shot => ({
                url: rawAddress(github, listed.commit, shot.path), alt: shot.alt,
                ...shot.caption === undefined ? {} : { caption: shot.caption }, ...shot.theme === undefined ? {} : { theme: shot.theme },
              }))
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
  return { document, problems }
}

/** The addresses of store/sources.txt: one per line, blank lines and `#` lines ignored. */
export function parseSources(contents: string): string[] {
  return contents.split(/\r?\n/u).map(line => line.trim()).filter(line => line !== '' && !line.startsWith('#'))
}

const isHttps = (value: unknown): boolean => typeof value === 'string' && URL.canParse(value) && new URL(value).protocol === 'https:'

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
    const problem = (rule: string, message: string): void => { problems.push({ entry: name, rule, message }) }
    const versions = asArray(plugin.versions).filter(isObject)
    let owner: string | undefined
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
      if (typeof source.url === 'string') {
        owner ??= ownerOf(source.url)
        if (sources !== undefined && !known.has(source.url.replace(/\.git$/u, '').toLowerCase())) problem('listed-source', `${source.url} is not in store/sources.txt`)
      }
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
    for (const image of images) {
      if (!isHttps(image.url) || typeof image.alt !== 'string' || image.alt === '') problem('image', `an image needs an https url and an alt text (${JSON.stringify(image)})`)
      if (image.theme !== undefined && image.theme !== 'light' && image.theme !== 'dark') problem('image', `theme must be light or dark (${JSON.stringify(image.theme)})`)
    }
  }
  return problems
}

/** The root of the repository this script is in. */
export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

export interface BuildOptions extends DecorateOptions {
  /** Runs the generator over `sources`, writing `output` (and `icons/` beside it); returns its exit status. */
  readonly generate?: (sources: string, output: string, cache: string) => number
}

/** The generator, as its package starts it. */
function spawnGenerator(sources: string, output: string, cache: string): number {
  const run = spawnSync('pnpm', [
    '-s', '--filter', '@agency-agency/plugin-market-generator', 'start',
    '--input', sources, '--output', output, '--title', INDEX_TITLE, '--description', INDEX_DESCRIPTION, '--cache', cache,
  ], { cwd: ROOT, stdio: 'inherit', env: { ...process.env, TSX_TSCONFIG_PATH: undefined } })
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
    if (status !== 0) return [{ entry: 'index', rule: 'generator', message: `the generator exited with status ${String(status)}` }]
    const { document, problems } = await decorate(JSON.parse(readFileSync(output, 'utf8')), options)
    const contents = `${JSON.stringify(document, null, 2)}\n`
    problems.push(...checkIndex(contents, parseSources(readFileSync(sourcesFile, 'utf8'))))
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

/** Check the committed index and source list of `root`, with no network. */
export function checkCommitted(root: string): Problem[] {
  const store = join(root, 'store')
  if (!existsSync(join(store, 'index.json'))) return [{ entry: 'index', rule: 'missing', message: 'store/index.json does not exist' }]
  return checkIndex(readFileSync(join(store, 'index.json'), 'utf8'), parseSources(readFileSync(join(store, 'sources.txt'), 'utf8')))
}

async function main(argv: readonly string[]): Promise<number> {
  const check = argv.includes('--check')
  if (argv.some(arg => arg !== '--check')) {
    console.error('usage: scripts/store-index [--check]')
    return 2
  }
  const problems = check ? checkCommitted(ROOT) : await build(ROOT)
  for (const problem of problems) console.error(describeProblem(problem))
  if (problems.length > 0) return 1
  const document = JSON.parse(readFileSync(join(ROOT, 'store', 'index.json'), 'utf8')) as Json
  console.log(`store-index: ${check ? 'ok' : 'wrote store/index.json'} (${String(plugins(document).length)} plugin(s))`)
  return 0
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = await main(process.argv.slice(2))
