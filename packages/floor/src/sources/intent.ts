/**
 * The intent Source: reads the owner's Intents, `<agencyRoot>/.agency/intent/<slug>.md`, of the agencies it is configured with
 * and of no other, and gives each version of each scoped file one Trigger, so the floor can take an Intent up as a Ticket. It
 * only reads: every file is opened read-only and nothing under the directory is ever written, moved or deleted (an Intent is
 * fulfilled, and resolved by its owner, never by a run). `README.md` and the `resolved/` folder are not Intents.
 *
 * An Intent is offered only when it is scoped: written by the owner (this user) and carrying a "Done means" section, a Markdown
 * heading of that name with at least one line under it. A file without one is skipped with its reason, which the reader lists
 * (`unscoped`) and logs; editing the file to add the section makes it a new version, and so offered. "In the real world they
 * carry well-scoped units of work" (Tom, 26 Nov): a bag of raw outcomes is not a brief.
 *
 * Each Intent has its own Thread, `intent:<agency>:<slug>`, and each version of its file the Trigger
 * `intent:<agency>:<slug>@<sha256 12>`, where the agency is its id (`master` for the home directory, else the path below it): two
 * agencies' `same-slug.md` never meet. An unchanged file is the same Trigger (the Engine answers `duplicate`), and a changed one
 * is a follow-up on the Intent's Thread, which reaches the Ticket that took the Intent up. A file that vanished is only logged.
 * Every Trigger's meta names its `agency`, `agencyRoot` and `cwd` (the agency's folder), for the worker's working directory.
 */
import type { Context } from '@deepseek-ai/cordis'
import s from '@deepseek-ai/schemastery'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { z } from 'zod'
import { threadKey, type ThreadRef, type Trigger } from '@factory-floor/core'
import type { Owner } from '../machine.ts'
import { health, sourceContext, type SourceContext } from './host.ts'
import type { SourceKind } from './kind.ts'
import { knownKeys, orchestratorOf, SOURCE_INJECT } from './plugin.ts'
import { pause } from './poll.ts'

export const SOURCE = 'intent'
/** The most of an Intent's file a Trigger carries; the rest is read from the file. */
export const INTENT_MAX_CHARS = 32_768
/** An Intent's name: its file name without `.md`. */
const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?$/

/** Plugin configuration of the intent Source's row; changing a key remounts the plugin. */
export const Config = s.object({
  agencies: s.array(s.string().pattern(/^\//)).default([])
    .description('The agencies whose .agency/intent directories are read: absolute paths to agency roots. None by default: no folder is read that is not named here, the master agency\'s included.'),
  pollSeconds: s.number().min(2).max(3600).step(1).default(30)
    .description('How often the intent directory is read, in seconds.'),
})
export type IntentConfig = ReturnType<typeof Config>
/** The Intent directory of an agency root; an empty root is the home directory (the master agency). */
export const intentDir = (config: { agencyRoot: string }): string => join(config.agencyRoot || homedir(), '.agency', 'intent')

/** The agency's id: `master` for the home directory, else the path from home to its root, as the heartbeat names an agency. */
export function agencyIdOf(root: string, home: string = homedir()): string {
  if (root === home) return 'master'
  const below = relative(home, root).split(sep).join('/')
  // An agency outside the home directory is named by its absolute path, without the leading slash.
  return below.startsWith('..') ? root.replace(/^\/+/, '') : below
}
/** The agencies a configuration names and the directory of each; a configuration naming none reads nothing. */
export const intentDirs = (config: Pick<IntentConfig, 'agencies'>): { agency: string; agencyRoot: string; dir: string }[] =>
  [...new Set(config.agencies)].map(agencyRoot => ({ agency: agencyIdOf(agencyRoot), agencyRoot, dir: intentDir({ agencyRoot }) }))
/** The Thread of an Intent: the agency's id and the slug, so two agencies' files of one name are two Threads. */
export const intentThread = (agency: string, slug: string): ThreadRef => ({ source: SOURCE, id: `${agency}:${slug}` })

/** Trigger meta of an Intent version. */
export interface IntentMeta { slug: string; path: string; sha256: string; chars: number
  /** The agency the Intent is in: its id. */
  agency: string
  agencyRoot: string
  /** The agency's folder, where a worker of the Intent starts. */
  cwd: string
  /** Always true on a Trigger: only scoped Intents are offered. */
  scoped: true }
/** One Intent file as read. `unscoped` is why it is not a scoped unit of work; absent when it is. */
export interface IntentFile { slug: string; path: string; text: string; sha256: string; modified: string; agency: string; agencyRoot: string; unscoped?: string }

const code = (error: unknown): string | undefined => (error as NodeJS.ErrnoException | undefined)?.code
/** The first Markdown heading of an Intent, which titles its Thread. */
const heading = (text: string): string | undefined => /^#\s+(.+?)\s*#*\s*$/m.exec(text)?.[1]

const FENCE = /^\s*(```|~~~)/
/**
 * The "Done means" section of an Intent: the text under a Markdown heading of that name (any level, an optional trailing colon),
 * up to the next heading, outside code fences. Undefined when there is no such heading or nothing under it.
 */
export function doneMeans(text: string): string | undefined {
  let inside = false, fenced = false
  const body: string[] = []
  for (const row of text.split(/\r?\n/)) {
    if (FENCE.test(row)) fenced = !fenced
    const titled = fenced ? undefined : /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(row)
    if (titled) {
      if (inside) break
      inside = /^done means\s*:?$/i.test(titled[1]!)
      continue
    }
    if (inside) body.push(row)
  }
  return body.join('\n').trim() || undefined
}
/** Why an Intent text is not scoped; undefined when it is. */
export const unscopedWhy = (text: string): string | undefined => doneMeans(text) === undefined ? 'no "Done means" section' : undefined

/** The Trigger of one version of an Intent: the owner's own words, addressed to the floor, on the Intent's Thread. */
export function intentTrigger(owner: Owner, file: IntentFile): Trigger {
  const cut = file.text.length > INTENT_MAX_CHARS
  const body = cut ? `${file.text.slice(0, INTENT_MAX_CHARS)}\n\n[… ${file.text.length - INTENT_MAX_CHARS} more characters; read the file for the rest]` : file.text
  const meta: IntentMeta = { slug: file.slug, path: file.path, sha256: file.sha256, chars: file.text.length, agency: file.agency,
    agencyRoot: file.agencyRoot, cwd: file.agencyRoot, scoped: true }
  return {
    id: `${threadKey(intentThread(file.agency, file.slug))}@${file.sha256.slice(0, 12)}`,
    source: SOURCE,
    threads: [intentThread(file.agency, file.slug)],
    actor: { source: SOURCE, id: owner.id },
    human: true,
    addressed: 'direct',
    at: file.modified,
    text: `[Intent] ${file.slug} (agency ${file.agency})\nFile: ${file.path} (read-only: an Intent is resolved by its owner, never moved or edited by the work)\n\n${body}`,
    meta: { ...meta },
  }
}

/** What one read of the directory found; `files` holds every Intent, scoped or not. */
export interface IntentRound { files: IntentFile[]; skipped: { name: string; why: string }[] }
/**
 * Reads every Intent of `dir`, the Intent folder of the agency `agency` at `agencyRoot`, once, by name, with read-only, no-follow
 * opens. A name that is not a slug, a link, a file another user owns, or one that cannot be read is skipped with its reason; a
 * missing directory is no Intent at all. A file without a "Done means" section is returned with `unscoped` naming that.
 */
export async function readIntents(dir: string, agency = 'master', agencyRoot = ''): Promise<IntentRound> {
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
    const unscoped = unscopedWhy(text)
    round.files.push({ slug, path, text, sha256: createHash('sha256').update(text).digest('hex'), modified: info.mtime.toISOString(), agency, agencyRoot,
      ...unscoped ? { unscoped } : {} })
  }
  return round
}

/** What the reader logs through. */
export interface IntentLogger { info(format: string, ...args: unknown[]): void; warn(format: string, ...args: unknown[]): void }

/** An Intent file the reader did not offer, and why: what a person lists to see what is waiting for a "Done means" section. */
export interface UnscopedIntent { agency: string; name: string; path: string; why: string }

/**
 * The intent reader of one Source instance: each `poll` reads the Intent folder of each configured agency, and of nothing else,
 * once, and hands the Engine the Trigger of each scoped Intent version it has not stored yet. An unscoped file is kept in
 * `unscoped()` with its reason and logged once per version. It remembers the Intents it saw, so a vanished file is logged once.
 */
export class IntentReader {
  private readonly seen = new Set<string>()
  private readonly skipped = new Set<string>()
  private readonly total = { stored: 0 }
  private waiting: UnscopedIntent[] = []
  constructor(private readonly ctx: Pick<SourceContext, 'machine' | 'receive' | 'triggers' | 'threads' | 'report'>,
    private readonly agencies: readonly { agency: string; agencyRoot: string; dir: string }[], private readonly logger: IntentLogger) {}
  /** The Intent files the last poll did not offer because they are not scoped, with why. */
  unscoped(): readonly UnscopedIntent[] { return this.waiting }
  /** Reads each agency's directory once; returns how many new Triggers it stored. */
  async poll(signal?: AbortSignal): Promise<number> {
    let stored = 0, present = 0, skipped = 0
    const failed: string[] = []
    const seen = new Set<string>(), waiting: UnscopedIntent[] = []
    for (const { agency, agencyRoot, dir } of this.agencies) {
      let round: IntentRound
      // One unreadable agency does not stop the others.
      try { round = await readIntents(dir, agency, agencyRoot) } catch (error) { failed.push(`${agency}: ${String(error)}`); continue }
      for (const file of round.files) {
        if (signal?.aborted) return stored
        const slot = `${agency}:${file.slug}`
        seen.add(slot)
        if (file.unscoped) {
          waiting.push({ agency, name: `${file.slug}.md`, path: file.path, why: file.unscoped })
          const version = `${slot}@${file.sha256}`
          if (!this.skipped.has(version)) { this.skipped.add(version); this.logger.warn('intent: skipped %s in %s (%s)', `${file.slug}.md`, dir, file.unscoped) }
          continue
        }
        present += 1
        const trigger = intentTrigger(this.ctx.machine.owner, file)
        if (this.ctx.triggers.get(trigger.id)) continue
        const result = await this.ctx.receive(trigger)
        if (result === 'filtered') continue
        if (result === 'stored') stored += 1
        this.ctx.threads.describe(threadKey(trigger.threads[0]!), { label: `Intent · ${heading(file.text) ?? file.slug}`,
          facts: { file: { label: { zh: '文件', en: 'File' }, value: file.path } } })
      }
      for (const { name, why } of round.skipped) {
        skipped += 1
        const version = `${agency}:${name}:${why}`
        if (this.skipped.has(version)) continue
        this.skipped.add(version)
        this.logger.warn('intent: skipped %s in %s (%s)', name, dir, why)
      }
    }
    for (const slot of this.seen) if (!seen.has(slot) && !failed.some(item => item.startsWith(`${slot.split(':')[0]}:`))) this.logger.info('intent: %s is gone; its Thread and Tickets stay', slot)
    this.seen.clear()
    for (const slot of seen) this.seen.add(slot)
    this.waiting = waiting
    this.total.stored += stored
    const names = waiting.slice(0, 5).map(item => `${item.agency}/${item.name}`).join(', ')
    this.ctx.report(SOURCE, { state: failed.length ? 'error' : 'ready', at: new Date().toISOString(),
      detail: `${this.agencies.length} agencies; ${present} scoped intents; ${this.total.stored} new versions taken in`
        + `${waiting.length ? `; ${waiting.length} not scoped, no "Done means" (${names}${waiting.length > 5 ? ', …' : ''})` : ''}`
        + `${skipped ? `; ${skipped} skipped` : ''}${failed.length ? `; unreadable: ${failed.join('; ')}` : ''}` })
    return stored
  }
}

/** The intent kind: one Thread per Intent, observed, on the `intent` row. */
export function intentKind(config: IntentConfig): SourceKind<Record<string, never>> {
  const [first] = intentDirs(config)
  return {
    kind: SOURCE,
    title: { zh: '意图', en: 'Intents' },
    description: { zh: '只读地读取所配置各机构 .agency/intent 下的、带“完成标准”的意图文件；每个文件版本一个触发。', en: 'Reads the scoped Intent files (with a "Done means" section) of .agency/intent of the configured agencies, read-only; one Trigger per version of a file.' },
    schema: z.object({}).strict(),
    fields: [{ key: 'directory', type: 'fact', label: { zh: '目录', en: 'Directory' } }, { key: 'agency', type: 'fact', label: { zh: '机构', en: 'Agency' } }],
    // The first configured agency's folder: the estate view reads one directory.
    facts: () => ({ directory: first?.dir ?? '', agency: first?.agency ?? '', directories: intentDirs(config).map(item => item.dir).join('\n') }),
    health: [SOURCE],
    scope: () => ({ listened: true, observed: true, row: SOURCE }),
    find: query => ({ threads: /^intent:[^\s@]+:[a-z0-9-]+$/.test(query.trim()) ? [query.trim()] : [], terms: query.trim() ? [query.trim()] : [] }),
  }
}

async function watch(ctx: SourceContext, config: IntentConfig, logger: IntentLogger, signal: AbortSignal): Promise<void> {
  await ctx.ready
  const reader = new IntentReader(ctx, intentDirs(config), logger)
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
export const inject = SOURCE_INJECT
export function apply(ctx: Context, config: IntentConfig): void {
  const kind = intentKind(knownKeys(ctx, name, config, Config.dict))
  ctx.effect(() => orchestratorOf(ctx).sources.register(kind), 'intent: source kind')
  ctx.effect(() => {
    const source = sourceContext(orchestratorOf(ctx), kind)
    const controller = new AbortController()
    // An unhandled rejection would end the floor, so a failure escaping the loop is reported as source health instead.
    const running = watch(source, config, ctx.logger(name), controller.signal)
      .catch((error: unknown) => { source.report(SOURCE, { state: 'error', detail: String(error) }) })
    return async () => { controller.abort(); await running }
  }, 'intent: directory watch')
}
