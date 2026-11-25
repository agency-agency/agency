/**
 * The intent Source: reads the owner's Intents, `<agencyRoot>/.agency/intent/<slug>.md`, and gives each version of each file
 * one Trigger, so the brain or a person can take an Intent up as a Ticket. It only reads: every file is opened read-only and
 * nothing under the directory is ever written, moved or deleted (an Intent is fulfilled, and resolved by its owner, never
 * by a run). `README.md` and the `resolved/` folder are not Intents.
 *
 * Each Intent has its own Thread, `intent:<slug>`, and each version of its file the Trigger `intent:<slug>@<sha256 12>`: an
 * unchanged file is the same Trigger (the Engine answers `duplicate`), and a changed one is a follow-up on the Intent's
 * Thread, which reaches the Ticket that took the Intent up. A file that vanished is only logged.
 */
import type { Context } from '@deepseek-ai/cordis'
import s from '@deepseek-ai/schemastery'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { threadKey, type Trigger } from '@factory-floor/core'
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
  agencyRoot: s.string().pattern(/^(\/|$)/).default('')
    .description('The agency whose .agency/intent directory is read. Absolute path; empty for the home directory (the master agency).'),
  pollSeconds: s.number().min(2).max(3600).step(1).default(30)
    .description('How often the intent directory is read, in seconds.'),
})
export type IntentConfig = ReturnType<typeof Config>
/** The directory this plugin reads. */
export const intentDir = (config: Pick<IntentConfig, 'agencyRoot'>): string => join(config.agencyRoot || homedir(), '.agency', 'intent')

/** Trigger meta of an Intent version. */
export interface IntentMeta { slug: string; path: string; sha256: string; chars: number }
/** One Intent file as read. */
export interface IntentFile { slug: string; path: string; text: string; sha256: string; modified: string }

const code = (error: unknown): string | undefined => (error as NodeJS.ErrnoException | undefined)?.code
/** The first Markdown heading of an Intent, which titles its Thread. */
const heading = (text: string): string | undefined => /^#\s+(.+?)\s*#*\s*$/m.exec(text)?.[1]

/** The Trigger of one version of an Intent: the owner's own words, addressed to the floor, on the Intent's Thread. */
export function intentTrigger(owner: Owner, file: IntentFile): Trigger {
  const cut = file.text.length > INTENT_MAX_CHARS
  const body = cut ? `${file.text.slice(0, INTENT_MAX_CHARS)}\n\n[… ${file.text.length - INTENT_MAX_CHARS} more characters; read the file for the rest]` : file.text
  const meta: IntentMeta = { slug: file.slug, path: file.path, sha256: file.sha256, chars: file.text.length }
  return {
    id: `${SOURCE}:${file.slug}@${file.sha256.slice(0, 12)}`,
    source: SOURCE,
    threads: [{ source: SOURCE, id: file.slug }],
    actor: { source: SOURCE, id: owner.id },
    human: true,
    addressed: 'direct',
    at: file.modified,
    text: `[Intent] ${file.slug}\nFile: ${file.path} (read-only: an Intent is resolved by its owner, never moved or edited by the work)\n\n${body}`,
    meta: { ...meta },
  }
}

/** What one read of the directory found. */
export interface IntentRound { files: IntentFile[]; skipped: { name: string; why: string }[] }
/**
 * Reads every Intent of `dir` once, by name, with read-only, no-follow opens. A name that is not a slug, a link, a file another
 * user owns, or one that cannot be read is skipped with its reason; a missing directory is no Intent at all.
 */
export async function readIntents(dir: string): Promise<IntentRound> {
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
    round.files.push({ slug, path, text, sha256: createHash('sha256').update(text).digest('hex'), modified: info.mtime.toISOString() })
  }
  return round
}

/** What the reader logs through. */
export interface IntentLogger { info(format: string, ...args: unknown[]): void; warn(format: string, ...args: unknown[]): void }

/**
 * The intent reader of one Source instance: each `poll` reads the directory once and hands the Engine the Trigger of each
 * Intent version it has not stored yet. It remembers the slugs it saw, so a vanished file and a skipped name are logged once.
 */
export class IntentReader {
  private readonly seen = new Set<string>()
  private readonly skipped = new Set<string>()
  private readonly total = { stored: 0 }
  constructor(private readonly ctx: Pick<SourceContext, 'machine' | 'receive' | 'triggers' | 'threads' | 'report'>, private readonly dir: string,
    private readonly logger: IntentLogger) {}
  /** Reads the directory once; returns how many new Triggers it stored. */
  async poll(signal?: AbortSignal): Promise<number> {
    const round = await readIntents(this.dir)
    let stored = 0
    const present = new Set<string>()
    for (const file of round.files) {
      if (signal?.aborted) return stored
      present.add(file.slug)
      const trigger = intentTrigger(this.ctx.machine.owner, file)
      if (this.ctx.triggers.get(trigger.id)) continue
      const result = await this.ctx.receive(trigger)
      if (result === 'filtered') continue
      if (result === 'stored') stored += 1
      this.ctx.threads.describe(threadKey(trigger.threads[0]!), { label: `Intent · ${heading(file.text) ?? file.slug}`,
        facts: { file: { label: { zh: '文件', en: 'File' }, value: file.path } } })
    }
    for (const slug of this.seen) if (!present.has(slug)) this.logger.info('intent: %s is gone from %s; its Thread and Tickets stay', slug, this.dir)
    this.seen.clear()
    for (const slug of present) this.seen.add(slug)
    for (const { name, why } of round.skipped) {
      if (this.skipped.has(name)) continue
      this.skipped.add(name)
      this.logger.warn('intent: skipped %s in %s (%s)', name, this.dir, why)
    }
    this.total.stored += stored
    this.ctx.report(SOURCE, { state: 'ready', at: new Date().toISOString(),
      detail: `${present.size} intents in ${this.dir}; ${this.total.stored} new versions taken in${round.skipped.length ? `; ${round.skipped.length} skipped` : ''}` })
    return stored
  }
}

/** The intent kind: one Thread per Intent, observed, on the `intent` row. */
export function intentKind(config: IntentConfig): SourceKind<Record<string, never>> {
  return {
    kind: SOURCE,
    title: { zh: '意图', en: 'Intents' },
    description: { zh: '只读地读取 .agency/intent 下的意图文件；每个文件版本一个触发。', en: 'Reads the Intent files of .agency/intent, read-only; one Trigger per version of a file.' },
    schema: z.object({}).strict(),
    fields: [{ key: 'directory', type: 'fact', label: { zh: '目录', en: 'Directory' } }],
    facts: () => ({ directory: intentDir(config) }),
    health: [SOURCE],
    scope: () => ({ listened: true, observed: true, row: SOURCE }),
    find: query => ({ threads: /^intent:[a-z0-9-]+$/.test(query.trim()) ? [query.trim()] : [], terms: query.trim() ? [query.trim()] : [] }),
  }
}

async function watch(ctx: SourceContext, config: IntentConfig, logger: IntentLogger, signal: AbortSignal): Promise<void> {
  await ctx.ready
  const reader = new IntentReader(ctx, intentDir(config), logger)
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
