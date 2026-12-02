// scripts/store-publish: scan the agency-agency organisation, read the approved list from the store service, make the index and publish it; approve and remove a third-party repository.
// Donors: scripts/store-index.ts (this repository: `build`, the index made from a list of sources, run as it is on a temporary list), packages/agency/repo-facts (`resolveRef`, `readAt`, `manifestFacts`: the newest version tag of a repository and its package.json at that commit, read without running anything), and deepseek-ai/deepseek-harness@841f76d3 apps/plugin-market-generator (the index of format 1, through `build`). GitHub's REST API (`GET /orgs/{org}/repos`, `GET /repos/{owner}/{repo}`) for the scan, read-only.
// Changed: new. No donor scans an organisation or writes to a service.
//
// Two kinds of failure are kept apart:
//   a definite answer about a source (gone, private, no version tag, no agency.bundle, "private": true, and for an approved source a rule of the curated store it breaks): the source is left out, named, the rest is published and the run ends red;
//   a source that could not be read (network, rate limit, deadline, the service): nothing is published and the current index stays.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseAddress } from '../packages/agency/repo-facts/src/address.ts'
import { RepoFactsError } from '../packages/agency/repo-facts/src/error.ts'
import type { GitOptions } from '../packages/agency/repo-facts/src/git.ts'
import { manifestFacts } from '../packages/agency/repo-facts/src/manifest.ts'
import { readAt } from '../packages/agency/repo-facts/src/read.ts'
import { resolveRef } from '../packages/agency/repo-facts/src/resolve.ts'
import { build, describeProblem, parseSources, sameRepository, type BuildOptions, type Problem } from './store-index.ts'
import { readDocument, storeAddress, storeSecret, STORE_ADDRESS_ENV, STORE_SECRET_NAME, StoreServiceError, writeDocument, type StoreClientOptions } from './store-service.ts'

/** The organisation whose public repositories are scanned; its plugins are first-party. */
export const ORGANISATION = 'agency-agency'

const GITHUB_API = 'https://api.github.com'
const PAGE_SIZE = 100
const REQUEST_TIMEOUT_MS = 30000

/** What is known of one source. `unreadable` is not an answer about the source. */
export type Verdict =
  | { readonly kind: 'listed'; readonly source: string; readonly ref: string; readonly commit: string }
  | { readonly kind: 'passed'; readonly source: string; readonly reason: string }
  | { readonly kind: 'unreadable'; readonly source: string; readonly reason: string }

export interface Context {
  readonly env?: NodeJS.ProcessEnv
  readonly fetch?: typeof fetch
  /** Git transports and deadline of the reads; tests allow `file`. */
  readonly git?: GitOptions
  /** The generator step of `build`, for tests. */
  readonly generate?: BuildOptions['generate']
  /** The npm registry the registry forms of first-party plugins are read from; defaults to registry.npmjs.org, tests give a loopback stand-in. */
  readonly registry?: string
  /** Where output goes; defaults to standard output. */
  readonly log?: (line: string) => void
  readonly timeoutMs?: number
}

const logOf = (context: Context): ((line: string) => void) => context.log ?? ((line) => { console.log(line) })
const envOf = (context: Context): NodeJS.ProcessEnv => context.env ?? process.env

/** Where GitHub's API is: `GITHUB_API_URL` (set on a runner, and by tests), else api.github.com. */
function apiAddress(context: Context): string {
  const given = envOf(context).GITHUB_API_URL?.trim()
  return (given === undefined || given === '' ? GITHUB_API : given).replace(/\/+$/u, '')
}

/** The headers of a read of GitHub's API: the token only when the environment has one; every call works without. */
function apiHeaders(context: Context): Record<string, string> {
  const token = envOf(context).GITHUB_TOKEN?.trim()
  return { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', ...token === undefined || token === '' ? {} : { authorization: `Bearer ${token}` } }
}

class Unreadable extends Error {}

/** One read of GitHub's API. Anything but a success or a plain 404 is a source that could not be read. */
async function api(context: Context, path: string): Promise<{ status: number; body: unknown }> {
  let response: Response
  try {
    response = await (context.fetch ?? fetch)(`${apiAddress(context)}${path}`, { headers: apiHeaders(context), signal: AbortSignal.timeout(context.timeoutMs ?? REQUEST_TIMEOUT_MS) })
  } catch (error) {
    throw new Unreadable(`GitHub's API could not be reached: ${(error as Error).message}`)
  }
  const text = await response.text()
  if (response.status === 404) return { status: 404, body: undefined }
  if (!response.ok) {
    const limited = response.status === 429 || (response.status === 403 && (response.headers.get('x-ratelimit-remaining') === '0' || /rate limit/iu.test(text)))
    throw new Unreadable(limited
      ? `GitHub's API refused the read: rate limit reached (${path}; set GITHUB_TOKEN to raise it)`
      : `GitHub's API answered HTTP ${String(response.status)} for ${path}`)
  }
  try {
    return { status: response.status, body: JSON.parse(text) as unknown }
  } catch {
    throw new Unreadable(`GitHub's API answered something that is not JSON for ${path}`)
  }
}

type Json = Record<string, unknown>
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The owner and repository of a github.com address. */
function githubOf(source: string): { owner: string; repo: string } | undefined {
  if (!URL.canParse(source)) return undefined
  const url = new URL(source)
  if (url.hostname.toLowerCase() !== 'github.com') return undefined
  const [owner, repo] = url.pathname.split('/').filter(part => part !== '')
  return owner === undefined || repo === undefined ? undefined : { owner, repo: repo.replace(/\.git$/u, '') }
}

/**
 * Judge one source: does it list, and if not, is that a definite answer or an unreadable one?
 * @param source - a repository address.
 * @param context - the environment, fetch and Git settings.
 * @param checkVisibility - for an approved source on github.com, ask GitHub's API first whether the repository is gone or private (the organisation scan lists public repositories only).
 */
export async function judgeSource(source: string, context: Context = {}, checkVisibility = false): Promise<Verdict> {
  const passed = (reason: string): Verdict => ({ kind: 'passed', source, reason })
  const unreadable = (reason: string): Verdict => ({ kind: 'unreadable', source, reason })
  let parsed
  try {
    parsed = parseAddress(source)
  } catch (error) {
    return passed((error as Error).message)
  }
  if (parsed === undefined) return passed('it is not a repository address')
  if (parsed.ref !== undefined) return passed('it names a ref; a source is a repository (agency lists its newest version tag)')
  const github = githubOf(parsed.url)
  if (checkVisibility && github !== undefined) {
    try {
      const { status, body } = await api(context, `/repos/${encodeURIComponent(github.owner)}/${encodeURIComponent(github.repo)}`)
      if (status === 404) return passed('the repository does not exist, or it is private')
      if (isObject(body) && body.private === true) return passed('the repository is private')
    } catch (error) {
      return unreadable((error as Error).message)
    }
  }
  let resolved
  try {
    resolved = await resolveRef(source, undefined, context.git)
  } catch (error) {
    // An empty repository has no commit, so no tag either: that is an answer. Every other failure is no answer.
    if (error instanceof RepoFactsError && /has no HEAD commit/u.test(error.message)) return passed('it has no commit, so no version tag')
    return unreadable((error as Error).message)
  }
  if (resolved.kind !== 'tag') return passed('it has no version tag (push vX.Y.Z or X.Y.Z on the commit to list)')
  let bytes: Uint8Array | undefined
  try {
    bytes = (await readAt(source, resolved.commit, ['package.json'], context.git)).get('package.json')
  } catch (error) {
    return unreadable((error as Error).message)
  }
  if (bytes === undefined) return passed(`${resolved.ref} has no package.json`)
  let facts
  let written: unknown
  try {
    facts = manifestFacts(bytes)
    written = JSON.parse(new TextDecoder().decode(bytes))
  } catch (error) {
    return passed(`${resolved.ref}: ${(error as Error).message}`)
  }
  if (isObject(written) && written.private === true) return passed(`${resolved.ref}: its package.json says "private": true`)
  if (facts.dshBundle && !facts.agencyBundle) return passed(`${resolved.ref}: its package declares dsh.bundle and no agency.bundle; it is a DSH plugin, which agency does not install`)
  if (!facts.agencyBundle) return passed(`${resolved.ref}: its package.json does not declare agency.bundle`)
  return { kind: 'listed', source, ref: resolved.ref, commit: resolved.commit }
}

/** Every public, non-archived repository of the organisation, as GitHub's API lists them; and the ones it lists that are passed over. */
export async function listOrganisation(context: Context = {}): Promise<{ repositories: string[]; passed: Verdict[] }> {
  const repositories: string[] = []
  const passed: Verdict[] = []
  for (let page = 1; ; page++) {
    const { status, body } = await api(context, `/orgs/${ORGANISATION}/repos?type=public&per_page=${String(PAGE_SIZE)}&page=${String(page)}`)
    if (status === 404 || !Array.isArray(body)) throw new Unreadable(`GitHub's API did not list the repositories of ${ORGANISATION}`)
    for (const item of body) {
      if (!isObject(item) || typeof item.html_url !== 'string') throw new Unreadable('GitHub\'s API listed a repository without an address')
      const reason = item.private === true ? 'it is private' : item.archived === true ? 'it is archived' : item.disabled === true ? 'it is disabled' : undefined
      if (reason === undefined) repositories.push(item.html_url)
      else passed.push({ kind: 'passed', source: item.html_url, reason })
    }
    if (body.length < PAGE_SIZE) return { repositories, passed }
  }
}

/** The whole scan: every repository of the organisation, judged. */
export async function scanOrganisation(context: Context = {}): Promise<Verdict[]> {
  let listing
  try {
    listing = await listOrganisation(context)
  } catch (error) {
    if (error instanceof Unreadable) return [{ kind: 'unreadable', source: `https://github.com/${ORGANISATION}`, reason: error.message }]
    throw error
  }
  const verdicts: Verdict[] = [...listing.passed]
  for (const repository of listing.repositories) verdicts.push(await judgeSource(repository, context))
  return verdicts
}

/** The repository address an approval is kept under: `https://github.com/owner/repo`, or the https address of another host. */
export function canonicalSource(text: string): string {
  let parsed
  try {
    parsed = parseAddress(text)
  } catch (error) {
    throw new Error((error as Error).message)
  }
  if (parsed === undefined) throw new Error(`${text}: not a repository address (give owner/repo or an https address)`)
  if (parsed.ref !== undefined) throw new Error(`${text}: a source is a repository, not a ref; agency lists its newest version tag`)
  if (!parsed.url.startsWith('https://')) throw new Error(`${text}: only https repositories are approved`)
  return parsed.url.replace(/\.git$/u, '')
}

export interface PublishResult {
  /** 0 published (or nothing changed); 1 published, and a source was left out; 3 nothing published, a source could not be read or the index could not be made; 4 the service refused or could not be reached, or no secret. */
  readonly code: 0 | 1 | 3 | 4
  readonly listed: string[]
  readonly leftOut: Verdict[]
  /** The document that was (or in a dry run would be) published. */
  readonly index?: string
}

export interface PublishOptions {
  /** Make the index and say what would be published, but do not write to the service. */
  readonly dryRun?: boolean
}

const client = (context: Context): StoreClientOptions => ({
  env: envOf(context), ...context.fetch === undefined ? {} : { fetch: context.fetch }, ...context.timeoutMs === undefined ? {} : { timeoutMs: context.timeoutMs },
})

/** The same JSON, whatever its spacing. */
const canonicalJson = (text: string): string | undefined => { try { return JSON.stringify(JSON.parse(text)) } catch { return undefined } }

/** The index of `sources`, made on a temporary folder by `build` with no file icon left in it; or the problems that kept it from being made. */
async function makeIndex(sources: readonly string[], context: Context, log: (line: string) => void): Promise<{ contents: string } | { problems: Problem[] }> {
  const root = mkdtempSync(join(tmpdir(), 'store-publish-'))
  try {
    mkdirSync(join(root, 'store'))
    writeFileSync(join(root, 'store', 'sources.txt'), `${sources.join('\n')}\n`)
    const problems = await build(root, { ...context.git === undefined ? {} : { git: context.git }, ...context.generate === undefined ? {} : { generate: context.generate }, ...context.registry === undefined ? {} : { registry: context.registry }, warn: (message) => { log(message) } })
    if (problems.length > 0) return { problems }
    return { contents: withoutFileIcons(readFileSync(join(root, 'store', 'index.json'), 'utf8'), log) }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

/**
 * The approved sources the problems are about, each with its problems, when every problem is a rule one of them breaks: a definite
 * answer about that source. Undefined when any problem is a read that failed, is about the index as a whole, or is about a source
 * that is not approved (the organisation's own repositories stop the run, as before).
 */
export function approvedAtFault(problems: readonly Problem[], approved: ReadonlySet<string>): Map<string, Problem[]> | undefined {
  const found = new Map<string, Problem[]>()
  for (const problem of problems) {
    const key = problem.source === undefined ? undefined : sameRepository(problem.source)
    if (problem.rule === 'read' || key === undefined || !approved.has(key)) return undefined
    found.set(key, [...found.get(key) ?? [], problem])
  }
  return found
}

/**
 * Scan the organisation, read the approved list, make the index and publish it.
 * Nothing is written to the service unless every source was read; a source that answers "no" is left out and named.
 */
export async function publish(context: Context = {}, options: PublishOptions = {}): Promise<PublishResult> {
  const log = logOf(context)
  const fail = (code: 3 | 4, message: string): PublishResult => { log(`store-index: ${message}`); return { code, listed: [], leftOut: [] } }
  if (options.dryRun !== true && storeSecret(client(context)) === undefined) return fail(4, `${STORE_SECRET_NAME} is not set; nothing is published`)
  let approvedText: string | undefined
  try {
    approvedText = await readDocument('/sources.txt', client(context))
  } catch (error) {
    if (!(error instanceof StoreServiceError)) throw error
    return fail(4, `the approved list could not be read: ${error.message}; nothing is published`)
  }
  if (approvedText === undefined) return fail(4, 'the service has no /sources.txt; nothing is published')
  const approved = parseSources(approvedText)
  const scanned = await scanOrganisation(context)
  const judged: Verdict[] = []
  const approvedVerdicts: Verdict[] = []
  for (const source of approved) approvedVerdicts.push(await judgeSource(source, context, true))
  judged.push(...scanned, ...approvedVerdicts)
  for (const verdict of scanned) {
    if (verdict.kind === 'listed') log(`store-index: listed ${verdict.source} (${verdict.ref})`)
    else if (verdict.kind === 'passed') log(`store-index: passed over ${verdict.source}: ${verdict.reason}`)
  }
  for (const verdict of approvedVerdicts) if (verdict.kind === 'listed') log(`store-index: listed approved ${verdict.source} (${verdict.ref})`)
  const unreadable = judged.filter(verdict => verdict.kind === 'unreadable')
  if (unreadable.length > 0) {
    for (const verdict of unreadable) log(`store-index: could not read ${verdict.source}: ${(verdict as { reason: string }).reason}`)
    return fail(3, 'a source could not be read, so nothing is published and the current index stays')
  }
  const leftOut: Verdict[] = approvedVerdicts.filter(verdict => verdict.kind === 'passed')
  for (const verdict of leftOut) log(`store-index: LEFT OUT approved ${verdict.source}: ${(verdict as { reason: string }).reason}`)
  const sources = new Map<string, string>()
  for (const verdict of [...scanned, ...approvedVerdicts]) if (verdict.kind === 'listed' && !sources.has(sameRepository(verdict.source))) sources.set(sameRepository(verdict.source), verdict.source)
  const empty = 'no source lists, which is not a state to publish (a scan that finds nothing is taken for a failed one); nothing is published'
  if (sources.size === 0) return fail(3, empty)
  // An approved repository that breaks a rule of the curated store is a definite answer about it: it is left out, and the rest is made
  // again, until no such problem is left (some rules are checked only once the others pass). Each round leaves out one source or more.
  // A repository the scan lists is the organisation's own even when the list names it too, and its problem stops the run.
  const scannedKeys = new Set(scanned.filter(verdict => verdict.kind === 'listed').map(verdict => sameRepository(verdict.source)))
  const approvedOnly = new Set(approvedVerdicts.filter(verdict => verdict.kind === 'listed').map(verdict => sameRepository(verdict.source)).filter(key => !scannedKeys.has(key)))
  let made = await makeIndex([...sources.values()], context, log)
  while ('problems' in made) {
    const atFault = approvedAtFault(made.problems, approvedOnly)
    if (atFault === undefined || ![...atFault.keys()].every(key => sources.has(key))) {
      for (const problem of made.problems) log(describeProblem(problem))
      return fail(3, 'the index could not be made, so nothing is published and the current index stays')
    }
    for (const [key, problems] of atFault) {
      const source = sources.get(key) as string
      const reason = problems.map(problem => `${problem.rule}: ${problem.message}`).join('; ')
      log(`store-index: LEFT OUT approved ${source}: it breaks a rule of the curated store: ${reason}`)
      leftOut.push({ kind: 'passed', source, reason })
      sources.delete(key)
    }
    if (sources.size === 0) return fail(3, empty)
    made = await makeIndex([...sources.values()], context, log)
  }
  const contents = made.contents
  const result = { listed: [...sources.values()], leftOut, index: contents }
  if (options.dryRun === true) {
    log(`store-index: dry run; ${String(sources.size)} source(s) would be published`)
    return { code: leftOut.length > 0 ? 1 : 0, ...result }
  }
  try {
    const current = await readDocument('/index.json', client(context)).catch(() => undefined)
    if (current !== undefined && canonicalJson(current) === canonicalJson(contents)) {
      // The held bytes are written back: the service answers that nothing changed and writes nothing, and a secret it does not take
      // ends the run red on an hour when nothing changed, not only on the next day something does.
      await writeDocument('/index.json', current, client(context))
      log('store-index: the service already has this index; nothing to publish')
    } else {
      await writeDocument('/index.json', contents, client(context))
      log(`store-index: published the index of ${String(sources.size)} source(s) to ${storeAddress(client(context))}/index.json`)
    }
  } catch (error) {
    if (!(error instanceof StoreServiceError)) throw error
    return fail(4, `the service did not take the index: ${error.message}; the current index stays`)
  }
  return { code: leftOut.length > 0 ? 1 : 0, ...result }
}

/**
 * The index with no icon that is a relative file. The store service serves no icons, so `icons/<hash>` would resolve to the service and answer 404: an icon is inline (a data: URL, which the generator writes up to the largest size the index format allows) or it is left out, and each one left out is named.
 */
export function withoutFileIcons(contents: string, log: (line: string) => void): string {
  const document = JSON.parse(contents) as { plugins?: { name?: unknown; icon?: unknown }[] }
  let changed = false
  for (const plugin of document.plugins ?? []) {
    if (typeof plugin.icon === 'string' && !plugin.icon.startsWith('data:')) {
      log(`store-index: ${String(plugin.name)}: its icon is too large to be inline, and the store serves no icon files, so the icon is left out`)
      delete plugin.icon
      changed = true
    }
  }
  return changed ? `${JSON.stringify(document, null, 2)}\n` : contents
}

/** The approved list with `source` added, or removed; lines other than the one are kept as they are. */
export function editList(text: string, source: string, action: 'add' | 'remove'): { text: string; changed: boolean } {
  const lines = text.split(/\r?\n/u)
  if (lines.at(-1) === '') lines.pop()
  const same = (line: string): boolean => line.trim() !== '' && !line.trim().startsWith('#') && sameRepository(line.trim()) === sameRepository(source)
  if (action === 'add') {
    if (lines.some(same)) return { text, changed: false }
    return { text: `${[...lines, source].join('\n')}\n`, changed: true }
  }
  if (!lines.some(same)) return { text, changed: false }
  const kept = lines.filter(line => !same(line))
  return { text: kept.length === 0 ? '' : `${kept.join('\n')}\n`, changed: true }
}

/**
 * Approve a third-party repository: refuse, changing nothing, unless it qualifies and an index made of it alone passes the rules of the
 * curated store; else add it to the approved list and publish. A repository of the organisation is not added: the scan lists it, and
 * the approval publishes at once.
 * @returns the same codes as `publish`; 1 also when the repository was refused.
 */
export async function approve(text: string, context: Context = {}): Promise<{ code: 0 | 1 | 3 | 4 }> {
  const log = logOf(context)
  if (storeSecret(client(context)) === undefined) { log(`store-index: ${STORE_SECRET_NAME} is not set; nothing is changed`); return { code: 4 } }
  let source: string
  try {
    source = canonicalSource(text)
  } catch (error) {
    log(`store-index: refused: ${(error as Error).message}; the approved list is unchanged`)
    return { code: 1 }
  }
  const verdict = await judgeSource(source, context, true)
  if (verdict.kind === 'unreadable') { log(`store-index: could not read ${source}: ${verdict.reason}; the approved list is unchanged`); return { code: 3 } }
  if (verdict.kind === 'passed') { log(`store-index: refused ${source}: ${verdict.reason}; the approved list is unchanged`); return { code: 1 } }
  log(`store-index: ${source} qualifies (${verdict.ref})`)
  if (new URL(source).pathname.split('/').find(part => part !== '')?.toLowerCase() === ORGANISATION) {
    log(`store-index: ${source} belongs to ${ORGANISATION}: the scan lists it, so it is not added to the approved list; publishing now`)
    return { code: (await publish(context)).code }
  }
  // The rules of the curated store, on an index of this repository alone, before anything is written.
  const trial = await makeIndex([source], context, log)
  if ('problems' in trial) {
    for (const problem of trial.problems) log(describeProblem(problem))
    if (trial.problems.some(problem => problem.rule === 'read' || problem.entry === 'index')) {
      log(`store-index: could not make an index of ${source}; the approved list is unchanged`)
      return { code: 3 }
    }
    log(`store-index: refused ${source}: it breaks the rules of the curated store above; the approved list is unchanged`)
    return { code: 1 }
  }
  try {
    const current = await readDocument('/sources.txt', client(context))
    if (current === undefined) { log('store-index: the service has no /sources.txt; the approved list is unchanged'); return { code: 4 } }
    const edited = editList(current, source, 'add')
    if (edited.changed) {
      await writeDocument('/sources.txt', edited.text, client(context))
      log(`store-index: approved ${source}`)
    } else {
      log(`store-index: ${source} is already approved`)
    }
  } catch (error) {
    if (!(error instanceof StoreServiceError)) throw error
    log(`store-index: the approved list was not changed: ${error.message}`)
    return { code: 4 }
  }
  return { code: (await publish(context)).code }
}

/** Remove a repository from the approved list and publish. A repository that is not on the list changes nothing. */
export async function remove(text: string, context: Context = {}): Promise<{ code: 0 | 1 | 3 | 4 }> {
  const log = logOf(context)
  if (storeSecret(client(context)) === undefined) { log(`store-index: ${STORE_SECRET_NAME} is not set; nothing is changed`); return { code: 4 } }
  let source: string
  try {
    source = canonicalSource(text)
  } catch (error) {
    log(`store-index: refused: ${(error as Error).message}; the approved list is unchanged`)
    return { code: 1 }
  }
  try {
    const current = await readDocument('/sources.txt', client(context))
    if (current === undefined) { log('store-index: the service has no /sources.txt; the approved list is unchanged'); return { code: 4 } }
    const edited = editList(current, source, 'remove')
    if (!edited.changed) { log(`store-index: ${source} is not on the approved list; nothing is changed`); return { code: 1 } }
    await writeDocument('/sources.txt', edited.text, client(context))
    log(`store-index: removed ${source}`)
  } catch (error) {
    if (!(error instanceof StoreServiceError)) throw error
    log(`store-index: the approved list was not changed: ${error.message}`)
    return { code: 4 }
  }
  return { code: (await publish(context)).code }
}

const USAGE = `usage: scripts/store-publish --publish
       scripts/store-publish --dry-run [--out FILE]
       scripts/store-publish --approve OWNER/REPO
       scripts/store-publish --remove OWNER/REPO
The service is ${STORE_ADDRESS_ENV} (default the live one); a write needs ${STORE_SECRET_NAME} in the environment.`

export async function main(argv: readonly string[], context: Context = {}): Promise<number> {
  const log = logOf(context)
  const [flag, value, ...rest] = argv
  try {
    if (flag === '--publish' && value === undefined) return (await publish(context)).code
    if (flag === '--dry-run' && (value === undefined || (value === '--out' && rest.length === 1))) {
      const result = await publish(context, { dryRun: true })
      if (value === '--out' && result.index !== undefined) {
        mkdirSync(dirname(rest[0] as string), { recursive: true })
        writeFileSync(rest[0] as string, result.index)
      }
      return result.code
    }
    if (flag === '--approve' && value !== undefined && rest.length === 0) return (await approve(value, context)).code
    if (flag === '--remove' && value !== undefined && rest.length === 0) return (await remove(value, context)).code
  } catch (error) {
    if (error instanceof StoreServiceError) { log(`store-index: ${error.message}`); return 4 }
    throw error
  }
  console.error(USAGE)
  return 2
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = await main(process.argv.slice(2))
