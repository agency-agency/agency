/**
 * The intent Source: reads the owner's Intents, `<agency root>/.agency/intent/<slug>.md`, of the agencies the core's `agencies`
 * service finds (its row's `agencies` only narrows which, by id) and of no other folder, and gives each version of each
 * scoped file one Trigger, so the floor can take an Intent up as a Ticket. It
 * only reads: every file is opened read-only and nothing under the directory is ever written, moved or deleted (an Intent is
 * fulfilled, and resolved by its owner, never by a run). `README.md` and the `resolved/` folder are not Intents.
 *
 * An Intent is offered only when it is scoped: this user's own file, carrying a "Done means" section (a Markdown heading of
 * that name with text under it). A file without one is not offered; the estate lists it as `unscoped` with that reason, the
 * Source's health counts and names it, and the log counts the versions newly met in one line per poll. Adding the section
 * is an edit, so a new version, which is then offered.
 *
 * Each Intent has its own Thread, `intent:<agency>:<slug>`, and each version of its file the Trigger
 * `intent:<agency>:<slug>@<sha256 12>`. The agency is its id as the `agencies` service names it (`master` for the home directory,
 * else the path from home to its root), so two agencies' `same-slug.md` never meet. An unchanged file is the same Trigger (the
 * Engine answers `duplicate`), and a changed one is a follow-up on the Intent's Thread, which reaches the Ticket that took the
 * Intent up. A file that vanished is only logged. Every Trigger's meta names its `agency` and its `agencyRoot`, and its `cwd`, the agency's
 * root, where the Ticket's worker starts. An agency whose root is the home folder names no `cwd`: Claude never records trust for
 * a home folder, so a worker started there waits at the trust dialog every time. Its worker starts in its Ticket's own folder
 * under the floor's work root, like a typed request's, and the Trigger's text says where the agency's folder is.
 */
import type { Context } from '@deepseek-ai/cordis'
import s from '@deepseek-ai/schemastery'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import type Agencies from '@agency/agencies/service'
import { MASTER, type Agency } from '@agency/agencies'
import { threadKey, type ThreadRef, type Trigger } from '@factory-floor/core'
import type { Owner } from '../machine.ts'
import { health, sourceContext, type SourceContext } from './host.ts'
import type { SourceAgency, SourceKind } from './kind.ts'
import { knownKeys, SOURCE_INJECT } from './plugin.ts'
import { pause } from './poll.ts'

export const SOURCE = 'intent'
/** The most of an Intent's file a Trigger carries; the rest is read from the file. */
export const INTENT_MAX_CHARS = 32_768
/** An Intent's name: its file name without `.md`. */
const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?$/
/** How many files not offered the Source's health names, of each kind; the rest are counted. */
const HEALTH_NAMES = 5

/** Plugin configuration of the intent Source's row; changing a key remounts the plugin. */
export const Config = s.object({
  agencies: s.array(s.string()).default([])
    .description('Narrows which agencies are read, by id (`master` is the home directory\'s). None, the default, reads every agency the core\'s agencies service finds.'),
  pollSeconds: s.number().min(2).max(3600).step(1).default(30)
    .description('How often the intent directories are read, in seconds.'),
})
export type IntentConfig = ReturnType<typeof Config>
/** The Intent directory of an agency root; an empty root is the home directory (the master agency). */
export const intentDir = (config: { agencyRoot: string }): string => join(config.agencyRoot || homedir(), '.agency', 'intent')

/** One agency the Source reads: its id, its root and the Intent directory in it. */
export type IntentAgency = SourceAgency
/** The Intent directory of an agency the core's `agencies` service found. */
export const intentAgency = (agency: Pick<Agency, 'id' | 'root'>): IntentAgency => ({ agency: agency.id, agencyRoot: agency.root, dir: intentDir({ agencyRoot: agency.root }) })
/** The agencies one read of the Source covers, and the names its row's `agencies` gives that the core does not know. */
export interface IntentAgencies { agencies: IntentAgency[]; missing: string[] }
/** Reads the agencies the Source covers now. */
export type AgencyRead = () => Promise<IntentAgencies>
/**
 * The agencies the core knows, narrowed by the row's `agencies` when it names any: the one lookup of who the agencies are is
 * the core's `agencies` service, and the row only chooses among what it finds.
 */
export async function readAgencies(service: Pick<Agencies, 'list'>, config: Pick<IntentConfig, 'agencies'>): Promise<IntentAgencies> {
  const known = await service.list()
  const chosen = config.agencies.length ? known.filter(agency => config.agencies.includes(agency.id)) : known
  return { agencies: chosen.map(intentAgency), missing: config.agencies.filter(name => !known.some(agency => agency.id === name)) }
}
/** The Thread of an Intent: the agency's id and the slug, so two agencies' files of one name are two Threads. */
export const intentThread = (agency: string, slug: string): ThreadRef => ({ source: SOURCE, id: `${agency}:${slug}` })

/** Trigger meta of an Intent version. */
export interface IntentMeta {
  slug: string
  path: string
  sha256: string
  chars: number
  /** The agency the Intent is in, by its id. */
  agency: string
  /** The agency's root: the home folder for the master agency. */
  agencyRoot: string
  /** Where a worker of the Intent starts: the agency's root, absent when that is the home folder (the worker gets its own folder). */
  cwd?: string
  /** Always true: only a scoped Intent becomes a Trigger. */
  scoped: true
}
/** One Intent file as read. `unscoped` is why it is not a scoped unit of work; absent when it is. */
export interface IntentFile {
  slug: string
  path: string
  text: string
  sha256: string
  modified: string
  agency: string
  agencyRoot: string
  unscoped?: string
}

/** An agency root is the home folder when it is empty (the master agency) or is that folder. */
const atHome = (root: string): boolean => root === '' || resolve(root) === resolve(homedir())

const code = (error: unknown): string | undefined => (error as NodeJS.ErrnoException | undefined)?.code
/** The first level-one Markdown heading of an Intent, which titles its Thread and its estate row. */
export const intentTitle = (text: string): string | undefined => /^#\s+(.+?)\s*#*\s*$/m.exec(text)?.[1]

/** A fence line opens or closes a code block, inside which no line is a heading. */
const FENCE = /^ {0,3}(```|~~~)/
/** An ATX heading line and its text. */
const HEADING = /^ {0,3}#{1,6}\s+(.+?)\s*#*\s*$/
/**
 * The "Done means" section of an Intent: the text under a Markdown heading of that name (any level, an optional trailing colon,
 * any case), up to the next heading, outside code fences. Undefined when there is no such heading or nothing under it.
 */
export function doneMeans(text: string): string | undefined {
  let inside = false, fenced = false
  const body: string[] = []
  for (const row of text.split(/\r?\n/)) {
    if (FENCE.test(row)) fenced = !fenced
    const titled = fenced ? undefined : HEADING.exec(row)
    if (titled) {
      if (inside) break
      inside = /^done means\s*:?$/i.test(titled[1]!)
      continue
    }
    if (inside) body.push(row)
  }
  return body.join('\n').trim() || undefined
}
/** The one reason an Intent is not scoped. */
export const NOT_SCOPED = 'no "Done means" section'

/** The Trigger of one version of a scoped Intent: the owner's own words, addressed to the floor, on the Intent's Thread. */
export function intentTrigger(owner: Owner, file: IntentFile): Trigger {
  const cut = file.text.length > INTENT_MAX_CHARS
  const body = cut ? `${file.text.slice(0, INTENT_MAX_CHARS)}\n\n[… ${file.text.length - INTENT_MAX_CHARS} more characters; read the file for the rest]` : file.text
  const thread = intentThread(file.agency, file.slug)
  const home = atHome(file.agencyRoot), root = file.agencyRoot || homedir()
  const meta: IntentMeta = { slug: file.slug, path: file.path, sha256: file.sha256, chars: file.text.length, agency: file.agency,
    agencyRoot: root, ...home ? {} : { cwd: root }, scoped: true }
  const where = home ? `\nAgency folder: ${root} (you start in a folder of your own, not there; the agency's files are in that folder)` : ''
  return {
    id: `${threadKey(thread)}@${file.sha256.slice(0, 12)}`,
    source: SOURCE,
    threads: [thread],
    actor: { source: SOURCE, id: owner.id },
    human: true,
    addressed: 'direct',
    at: file.modified,
    text: `[Intent] ${file.slug} (agency ${file.agency})\nFile: ${file.path} (read-only: an Intent is resolved by its owner, never moved or edited by the work)${where}\n\n${body}`,
    meta: { ...meta },
  }
}

/** What one read of a directory found; `files` holds every Intent, scoped or not. */
export interface IntentRound { files: IntentFile[]; skipped: { name: string; why: string }[] }
/**
 * Reads every Intent of `dir`, the Intent directory of the agency `agency` at `agencyRoot`, once, by name, with read-only,
 * no-follow opens. A name that is not a slug, a link, a file another user owns, or one that cannot be read is skipped with its
 * reason; a missing directory is no Intent at all. A file without a "Done means" section is returned with `unscoped` naming that.
 */
export async function readIntents(dir: string, agency: string = MASTER, agencyRoot = ''): Promise<IntentRound> {
  const round: IntentRound = { files: [], skipped: [] }
  let names: string[]
  try { names = await readdir(dir) } catch (error) {
    if (code(error) === 'ENOENT') return round
    throw error
  }
  const uid = process.getuid?.()
  for (const name of names.filter(item => item.endsWith('.md') && item !== 'README.md').sort()) {
    const slug = name.slice(0, -3), path = join(dir, name)
    if (!SLUG.test(slug)) { round.skipped.push({ name, why: 'not a slug' }); continue }
    let info
    try { info = await lstat(path) } catch (error) {
      if (code(error) !== 'ENOENT') round.skipped.push({ name, why: String(error) })
      continue
    }
    if (!info.isFile()) { round.skipped.push({ name, why: 'not a regular file' }); continue }
    // The work runs with this process's permissions, so only this user's Intents are read.
    if (uid !== undefined && info.uid !== uid) { round.skipped.push({ name, why: `owned by uid ${info.uid}` }); continue }
    let text: string
    try {
      const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
      try { text = await handle.readFile('utf8') } finally { await handle.close() }
    } catch (error) {
      if (code(error) !== 'ENOENT') round.skipped.push({ name, why: String(error) })
      continue
    }
    const sha256 = createHash('sha256').update(text).digest('hex')
    round.files.push({ slug, path, text, sha256, modified: info.mtime.toISOString(), agency, agencyRoot,
      ...doneMeans(text) === undefined ? { unscoped: NOT_SCOPED } : {} })
  }
  return round
}

/** What the reader logs through. */
export interface IntentLogger { info(format: string, ...args: unknown[]): void; warn(format: string, ...args: unknown[]): void }

/** The agency of an `<agency>:<slug>` key: a slug has no colon, so the last one splits it. */
const agencyOfKey = (key: string): string => key.slice(0, key.lastIndexOf(':'))
/** Up to `HEALTH_NAMES` names, and an ellipsis for the rest. */
const named = (names: readonly string[]): string => names.slice(0, HEALTH_NAMES).join(', ') + (names.length > HEALTH_NAMES ? ', …' : '')

/**
 * The intent reader of one Source instance: each `poll` reads the Intent directory of each agency its `read` names now, and of
 * nothing else, once, and hands the Engine the Trigger of each scoped Intent version it has not stored yet. A skipped name is logged once, the
 * unscoped versions newly met as one summary line; an Intent seen by the last poll that is gone is logged once, unless its agency's
 * directory could not be read this time.
 */
export class IntentReader {
  /** The Intents the last poll found, as `<agency>:<slug>`. */
  private readonly seen = new Set<string>()
  /** The skipped names and unscoped versions this reader has met, so each is logged or counted once. */
  private readonly met = new Set<string>()
  private stored = 0
  constructor(private readonly ctx: Pick<SourceContext, 'machine' | 'receive' | 'triggers' | 'threads' | 'report'>,
    private readonly read: AgencyRead, private readonly logger: IntentLogger) {}

  /** Reads each agency's directory once; returns how many new Triggers it stored. */
  async poll(signal?: AbortSignal): Promise<number> {
    let stored = 0, scoped = 0, fresh = 0
    const { agencies, missing } = await this.read()
    const present = new Set<string>(), unscoped: string[] = [], skipped: string[] = [], unreadable = new Map<string, string>()
    for (const { agency, agencyRoot, dir } of agencies) {
      let round: IntentRound
      // One agency's directory that cannot be read does not stop the others.
      try { round = await readIntents(dir, agency, agencyRoot) } catch (error) { unreadable.set(agency, String(error)); continue }
      for (const { name, why } of round.skipped) {
        skipped.push(`${agency}/${name}: ${why}`)
        if (this.firstTime(`${agency}:${name}:${why}`)) this.logger.warn('intent: skipped %s in %s (%s)', name, dir, why)
      }
      for (const file of round.files) {
        if (signal?.aborted) return stored
        present.add(`${agency}:${file.slug}`)
        if (file.unscoped) {
          unscoped.push(`${agency}/${file.slug}.md`)
          if (this.firstTime(`${agency}:${file.slug}@${file.sha256}`)) fresh += 1
          continue
        }
        scoped += 1
        if (await this.take(file)) stored += 1
      }
    }
    // One line for the files newly met as unscoped, however many: the reasons are listed where a person asks (`status --estate`).
    if (fresh) this.logger.info('intent: %d file%s not offered, %s; `agency status --estate` lists each', fresh, fresh === 1 ? '' : 's', NOT_SCOPED)
    for (const key of this.seen) {
      if (!present.has(key) && !unreadable.has(agencyOfKey(key))) this.logger.info('intent: %s is gone; its Thread and Tickets stay', key)
    }
    this.seen.clear()
    for (const key of present) this.seen.add(key)
    this.stored += stored
    // A directory that cannot be read and an agency the row names that the core does not find are both the Source failing to read
    // what it should, so either makes it an error.
    this.ctx.report(SOURCE, { state: unreadable.size || missing.length ? 'error' : 'ready', at: new Date().toISOString(),
      detail: this.detail(agencies.length, missing, scoped, unscoped, skipped, unreadable) })
    return stored
  }

  /** Hands the Engine the Trigger of one scoped version unless it is stored already; true when this stored it. */
  private async take(file: IntentFile): Promise<boolean> {
    const trigger = intentTrigger(this.ctx.machine.owner, file)
    if (this.ctx.triggers.get(trigger.id)) return false
    const result = await this.ctx.receive(trigger)
    if (result === 'filtered') return false
    this.ctx.threads.describe(threadKey(trigger.threads[0]!), { label: `Intent · ${intentTitle(file.text) ?? file.slug}`,
      facts: { file: { label: { zh: '文件', en: 'File' }, value: file.path } } })
    return result === 'stored'
  }

  /** Whether this reader meets `key` for the first time. */
  private firstTime(key: string): boolean {
    if (this.met.has(key)) return false
    this.met.add(key)
    return true
  }

  /** The health detail of a poll: what it read, what it did not offer and why, and which directories it could not read. */
  private detail(count: number, missing: readonly string[], scoped: number, unscoped: readonly string[], skipped: readonly string[],
    unreadable: ReadonlyMap<string, string>): string {
    if (!count && !missing.length) return 'The core finds no agency, so no Intent directory is read'
    const parts = [`${count} ${count === 1 ? 'agency' : 'agencies'}`, `${scoped} scoped intents`, `${this.stored} new versions taken in`]
    if (missing.length) parts.push(`not found by the core: ${missing.join(', ')}`)
    if (unscoped.length) parts.push(`${unscoped.length} not offered, ${NOT_SCOPED} (${named(unscoped)})`)
    if (skipped.length) parts.push(`${skipped.length} skipped (${named(skipped)})`)
    if (unreadable.size) parts.push(`unreadable: ${[...unreadable].map(([agency, error]) => `${agency}: ${error}`).join('; ')}`)
    return parts.join('; ')
  }
}

/** The intent kind: one Thread per Intent, observed, on the `intent` row; `read` says which agencies it covers now. */
export function intentKind(read: AgencyRead): SourceKind<Record<string, never>> {
  return {
    kind: SOURCE,
    title: { zh: '意图', en: 'Intents' },
    description: { zh: '只读地读取核心所发现各机构 .agency/intent 下的、带“完成标准”的意图文件；每个文件版本一个触发。', en: 'Reads the scoped Intent files (with a "Done means" section) of .agency/intent of the agencies the core finds, read-only; one Trigger per version of a file.' },
    schema: z.object({}).strict(),
    fields: [],
    agencies: async () => (await read()).agencies,
    health: [SOURCE],
    scope: () => ({ listened: true, observed: true, row: SOURCE }),
    find: query => ({ threads: /^intent:[^\s@]+:[a-z0-9-]+$/.test(query.trim()) ? [query.trim()] : [], terms: query.trim() ? [query.trim()] : [] }),
  }
}

async function watch(ctx: SourceContext, config: IntentConfig, read: AgencyRead, logger: IntentLogger, signal: AbortSignal): Promise<void> {
  await ctx.ready
  const reader = new IntentReader(ctx, read, logger)
  let failures = 0
  while (!signal.aborted) {
    if (!ctx.config(SOURCE)) ctx.report(SOURCE, health('paused', 'sourceOff'))
    else {
      try { await reader.poll(signal); failures = 0 } catch (error) {
        failures += 1
        if (!signal.aborted) ctx.report(SOURCE, health('error', 'pollFailures', { count: String(failures), error: String(error) }))
      }
    }
    await pause(config.pollSeconds * 1000, signal)
  }
}

export const name = 'source-intent'
export const inject = [...SOURCE_INJECT, 'agencies']
export function apply(ctx: Context, config: IntentConfig): void {
  knownKeys(ctx, name, config, Config.dict)
  const read: AgencyRead = () => readAgencies(ctx.agencies, config)
  const kind = intentKind(read)
  ctx.effect(() => ctx.orchestrator.sources.register(kind), 'intent: source kind')
  ctx.effect(() => {
    const source = sourceContext(ctx.orchestrator, kind)
    const controller = new AbortController()
    // An unhandled rejection would end the floor, so a failure escaping the loop is reported as source health instead.
    const running = watch(source, config, read, ctx.logger(name), controller.signal)
      .catch((error: unknown) => { source.report(SOURCE, { state: 'error', detail: String(error) }) })
    return async () => { controller.abort(); await running }
  }, 'intent: directory watch')
}
