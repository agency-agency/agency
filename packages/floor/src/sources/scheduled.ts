// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/sources/scheduled.ts
// Changed: the record names a `recipe` (`pair` kept as its alias); `Deployment` is `Machine`; no setup gate; `AGENCY_SCHEDULED_*` variables; the default inbox is beside the state directory, where the heartbeat writes; `agency` in the meta; the receiving row is `OCCURRENCE_ROW`, which the floor's rule admits by; a record may carry a typed `workflow` request in place of `text`, which the Source starts as a run (S2); the item identity `itemOf` is exported, so the outcome read tells items apart as `readInbox` does; plugin name and imports re-pointed.
/**
 * Scheduled source kind and Cordis plugin entry: one Trigger per occurrence record a scheduler drops into an inbox directory.
 * The inbox is where the heartbeat writes: `inbox/scheduled` beside the floor's own state directory, in the master agency's
 * state (`~/.agency/state/master/inbox/scheduled` for the default `~/.agency/state/master/factory-floor`). The plugin's row may
 * name another. A private floor has a state directory of its own, so it reads an inbox of its own, never the live one.
 */
import type { Context } from '@deepseek-ai/cordis'
import s from '@deepseek-ai/schemastery'
import { lstatSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs'
import { access, mkdir, open, readdir, rename, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { lockSync } from 'proper-lockfile'
import { z } from 'zod'
import { key, threadKey, type ThreadRef, type Trigger } from '@factory-floor/core'
import { family, LOCK_STALE_MS, lockReleased } from '@factory-floor/store'
import type { Machine } from '../machine.ts'
import { health, sourceContext, type Health, type SourceContext } from './host.ts'
import type { SourceKind } from './kind.ts'
import { knownKeys, SOURCE_INJECT } from './plugin.ts'
import { pause } from './poll.ts'
import type { SourceRegistry } from './registry.ts'
import type { WorkflowStart } from './workflow-tools.ts'

export const SOURCE = 'scheduled'
/** The one receiving row of the Source: a due occurrence, with no sender. The floor's rule admits by it (`withScheduled`). */
export const OCCURRENCE_ROW = 'occurrence'

const Slug = z.string().regex(/^[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])?$/)
const Instant = z.iso.datetime({ offset: true })
const Recipe = z.string().regex(/^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$/)
/**
 * A typed workflow request, in place of the work's text: the script to run, by its path inside the item's agency (the record's
 * `cwd`), the arguments it reads as `args`, and the recipe of its nodes. It is what `agency workflow start` takes, so a
 * scheduled item starts a run without a prose prompt handed to a chat.
 */
export const WorkflowRequestSchema = z.object({
  /** Relative to `cwd`, and inside it: no absolute path and no `..`. */
  script: z.string().min(1).max(4096)
    .refine(path => !path.startsWith('/') && !path.includes('\0') && !path.split('/').includes('..'), { message: 'script is a path inside the agency: relative, with no ..' }),
  /** Any JSON value; frozen into the record. */
  args: z.unknown().optional()
    .refine(args => JSON.stringify(args ?? null).length <= 32_768, { message: 'args is longer than 32768 characters of JSON' }),
  /** The default worker recipe of the run's nodes; absent means the record's `recipe`, else the Executor's default. */
  recipe: Recipe.optional(),
}).strict()
export type WorkflowRequest = z.infer<typeof WorkflowRequestSchema>

/** Version 1 of a scheduled occurrence record; a producer drops one file per occurrence into the inbox. */
export const OccurrenceRecordSchema = z.object({
  v: z.literal(1),
  kind: z.enum(['schedule', 'manual']),
  /** Groups the producer's items; may contain '/'. */
  namespace: z.string().regex(/^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/).max(200),
  item: Slug,
  name: z.string().min(1).max(80).optional(),
  /** The working directory of the work: absolute, and an existing directory when read. */
  cwd: z.string().regex(/^\//).max(4096),
  /** The file the producer read the item from, for people; never opened by the Source. */
  file: z.string().regex(/^\//).max(4096).optional(),
  /** The occurrence's due instant; for a manual run, when it was requested. */
  due: Instant,
  /** A manual run's id; required for kind manual, absent for kind schedule. */
  run: z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/).optional(),
  /** Due instants of the item before `due` that got no record of their own. */
  missed: z.number().int().min(0).max(100_000),
  revision: z.string().regex(/^[0-9a-f]{12}$/),
  /** The work, frozen when the record was written; exactly one of `text` and `workflow` is given. */
  text: z.string().min(1).max(32_768).optional(),
  /** A typed workflow request instead of `text`: the occurrence starts that run, and no worker is handed a prompt for it. */
  workflow: WorkflowRequestSchema.optional(),
  /** Names the worker recipe the work runs under; absent means the Executor's default recipe. */
  recipe: Recipe.optional(),
  /** The former name of `recipe`, which producers still write; `recipe` wins when both are named. */
  pair: Recipe.optional(),
  by: z.string().min(1).max(64),
  at: Instant,
}).strict().superRefine((record, ctx) => {
  if ((record.kind === 'manual') !== (record.run !== undefined)) {
    ctx.addIssue({ code: 'custom', message: 'run is required for kind manual and absent for kind schedule', path: ['run'] })
  }
  if (record.text !== undefined && record.workflow !== undefined) {
    ctx.addIssue({ code: 'custom', message: 'text and workflow are both given: a record asks for one or the other', path: ['workflow'] })
  } else if (record.text === undefined && record.workflow === undefined) {
    ctx.addIssue({ code: 'custom', message: 'neither text nor workflow is given: a record carries the work or a workflow request', path: ['text'] })
  }
})
export type OccurrenceRecord = z.infer<typeof OccurrenceRecordSchema>
/** The recipe a record names: `recipe`, else its alias `pair`. */
const recipeOf = (record: OccurrenceRecord): string | undefined => record.recipe ?? record.pair

/** Plugin configuration of the scheduled Source's row; changing any key remounts the plugin. */
export const Config = s.object({
  // Empty passes the pattern too: Schemastery checks the default against it.
  inbox: s.string().pattern(/^(\/|$)/).default('')
    .description('Directory scheduled occurrence records (*.json) are dropped into. Absolute path; empty for inbox/scheduled beside the floor state directory, which is where the heartbeat writes (~/.agency/state/master/inbox/scheduled). Read records move to .done/ beside them, invalid ones to .bad/.'),
  doneMaxAgeDays: s.number().min(0).step(1).default(0)
    .description('Days a read record stays in .done/, counted from its modification time; 0 keeps it however old. Only *.json files directly in .done/ are removed.'),
  doneMaxCount: s.number().min(0).step(1).default(0)
    .description('Most read records kept in .done/, the newest by modification time; 0 keeps every one.'),
})
export type ScheduledConfig = ReturnType<typeof Config>
/**
 * The inbox of this plugin: its configured path, else `inbox/scheduled` beside the floor's state directory, the master agency's
 * state where the heartbeat writes. It follows `stateDir`, never the home directory, so a private floor does not read the live inbox.
 */
export const inboxOf = (config: ScheduledConfig, machine: Pick<Machine, 'stateDir'>): string =>
  config.inbox || join(dirname(machine.stateDir), 'inbox', 'scheduled')

export const ScheduledSettingsSchema = z.object({ pollSeconds: z.number().int().min(2).max(600).default(10) }).strict()
export type ScheduledSettings = z.infer<typeof ScheduledSettingsSchema>

/** Trigger meta of a scheduled occurrence; read by `scope`, the environment, and an Executor (`cwd`, `recipe`). */
export interface ScheduledMeta {
  /** The record's file name without `.json`. */
  occurrence: string
  /** The agency the occurrence came from: the producer's namespace, an agency id (`master`, `agency/communications`). */
  agency: string
  namespace: string
  item: string
  cwd: string
  kind: 'schedule' | 'manual'
  due: string
  /** `missed` of the record plus, for the live record of a read, one plus `missed` of each record it superseded. */
  missed: number
  revision: string
  recipe?: string
  /** The typed workflow request the occurrence carries; the Source starts that run, and no Ticket is made of the occurrence. */
  workflow?: WorkflowRequest
  /** Set on an older record of the same item read in the same round; the Source's scope filters it. */
  superseded?: true
}
/**
 * The Thread of one occurrence, named by its record file without `.json`. Every occurrence has its own: on a Thread a live
 * Ticket follows, a later occurrence would also become an Input of that Ticket. The label groups an item's occurrences.
 */
export const occurrenceThread = (occurrence: string): ThreadRef => ({ source: SOURCE, id: occurrence })
/**
 * What tells one scheduled item from another, of a record or of its Trigger's meta: namespace, `cwd` and item. Only the latest
 * due record of an item runs (`readInbox`), and the outcome read says which older one a later one stood for by the same key.
 */
export const itemOf = (of: Pick<OccurrenceRecord, 'namespace' | 'cwd' | 'item'>): string => JSON.stringify([of.namespace, of.cwd, of.item])

/** A record field on one line: a line break in a name, a path or `by` would otherwise move where the frozen text starts. */
const line = (value: string): string => value.replace(/[\r\n\u2028\u2029]+/g, ' ')
/** `namespace:item — name`, the label of an item's occurrences. */
const title = (record: OccurrenceRecord): string => `${record.namespace}:${record.item} — ${line(record.name ?? record.item)}`
/** The two header lines a worker and the assessment read before the frozen text. */
function header(record: OccurrenceRecord, due: string, missed: number): string {
  const facts = `Working directory: ${line(record.cwd)}. Item file: ${record.file === undefined ? 'not given' : line(record.file)}. Revision ${record.revision}. Recipe: ${recipeOf(record) ?? 'default'}.`
  if (record.kind === 'manual') return `[Scheduled item, run now] ${title(record)}\nRequested ${due} by ${line(record.by)}. ${facts}`
  const earlier = missed === 0 ? 'no earlier due occurrence was missed' : `${missed} earlier due occurrence(s) did not run`
  return `[Scheduled occurrence] ${title(record)}\nDue ${due}; ${earlier}. ${facts}`
}
/** What a workflow occurrence's Trigger says in place of the work's text: the request, for a person reading the event log. */
const workflowText = (request: WorkflowRequest): string =>
  `Workflow request: ${line(request.script)} with arguments ${JSON.stringify(request.args ?? null)}${request.recipe ? ` under recipe ${request.recipe}` : ''}.`
/** What tells one occurrence of an item from another: the run id of a manual run, or the due instant of a schedule record. */
const instance = (record: OccurrenceRecord): string => record.kind === 'manual' ? `run:${record.run!}` : new Date(record.due).toISOString()
/** The id a release before the namespace was part of it gave an occurrence; Triggers stored under it keep it. */
const unscopedId = (record: OccurrenceRecord): string => key(SOURCE, record.cwd, record.item, instance(record))
/** Builds the Trigger of one record; equal records give equal Trigger ids, and two namespaces never share one. */
export function scheduledTrigger(record: OccurrenceRecord, occurrence: string, extra: { missed: number; superseded?: true }): Trigger {
  const due = new Date(record.due).toISOString()
  const meta: ScheduledMeta = { occurrence, agency: record.namespace, namespace: record.namespace, item: record.item, cwd: record.cwd, kind: record.kind, due,
    missed: extra.missed, revision: record.revision, ...recipeOf(record) ? { recipe: recipeOf(record)! } : {}, ...record.workflow ? { workflow: record.workflow } : {}, ...extra.superseded ? { superseded: true as const } : {} }
  return {
    // The namespace is the producer's agency: two agencies may give one working directory items of one name.
    id: key(SOURCE, record.namespace, record.cwd, record.item, instance(record)),
    source: SOURCE,
    threads: [occurrenceThread(occurrence)],
    // An occurrence has no sender: an empty actor id uses the admission cell of an unlisted sender who does not address the agent.
    actor: { source: SOURCE, id: '' },
    human: false,
    at: record.due,
    text: `${header(record, due, extra.missed)}\n\n${record.text ?? workflowText(record.workflow!)}`,
    meta: { ...meta },
  }
}

/** What one round read, for the Source's health. */
export interface InboxTally {
  read: number; superseded: number; invalid: number; unreadable: number; lastInvalid?: string
  /**
   * Workflow runs the round started (`lastStarted`: the record and its run), and the workflow occurrences whose run it could
   * not start (`lastUnstarted`: the record and why), whose records wait in the inbox for the next round.
   */
  started: number; unstarted: number; lastStarted?: string; lastUnstarted?: string
}
/** What the Source read since it started; `unreadable` and `unstarted` are its last round's, in `InboxTally`. */
type InboxTotal = Pick<InboxTally, 'read' | 'superseded' | 'invalid' | 'started' | 'lastInvalid' | 'lastStarted'>
/** The run an occurrence started, by its Trigger id: what makes a replay start nothing, even when its script has changed since. */
export const OCCURRENCE_RUN = family<{ run: string; at: string }>('scheduled-run:')
/** What the Source reads of `orchestrator_workflow_start`'s answer: the run's id, and whether this call started it. */
const StartedSchema = z.object({ run_id: z.string().min(1), state: z.enum(['started', 'already-started']) })
/** Starts a workflow run as `orchestrator_workflow_start` does; throws when it is refused or cannot be made. */
export type StartWorkflow = (request: WorkflowStart) => Promise<z.infer<typeof StartedSchema>>
const NO_WORKFLOW_SOURCE = 'the workflow Source is not running on this floor'
/**
 * Starts runs through the workflow Source's own tool, `orchestrator_workflow_start`, which `agency workflow start` calls too,
 * so a run starts one way. The tool is looked up at each start: the workflow Source may come and go while this one reads.
 */
export const workflowStarter = (sources: Pick<SourceRegistry, 'tools'>, signal: AbortSignal): StartWorkflow => async request => {
  const tool = sources.tools().find(item => item.name === 'orchestrator_workflow_start')
  if (!tool) throw new Error(NO_WORKFLOW_SOURCE)
  return StartedSchema.parse(await tool.execute(tool.schema.parse(request), signal))
}
interface Entry { name: string; file: string; record: OccurrenceRecord }
const code = (error: unknown): string | undefined => (error as NodeJS.ErrnoException | undefined)?.code
/** One line naming what makes a record invalid. */
const issues = (error: z.ZodError): string =>
  error.issues.map(issue => `${issue.path.length ? `${issue.path.join('.')}: ` : ''}${issue.message}`).join('; ')
/** Whether `path` is a directory; undefined when stat fails for a reason other than a missing path, which may pass. */
const directory = async (path: string): Promise<boolean | undefined> => {
  try { return (await stat(path)).isDirectory() } catch (error) {
    // Missing: not a directory the work can run in. EACCES, EIO or ESTALE may be transient, so the record waits.
    return code(error) === 'ENOENT' || code(error) === 'ENOTDIR' ? false : undefined
  }
}
/** Moves `file` into `dir` under its own name; a name already taken there gets a numeric suffix, so nothing is overwritten. */
async function moveInto(file: string, dir: string): Promise<string> {
  const name = basename(file), extension = extname(name), stem = name.slice(0, name.length - extension.length)
  for (let attempt = 0; ; attempt++) {
    const target = join(dir, attempt ? `${stem}.${attempt}${extension}` : name)
    // As existsSync: a name that cannot be reached counts as free.
    if (!await access(target).then(() => true, () => false)) { await rename(file, target); return target }
  }
}
/** Moves an invalid record into `.bad` with a one-line `.error` beside it; false when the producer withdrew the file first. */
async function quarantine(file: string, bad: string, reason: string): Promise<boolean> {
  let target: string
  try { target = await moveInto(file, bad) } catch (error) {
    if (code(error) === 'ENOENT') return false
    throw error
  }
  await writeFile(`${target}.error`, `${reason.replace(/\s*\n\s*/g, ' ')}\n`, { mode: 0o600 })
  return true
}
/** The valid record a file holds, or the reason it is not one; undefined when the file is gone or cannot be read. */
async function readRecord(file: string, tally: InboxTally): Promise<OccurrenceRecord | string | undefined> {
  let text: string, owner: number
  try {
    const handle = await open(file, 'r')
    try { owner = (await handle.stat()).uid; text = await handle.readFile('utf8') } finally { await handle.close() }
  } catch (error) {
    // Withdrawn by its producer between the listing and the read: nothing to do. Any other error leaves it for the next round.
    if (code(error) !== 'ENOENT') tally.unreadable += 1
    return undefined
  }
  // The work runs with this process's permissions, so only this user's records are read.
  const uid = process.getuid?.()
  if (uid !== undefined && owner !== uid) return `owned by uid ${owner}, not by this user`
  let value: unknown
  try { value = JSON.parse(text) } catch (error) { return `not JSON: ${error instanceof Error ? error.message : String(error)}` }
  const parsed = OccurrenceRecordSchema.safeParse(value)
  if (!parsed.success) return issues(parsed.error)
  const found = await directory(parsed.data.cwd)
  if (found === undefined) { tally.unreadable += 1; return undefined }
  return found ? parsed.data : `cwd is not a directory: ${parsed.data.cwd}`
}
/**
 * Reads every waiting record of `inbox` once, oldest name first, and moves each one it received out of the way. Older
 * schedule records of an item are received first as superseded, and the ones that did not run go into the item's latest
 * record's count. `read` counts the live and manual records received, `superseded` the older ones. A throw from `receive`
 * ends the round and leaves its record, and the ones after it, for the next. A superseded record moves only after its item's
 * live record is committed, so a round cut between the two, by a throw, an abort or a crash, reads both again and the live
 * record's `missed` still counts the superseded ones. A live record that carries a workflow request is committed only once
 * `startWorkflow` started its run; without one, it waits. Every file call is a promise, so a round of many records does not
 * hold up the control socket and the web app the process also serves.
 */
export async function readInbox(ctx: Pick<SourceContext, 'receive' | 'threads' | 'triggers' | 'state'>, inbox: string,
  options: { signal?: AbortSignal; startWorkflow?: StartWorkflow } = {}): Promise<InboxTally> {
  const { signal, startWorkflow } = options
  const done = join(inbox, '.done'), bad = join(inbox, '.bad')
  await mkdir(done, { recursive: true, mode: 0o700 })
  await mkdir(bad, { recursive: true, mode: 0o700 })
  const tally: InboxTally = { read: 0, superseded: 0, invalid: 0, unreadable: 0, started: 0, unstarted: 0 }
  const entries: Entry[] = []
  for (const name of (await readdir(inbox)).filter(name => name.endsWith('.json') && !name.startsWith('.')).sort()) {
    const file = join(inbox, name)
    const record = await readRecord(file, tally)
    if (typeof record === 'string') {
      if (await quarantine(file, bad, record)) { tally.invalid += 1; tally.lastInvalid = name }
    } else if (record) entries.push({ name, file, record })
  }
  // Within one item, only the latest due runs; a record with that same due is the same occurrence and answers duplicate.
  const latest = new Map<string, number>()
  for (const { record } of entries) {
    if (record.kind === 'schedule') latest.set(itemOf(record), Math.max(latest.get(itemOf(record)) ?? -Infinity, Date.parse(record.due)))
  }
  const older = (record: OccurrenceRecord) => record.kind === 'schedule' && Date.parse(record.due) < latest.get(itemOf(record))!
  const superseded = entries.filter(entry => older(entry.record)), live = entries.filter(entry => !older(entry.record))
  // An occurrence a release before the namespace was in the id stored keeps its stored id, so its record answers duplicate.
  // The namespace in the stored meta tells it from another namespace's occurrence that had the same id.
  const kept = (trigger: Trigger, record: OccurrenceRecord): Trigger => {
    const stored = ctx.triggers.get(unscopedId(record))
    return stored?.source === SOURCE && stored.meta.namespace === record.namespace ? { ...trigger, id: stored.id } : trigger
  }
  /** Receives one record's Trigger and labels its Thread; the receive's answer, or undefined once aborted. */
  const take = async (entry: Entry, trigger: Trigger) => {
    if (signal?.aborted) return undefined
    const result = await ctx.receive(trigger)
    // The occurrence's own Thread is labelled with its item, which is how people find an item's occurrences together. A
    // duplicate is labelled too, in case a crash came before; a Thread that does not exist, as for a filtered one, is left alone.
    if (result !== 'filtered') {
      const { record } = entry
      const due = record.kind === 'manual' ? { zh: '请求时间', en: 'Requested' } : { zh: '到期', en: 'Due' }
      ctx.threads.describe(threadKey(trigger.threads[0]!), { label: title(record),
        facts: { due: { label: due, value: String(trigger.meta.due) }, revision: { label: { zh: '版本', en: 'Revision' }, value: record.revision } } })
    }
    return result
  }
  /** Moves a received record into `.done`: only after its Trigger is committed, so a crash between the two re-reads it and answers duplicate. */
  const finish = async (file: string) => {
    try { await moveInto(file, done) } catch (error) {
      if (code(error) !== 'ENOENT') throw error
      // Withdrawn by its producer after the read; the Trigger is stored all the same.
    }
  }
  /**
   * Starts the run a workflow occurrence asks for, once: the Trigger id (an occurrence's identity) keys the run, and the run is
   * noted in the Source's state, so a replay of the record starts nothing. False when the run could not be started, as when the
   * workflow Source is off or the script cannot be read: the record then waits in the inbox for the next round, and the tally says why.
   */
  const launch = async (entry: Entry, trigger: Trigger): Promise<boolean> => {
    const { workflow, cwd } = entry.record
    if (!workflow || ctx.state.get(OCCURRENCE_RUN(trigger.id))) return true
    try {
      if (!startWorkflow) throw new Error(NO_WORKFLOW_SOURCE)
      const recipe = workflow.recipe ?? recipeOf(entry.record)
      const run = await startWorkflow({ script: workflow.script, cwd, ...workflow.args !== undefined && { args: workflow.args },
        ...recipe && { recipe }, trigger_id: trigger.id })
      ctx.state.set(OCCURRENCE_RUN(trigger.id), { run: run.run_id, at: new Date().toISOString() })
      if (run.state === 'started') { tally.started += 1; tally.lastStarted = `${entry.name} as ${run.run_id}` }
      return true
    } catch (error) {
      tally.unstarted += 1
      tally.lastUnstarted = `${entry.name}: ${error instanceof Error ? error.message : String(error)}`
      return false
    }
  }
  // An older record counts as missed only when it did not run: stored as superseded, or a workflow occurrence stored as live
  // whose run never started. One a crash left after it was stored as live, as a Ticket or a started run, ran.
  const ran = (id: string): boolean => {
    const stored = ctx.triggers.get(id)
    return stored?.meta.superseded !== true && (stored?.meta.workflow === undefined || ctx.state.get(OCCURRENCE_RUN(id)) !== undefined)
  }
  const missed = new Map<string, number>()
  // The superseded records of each item, left in place until the item's live record is committed.
  const waiting = new Map<string, string[]>()
  for (const entry of superseded) {
    const trigger = kept(scheduledTrigger(entry.record, entry.name.slice(0, -5), { missed: entry.record.missed, superseded: true }), entry.record)
    if (await take(entry, trigger) === undefined) return tally
    tally.superseded += 1
    if (!ran(trigger.id)) missed.set(itemOf(entry.record), (missed.get(itemOf(entry.record)) ?? 0) + 1 + entry.record.missed)
    waiting.set(itemOf(entry.record), [...waiting.get(itemOf(entry.record)) ?? [], entry.file])
  }
  for (const entry of live) {
    const trigger = kept(scheduledTrigger(entry.record, entry.name.slice(0, -5),
      { missed: entry.record.missed + (entry.record.kind === 'schedule' ? missed.get(itemOf(entry.record)) ?? 0 : 0) }), entry.record)
    if (await take(entry, trigger) === undefined) return tally
    // A workflow occurrence that did not start stays where it is, with its item's superseded records, and is read again.
    if (!await launch(entry, trigger)) continue
    // The live record is committed with the full count: its item's superseded records move first, then the record itself, so a
    // round cut between the moves reads the live record again as duplicate rather than an older record as live.
    if (entry.record.kind === 'schedule') {
      for (const file of waiting.get(itemOf(entry.record)) ?? []) await finish(file)
      waiting.delete(itemOf(entry.record))
    }
    await finish(entry.file)
    tally.read += 1
  }
  return tally
}

const DAY_MS = 86_400_000
/**
 * Removes read records from `<inbox>/.done` beyond the configured retention, and returns how many it removed; with both bounds
 * 0 it lists nothing. Only regular `*.json` files directly in `.done` count, which is what a round moves there: `.bad`, the
 * waiting records, dot-files, other names, folders and links are never removed, and a link is never followed. A record's age
 * is its modification time, which its producer set when it wrote it; past `doneMaxCount`, the oldest go first.
 */
export function pruneDone(inbox: string, retention: Pick<ScheduledConfig, 'doneMaxAgeDays' | 'doneMaxCount'>, now = Date.now()): number {
  const { doneMaxAgeDays, doneMaxCount } = retention
  if (!doneMaxAgeDays && !doneMaxCount) return 0
  const done = join(inbox, '.done')
  const records: { file: string; name: string; modified: number }[] = []
  for (const entry of readdirSync(done, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.json') || entry.name.startsWith('.')) continue
    const file = join(done, entry.name)
    let modified: number
    try { modified = lstatSync(file).mtimeMs } catch (error) {
      // Removed by someone else since the listing: nothing left to remove.
      if (code(error) === 'ENOENT') continue
      throw error
    }
    records.push({ file, name: entry.name, modified })
  }
  // Newest first; equal times by name, so the same directory always keeps the same records.
  records.sort((a, b) => b.modified - a.modified || (a.name < b.name ? 1 : -1))
  let removed = 0
  for (const [index, { file, modified }] of records.entries()) {
    const expired = doneMaxAgeDays > 0 && now - modified > doneMaxAgeDays * DAY_MS
    if (!expired && !(doneMaxCount > 0 && index >= doneMaxCount)) continue
    try { unlinkSync(file) } catch (error) {
      // Removed by someone else since the listing; it no longer counts.
      if (code(error) !== 'ENOENT') throw error
      continue
    }
    removed += 1
  }
  return removed
}

/**
 * The health of the Source after a round: what it read since it started, and what it could not read or start in its last
 * round. A workflow occurrence whose run could not start makes it an error, which needs a person: its script, or the
 * workflow Source, is missing.
 */
function roundHealth(total: InboxTotal, round: InboxTally, at: string): Health {
  const detail = `Read ${total.read}; superseded ${total.superseded}; invalid ${total.invalid}${total.lastInvalid ? `, last: ${total.lastInvalid}` : ''}`
    + (total.started ? `; runs started ${total.started}, last: ${total.lastStarted}` : '')
    + (round.unreadable ? `; unreadable ${round.unreadable}` : '')
    + (round.unstarted ? `; workflow not started ${round.unstarted}, last: ${round.lastUnstarted}` : '')
  return { state: round.unstarted ? 'error' : 'ready', at, detail }
}
/**
 * Creates the inbox (0700) and takes its proper-lockfile lock, so one process reads it; throws while another holds it, and
 * for an inbox another user owns or that group or others can write, since a record in it runs with this process's permissions.
 */
function lockInbox(inbox: string, compromised: (error: Error) => void): () => void {
  mkdirSync(inbox, { recursive: true, mode: 0o700 })
  const info = statSync(inbox), uid = process.getuid?.()
  if ((uid !== undefined && info.uid !== uid) || info.mode & 0o022) {
    throw new Error(`The inbox ${inbox} must be owned by this user and not writable by group or others (mode ${(info.mode & 0o777).toString(8)}, uid ${info.uid})`)
  }
  return lockSync(inbox, { stale: LOCK_STALE_MS, onCompromised: compromised })
}
async function watch(ctx: SourceContext, config: ScheduledConfig, signal: AbortSignal, startWorkflow: StartWorkflow): Promise<void> {
  await ctx.ready
  if (signal.aborted) return
  const inbox = inboxOf(config, ctx.machine)
  const total: InboxTotal = { read: 0, superseded: 0, invalid: 0, started: 0 }
  while (!signal.aborted) {
    // A process killed before its shutdown leaves the inbox lock until it goes stale, possibly later than the state directory's: wait for
    // that within the entry's `lockWaitMs`. A process that still holds it then is a second reader: `lockInbox` throws, and the Source
    // reports it and reads nothing.
    await lockReleased(inbox, ctx.machine.lockWaitMs, signal)
    if (signal.aborted) return
    // A lock lost or taken over may mean two readers: report it and stop reading at once, as the Runtime does for its state directory.
    const lost = new AbortController()
    const release = lockInbox(inbox, error => { ctx.report(SOURCE, { state: 'error', detail: `The inbox lock was lost: ${error.message}` }); lost.abort() })
    try { await rounds(ctx, config, inbox, AbortSignal.any([signal, lost.signal]), total, startWorkflow) } finally {
      try { release() } catch (error) {
        // A compromised lock is already released; nothing else is held.
        if (!lost.signal.aborted) throw error
      }
    }
    // A lost lock, as after a stall past its stale time, would otherwise end the Source for the life of the process while the host
    // runs: wait the stale time, then take the lock back as at the start.
    if (lost.signal.aborted) await pause(LOCK_STALE_MS, signal)
  }
}
/** Reads the inbox every `pollSeconds` until `stop`, adding what each round read to `total`. */
async function rounds(ctx: SourceContext, config: ScheduledConfig, inbox: string, stop: AbortSignal, total: InboxTotal,
  startWorkflow: StartWorkflow): Promise<void> {
  let failures = 0
  while (!stop.aborted) {
    const settings = ctx.config<ScheduledSettings>(SOURCE)
    if (!settings) ctx.report(SOURCE, health('paused', 'sourceOff'))
    else {
      const at = new Date().toISOString()
      try {
        const round = await readInbox(ctx, inbox, { signal: stop, startWorkflow })
        // Retention runs after the round, and only while this process still holds the inbox.
        if (!stop.aborted) pruneDone(inbox, config)
        failures = 0
        total.read += round.read; total.superseded += round.superseded; total.invalid += round.invalid; total.started += round.started
        if (round.lastInvalid) total.lastInvalid = round.lastInvalid
        if (round.lastStarted) total.lastStarted = round.lastStarted
        if (!stop.aborted) ctx.report(SOURCE, roundHealth(total, round, at))
      } catch (error) {
        // A local directory that cannot be read needs a person at once; a record left by a failed receive is read again next round.
        failures += 1
        if (!stop.aborted) ctx.report(SOURCE, health('error', 'pollFailures', { count: String(failures), error: String(error) }))
      }
    }
    await pause((settings?.pollSeconds ?? 10) * 1000, stop)
  }
}

const EMPTY = { AGENCY_SCHEDULED_OCCURRENCE: '', AGENCY_SCHEDULED_ITEM: '', AGENCY_SCHEDULED_DUE: '', AGENCY_SCHEDULED_CWD: '' }
/** The scheduled Source kind of a plugin configuration; its inbox shows as a read-only fact. */
export function scheduledKind(config: ScheduledConfig): SourceKind<ScheduledSettings> {
  return {
    kind: SOURCE,
    title: { zh: '定时项', en: 'Scheduled items' },
    description: { zh: '读取收件目录里每个到期发生的记录，一次发生一个触发。', en: 'Reads one record per due occurrence from an inbox directory; one Trigger per occurrence.' },
    schema: ScheduledSettingsSchema,
    fields: [
      { key: 'inbox', type: 'fact', label: { zh: '收件目录', en: 'Inbox' } },
      { key: 'pollSeconds', type: 'number', advanced: true, min: 2, max: 600, label: { zh: '读取间隔 / 秒', en: 'Read interval / seconds' } },
    ],
    facts: machine => ({ inbox: inboxOf(config, machine) }),
    health: [SOURCE],
    // An older record of an item read in the same round is kept as filtered; every other occurrence is observed in one row.
    // A workflow occurrence is no request for a worker: the Source starts its run, and each node of the run is admitted by it.
    scope: ({ meta }) => meta.superseded === true ? { listened: false, reason: 'superseded' }
      : meta.workflow !== undefined ? { listened: false, reason: 'workflow' } : { listened: true, observed: true, row: OCCURRENCE_ROW },
    // An occurrence's name, as a scheduler that names records `<namespace>~<item>@<instant>` writes it, names its Thread.
    find: query => ({ threads: /^\S+~[a-z0-9-]+@\S+$/.test(query.trim()) ? [`${SOURCE}:${query.trim()}`] : [], terms: query.trim() ? [query.trim()] : [] }),
    policy: {
      schema: z.object({ allowed: z.array(z.object({ id: z.string() }).strict()).max(0).default([]) }).strict(),
      fields: [],
      explicit: { zh: '从不：发生没有发送者，也不会 @ 智能体。', en: 'Never: an occurrence has no sender and does not address the agent.' },
      // An occurrence has no sender, so only the cell of a sender off the list who does not address the agent applies.
      rows: () => [{ id: OCCURRENCE_ROW, label: { zh: '到期的定时项', en: 'Due scheduled items' }, note: { zh: '没有发送者', en: 'No sender' },
        cells: { listedUnaddressed: false, unlistedAddressed: false, unlistedUnaddressed: true } }],
    },
    environment: {
      variables: [
        { key: 'AGENCY_SCHEDULED_OCCURRENCE', ticket: true, description: { zh: '开始工单的定时发生记录的文件名，不含 .json；工单不是从定时发生开始时为空', en: 'Record file name, without .json, of the occurrence that started the ticket; else empty' } },
        { key: 'AGENCY_SCHEDULED_ITEM', ticket: true, description: { zh: '开始工单的定时项，写作 namespace:item；工单不是从定时发生开始时为空', en: 'Scheduled item that started the ticket, as namespace:item; else empty' } },
        { key: 'AGENCY_SCHEDULED_DUE', ticket: true, description: { zh: '这次发生的到期时间（ISO 8601，UTC）；手动运行时是请求的时间；工单不是从定时发生开始时为空', en: 'Due instant (ISO 8601, UTC) of the occurrence that started the ticket, or a manual run\'s request time; else empty' } },
        { key: 'AGENCY_SCHEDULED_CWD', ticket: true, description: { zh: '这次发生为工作指定的工作目录；工单不是从定时发生开始时为空', en: 'Working directory named by the occurrence that started the ticket; else empty' } },
      ],
      values: ({ trigger }) => {
        if (trigger?.source !== SOURCE) return { ...EMPTY }
        const meta = trigger.meta as Partial<ScheduledMeta>
        return { AGENCY_SCHEDULED_OCCURRENCE: meta.occurrence ?? '', AGENCY_SCHEDULED_ITEM: meta.namespace && meta.item ? `${meta.namespace}:${meta.item}` : '',
          AGENCY_SCHEDULED_DUE: meta.due ?? '', AGENCY_SCHEDULED_CWD: meta.cwd ?? '' }
      },
    },
  }
}

export const name = 'source-scheduled'
export const inject = SOURCE_INJECT
export function apply(ctx: Context, config: ScheduledConfig): void {
  // A misspelt `inbox` fails the load instead of reading the default inbox.
  const kind = scheduledKind(knownKeys(ctx, name, config, Config.dict))
  ctx.effect(() => ctx.orchestrator.sources.register(kind), 'scheduled: source kind')
  ctx.effect(() => {
    const floor = ctx.orchestrator
    const source = sourceContext(floor, kind)
    const controller = new AbortController()
    // An unhandled rejection would end the floor, so a failure escaping the loop is reported as source health instead.
    const running = watch(source, config, controller.signal, workflowStarter(floor.sources, controller.signal))
      .catch((error: unknown) => { source.report(SOURCE, { state: 'error', detail: String(error) }) })
    return async () => { controller.abort(); await running }
  }, 'scheduled: inbox watch')
}
