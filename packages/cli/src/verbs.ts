// The verb table of the agency CLI (plan P2 F15, §2.7): each verb's words, usage, options, the control method it calls,
// how its flags become the method's params, and how its answer reads as text. OpenRig's `rig` verb set is the concept
// (`LINEAGE.md`); no code of it is used.
import { isAbsolute, resolve } from 'node:path'
import { cell, fields, oneLine, plain, table } from '@agency/cli'
import { ControlError } from '@agency/rpc'
import type { HeldLaunch, HelloResult, RelayWatchResult, StatusResult, ViewAnswer } from '@factory-floor/control'
import { CLOSURE_REASONS, ClosureError, validateClosure } from '@factory-floor/floor/closure'
import type { Estate, EstateIntent } from '@factory-floor/floor/estate'
import type { OccurrenceOutcome, ScheduledOutcomes } from '@factory-floor/floor/scheduled-outcomes'
import type { RunStatus, RunTrace } from '@factory-floor/floor/sources/workflow'
import { attach, attachTarget, type PsRow } from './attach.ts'
import { CALL_TIMEOUT_MS, UsageError, count, required, text, type OptionSpec, type Values, type Verb, type VerbCall } from './cli.ts'

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const words = (positionals: readonly string[], from: number): string => positionals.slice(from).join(' ')
const flag = (values: Values, name: string): boolean => values[name] === true

/** A verb that is one call: `params` from the command line, the answer through `human`. */
function rpc<R>(spec: Omit<Verb, 'run' | 'method'> & {
  method: string
  params?(call: VerbCall): unknown
  human?(result: R, call: VerbCall): string
  timeoutMs?(call: VerbCall): number
}): Verb {
  return {
    ...spec,
    run: async call => {
      const params = spec.params?.(call)
      const result = await call.call<R>(spec.method, params, spec.timeoutMs ? { timeoutMs: spec.timeoutMs(call) } : {})
      call.print(result, (answer: R) => (spec.human ?? plain)(answer, call))
      return 0
    },
  }
}

const reasonOpt = (help: string): OptionSpec => ({ type: 'string', value: '<text>', help })

// --- human forms -------------------------------------------------------------------------------------------------

/** One held launch as `status` prints it, with why it waits. */
export function heldLine(hold: HeldLaunch): string {
  return `${hold.assignment} (ticket ${hold.ticket}) held: ${hold.reason}`
}

/** What a blocked worker asks, as the status line shows it: ` [permission: Bash: git push]`, or empty. */
function askText(ask: StatusResult['needsMe'][number]['ask']): string {
  if (!ask?.msg) return ask?.kind ? ` [${ask.kind}]` : ''
  return ` [${ask.kind ?? 'asks'}: ${oneLine(ask.msg, 80)}]`
}

/** Whether a health entry is worth a line on the status screen: anything but ready. */
const problem = (item: StatusResult['health'][number]): boolean => item.state !== 'ready'

/**
 * `agency status`: one honest screen. Running or paused, herdr-core connected or not, the Sources that are on with their
 * health, the counts of open Tickets and running workers, each held launch with why, and each Ticket that needs a person with
 * why. Health entries that are not ready follow; a ready one is not repeated.
 */
export function statusText(status: StatusResult): string {
  const { counts, workers, hc } = status
  return fields([
    ['state', status.paused ? 'paused: Sources record, nothing is admitted or launched until agency resume' : 'running'],
    ['hc', hc.connected ? `connected, core ${hc.core ?? '?'}${hc.version ? ` (hc ${hc.version})` : ''}` : `not connected${hc.why ? `: ${hc.why}` : ''}`],
    ['web', status.web.port === null ? 'off' : `port ${status.web.port}`],
    ['sources', status.sources.length ? '' : 'none on'],
    ...status.sources.map(source => [' ', `${source.id} ${source.state}${source.detail ? `: ${oneLine(source.detail, 100)}` : ''}`] as const),
    ['tickets', `${counts.open} open`],
    ['workers', `${workers.running} running`],
    ...workers.held.map(hold => ['held', heldLine(hold)] as const),
    ['needs you', status.needsMe.length ? '' : 'nothing'],
    ...status.needsMe.map(item => [' ', `${item.kind} ${item.id}${item.title ? ` ${oneLine(item.title, 60)}` : ''}: ${item.why.join(', ')}${item.question ? ` (${oneLine(item.question, 80)})` : ''}${askText(item.ask)}`] as const),
    ...status.health.filter(problem).map(item => ['problem', `${item.name} ${item.state}${item.detail ? `: ${oneLine(item.detail, 100)}` : ''}`] as const),
  ])
}

/** What `last` and `decision` add to an Intent's state word: the ended Ticket's outcome, or when it was decided. */
function intentState(row: EstateIntent): string {
  if (row.state === 'ended' && row.last) return `ended ${row.last.outcome} (${row.last.ticket})`
  return row.decision && row.state === row.decision.kind ? `${row.state} ${row.decision.at}` : row.state
}

/** `status --estate`: the work in process of each recipe, then the open Intents no live Ticket works on. */
export function estateText(answer: Estate): string {
  const { floor, intents } = answer
  const head = fields([
    ['paused', answer.paused ? 'yes: launches wait for resume' : 'no'],
    ['floor', `${floor.running} in process`],
    ['intents', `source ${intents.source}${intents.source === 'off' ? ', read for this view only' : ''}: ${intents.open.length} with no live Ticket, ${intents.worked} worked on${intents.skipped ? `, ${intents.skipped} skipped` : ''}`],
    ...intents.agencies.map(item => [`  ${item.agency}`, `${item.directory}${item.error ? ` (unreadable: ${oneLine(item.error, 80)})` : ''}`] as const),
  ])
  const recipes = answer.recipes.length ? table(['RECIPE', 'HARNESS', 'RUNNING', 'USE WHEN'], answer.recipes.map(row => [row.recipe,
    row.harness, String(row.running), oneLine(row.use_when, 50)])) : 'no recipes'
  const open = intents.open.length ? table(['AGENCY', 'INTENT', 'STATE', 'MODIFIED', 'TITLE'], intents.open.map(row => [row.agency, row.slug, intentState(row), row.modified,
    oneLine(row.title ?? '', 60) || '-'])) : 'no open Intent without a live Ticket'
  return [head, '', recipes, '', open].join('\n')
}

/** What an occurrence became, for one table cell: `ticket t7`, `run wf-ab12`, or `-`. */
const becameCell = (row: OccurrenceOutcome): string => row.became ? `${row.became.kind} ${row.became.id}` : '-'

/** `scheduled outcomes`: each occurrence with the earlier due ones it stands for, what it became and how that ended, newest due first. */
export function scheduledOutcomesText(answer: ScheduledOutcomes): string {
  if (!answer.occurrences.length) return answer.item === undefined ? 'no scheduled occurrence' : `no occurrence of ${answer.item}`
  const rows = table(['DUE', 'AGENCY', 'ITEM', 'MISSED', 'STATE', 'OUTCOME', 'BECAME', 'WHY'], answer.occurrences.map(row => [row.due, row.agency, row.item,
    String(row.missed), row.state, cell(row.outcome), becameCell(row), oneLine(row.reason ?? '', 60) || '-']))
  return answer.more ? `${rows}\n\nolder occurrences exist; --limit shows more` : rows
}

interface WorkerRow extends PsRow { role: string; agency: string; recipe: string; cwd: string; ticket?: string; hc: { state: string; status: string | null } | null }

function psText(rows: WorkerRow[]): string {
  if (!rows.length) return 'no workers'
  return table(['WORKER', 'AGENCY', 'ROLE', 'STATE', 'HC', 'TICKET', 'RECIPE', 'FOLDER', 'ADDRESS'], rows.map(row => [row.worker, row.agency, row.role, row.state,
    row.hc ? row.hc.status ?? row.hc.state : 'gone', cell(row.ticket), row.recipe, cell(row.cwd), row.address]))
}

/** A run's state word: `held` while a hold is on it, as the floor keeps a held run's `state` at `running`. */
const runState = (run: RunStatus): string => run.hold ? 'held' : run.state

/** What a run's measured nodes spent, and how many ended unmeasured; undefined while no node is either. */
function usageText(usage: RunStatus['usage'] | undefined): string | undefined {
  if (!usage || (!usage.measured_nodes && !usage.unmeasured_nodes)) return undefined
  const nodes = (n: number): string => `${n} ${n === 1 ? 'node' : 'nodes'}`
  const measured = usage.total ? `${usage.total.outputTokens} output and ${usage.total.inputTokens} input tokens over ${nodes(usage.measured_nodes)}` : 'no node measured'
  return usage.unmeasured_nodes ? `${measured}; ${nodes(usage.unmeasured_nodes)} not measured` : measured
}

/** The scheduled occurrence that started a run, as `scheduled outcomes` names it; undefined for a run a person or another Source started. */
const occurrenceText = (ref: RunStatus['occurrence']): string | undefined =>
  ref && `${ref.occurrence} (item ${ref.item} of agency ${ref.agency}, due ${ref.due})`

/** `workflow ls` and `workflow status` with no run: one row a run, the newest first as the floor sends them. */
function runsText(answer: { runs: RunStatus[] }): string {
  if (!answer.runs.length) return 'no workflow runs'
  return table(['RUN', 'NAME', 'STATE', 'NODES', 'STARTED', 'OCCURRENCE', 'ERROR'], answer.runs.map(run => [run.run_id, cell(run.name), runState(run),
    String(run.nodes.length), run.started_at, cell(run.occurrence?.occurrence), cell(run.error && oneLine(run.error, 60))]))
}

/** `workflow status <run>`: the run's fields, then a row a node. */
function runText(answer: { runs: RunStatus[] }): string {
  return answer.runs.map(run => {
    const { hold } = run
    const head = fields([['run', run.run_id], ['name', run.name], ['state', runState(run)], ['folder', run.cwd], ['started', run.started_at],
      ['ended', run.ended_at], ['error', run.error && oneLine(run.error, 100)],
      ['held', hold && `by ${hold.by} at ${hold.at}${hold.after ? ` after ${hold.after}` : ''}${hold.reason ? `: ${oneLine(hold.reason, 80)}` : ''}`],
      ['occurrence', occurrenceText(run.occurrence)],
      ['budget', run.budget === undefined ? undefined : `${run.budget} output tokens`], ['tokens', usageText(run.usage)]])
    const nodes = run.nodes.length ? table(['NODE', 'LABEL', 'STATE', 'TICKET', 'WHY'], run.nodes.map(node => [node.node, cell(node.label ?? node.phase),
      node.state, cell(node.ticket_id), cell(node.reason && oneLine(node.reason, 60))])) : 'no nodes yet'
    return `${head}\n\n${nodes}`
  }).join('\n\n')
}

/** `workflow trace`: one row a journal line, as the interpreter wrote it, with the label, result or error it carries. */
function traceText(answer: RunTrace): string {
  if (!answer.lines.length) return `run ${answer.run_id}: an empty journal`
  return table(['TYPE', 'KEY', 'AGENT', 'DETAIL'], answer.lines.map(line => {
    if (line.type === 'launched' || line.type === 'resumed') return [line.type, '-', '-', '-']
    const detail = line.type === 'started' ? line.label ?? line.phase : line.type === 'failed' ? line.error
      : typeof line.result === 'string' ? line.result : JSON.stringify(line.result)
    return [line.type, line.key, line.agentId, cell(detail && oneLine(detail, 80))]
  }))
}

function whoamiText(hello: HelloResult): string {
  return fields([['role', hello.role], ['worker', hello.worker], ['ticket', hello.ticket], ['assignment', hello.assignment],
    ['recipe', hello.recipe], ['floor', `${hello.floor.id} (agency ${hello.floor.version})`]])
}

interface TicketRow { id: string; title: string; agency: string; stage: string; action?: string; assignment?: { id: string; state: string }
  report?: { state: string; summary: string }; attention?: string; updatedAt: string }

function ticketLsText(rows: TicketRow[]): string {
  if (!rows.length) return 'no tickets'
  return table(['TICKET', 'AGENCY', 'STAGE', 'ASSIGNMENT', 'REPORT', 'UPDATED', 'TITLE'], rows.map(row => [row.id, row.agency,
    row.action ? `${row.stage}/${row.action}` : row.stage, row.assignment ? `${row.assignment.id} ${row.assignment.state}` : '-',
    cell(row.report?.state), row.updatedAt, oneLine(row.title, 60)]))
}

interface TicketShow { ticket: Record<string, unknown> & { id: string; title: string }; binding?: Record<string, unknown>
  events: { seq: number; at: string; type: string }[] }

/** What a Ticket follows, as `github:42 (open)` or `github:42 (merged)`, and which of those it opened itself (its claimed pull requests). */
function followsOf(ticket: TicketShow['ticket']): { claimed?: string; follows?: string } {
  const follows = Array.isArray(ticket.follows) ? ticket.follows.filter(isRecord) : []
  const shown = (items: Record<string, unknown>[]) => items.map(item =>
    `${cell(item.thread)} (${isRecord(item.closed) ? cell(item.closed.outcome) : 'open'})`).join(', ')
  const own = follows.filter(item => item.own === true)
  return { ...own.length ? { claimed: shown(own) } : {}, ...follows.length ? { follows: shown(follows) } : {} }
}

function ticketShowText(shown: TicketShow): string {
  const { ticket, binding } = shown
  const { claimed, follows } = followsOf(ticket)
  const assignments = Array.isArray(ticket.assignments) ? ticket.assignments.filter(isRecord) : []
  const last = assignments.at(-1)
  const report = last && isRecord(last.report) ? last.report : undefined
  const head = fields([['ticket', ticket.id], ['title', ticket.title], ['ended', ticket.ended === undefined ? undefined : cell(ticket.ended)],
    ['attention', isRecord(ticket.attention) ? cell(ticket.attention.question) : undefined],
    ['assignment', last ? `${cell(last.id)} ${cell(last.state)} (${assignments.length} in all)` : undefined],
    ['report', report ? `${cell(report.state)}: ${cell(report.summary)}` : undefined],
    ['claimed', claimed], ['follows', follows],
    ['worker', binding ? `${cell(binding.name)} ${cell(binding.address)} ${cell(binding.state)}` : undefined],
    ['recipe', binding ? cell(binding.recipe) : undefined]])
  if (!shown.events.length) return head
  return `${head}\n\n${table(['SEQ', 'AT', 'EVENT'], shown.events.map(event => [String(event.seq), event.at, event.type]))}`
}

function viewText(answer: ViewAnswer, call: VerbCall): string {
  if (flag(call.values, 'sql')) return answer.sql
  if (!answer.rows.length) return `${answer.name}: no rows`
  return table(answer.columns, answer.rows.map(row => row.map(value => cell(value))))
}

interface RecipeRow { name: string; harness: string; model?: string; use_when?: string; default: boolean }

function recipeLsText(rows: RecipeRow[]): string {
  if (!rows.length) return 'no recipes'
  return table(['RECIPE', 'HARNESS', 'MODEL', 'DEFAULT', 'USE WHEN'], rows.map(row => [row.name, row.harness, cell(row.model),
    row.default ? 'yes' : '', oneLine(row.use_when ?? '', 60)]))
}

/** What `recipe.reload` answers (`@factory-floor/floor` `RecipeReload`, plus the workers of removed recipes). */
interface RecipeReloadAnswer {
  path: string; recipes: string[]; defaultRecipe: string; previousDefault?: string; added: string[]; removed: string[]; changed: string[]
  notReloaded: string[]; note: string; orphaned?: { worker: string; recipe: string }[]
}

function recipeReloadText(answer: RecipeReloadAnswer): string {
  const names = (list: string[]) => list.join(', ') || '-'
  const lines = [`reloaded ${answer.recipes.length} recipe${answer.recipes.length === 1 ? '' : 's'} from ${answer.path}`, fields([
    ['default', answer.previousDefault ? `${answer.defaultRecipe} (was ${answer.previousDefault})` : answer.defaultRecipe],
    ['added', names(answer.added)], ['removed', names(answer.removed)], ['changed', names(answer.changed)],
    ['not reloaded', answer.notReloaded.length ? `${answer.notReloaded.join(', ')} (a restart applies them)` : '-'],
  ])]
  for (const row of answer.orphaned ?? []) lines.push(`worker ${row.worker} still runs under the removed recipe ${row.recipe}; a relaunch of it is refused`)
  return lines.join('\n')
}

function optional(values: Values, name: string): Record<string, string> {
  const value = text(values, name)
  return value === undefined ? {} : { [name]: value }
}

/** Refuses a closure the floor would refuse, before connecting: `invalid_params`, exit 6. */
function closureParams(id: string, values: Values): { id: string; reason: string; target?: string } {
  const reason = text(values, 'reason')
  const target = text(values, 'target')
  try {
    validateClosure(reason, target)
  } catch (error) {
    if (error instanceof ClosureError) throw new ControlError('invalid_params', error.message, { data: { code: error.code } })
    throw error
  }
  return { id, reason: reason!, ...target === undefined ? {} : { target } }
}

/**
 * `relay [--watch]`: the floor's relay frames as NDJSON, one per line, as they come. Without `--watch` it stops after the
 * snapshot. With it, it runs until the floor closes the stream (unavailable, exit 5) or the reader goes away (exit 0).
 */
async function relay(call: VerbCall): Promise<number> {
  const watch = flag(call.values, 'watch')
  const { io } = call
  let snapshot!: () => void
  const first = new Promise<undefined>(resolve => { snapshot = () => { resolve(undefined) } })
  let leave!: () => void
  const gone = new Promise<'gone'>(resolve => { leave = () => { resolve('gone') } })
  const dispose = watch ? io.watchReader?.(leave) : undefined
  try {
    const { ended } = await call.stream<RelayWatchResult>('events.watch', { frames: 'relay' }, frame => {
      io.out(`${JSON.stringify(frame)}\n`)
      snapshot()
    })
    const closed = ended.then(why => ({ why }))
    const outcome = await Promise.race(watch ? [closed, gone] : [closed, first])
    if (outcome === 'gone' || outcome === undefined) return 0
    throw new ControlError('unavailable', `the floor closed the relay stream: ${outcome.why}`,
      { hint: 'run agency relay again: a new stream starts with a fresh snapshot' })
  } finally {
    dispose?.()
  }
}

// --- the table ---------------------------------------------------------------------------------------------------

const FLOOR = 'floor'
const WORKERS = 'workers'
const TICKETS = 'tickets'
const WORKFLOWS = 'workflow runs'
const SCHEDULED = 'scheduled work'
const RECIPES = 'recipes'

const NOT_BUILT = 'No handler answers this method yet, so the floor answers not_found (exit 3).'

export const VERBS: readonly Verb[] = [
  {
    name: 'status', group: FLOOR, synopsis: '[--estate]', args: [0, 0], method: 'status',
    options: { estate: { type: 'boolean', help: 'Show the estate instead: the work in process of each recipe beside the open Intents no live Ticket works on.' } },
    summary: 'One screen: running or paused, hc, the Sources that are on with their health, Tickets and workers, launches held with why, what needs a person.',
    notes: ['`--estate` calls the method `estate`. Per recipe: its work in process; no number limits how many workers run. Beside it: each Intent file of each agency the intent Source reads (the master agency\'s `~/.agency/intent` alone while the Source is off) that no live Ticket works on, with its agency and where it stands. It writes nothing.'],
    run: async call => {
      const estate = flag(call.values, 'estate')
      const result = await call.call(estate ? 'estate' : 'status')
      call.print(result, estate ? estateText : statusText)
      return 0
    },
  },
  rpc<{ paused: boolean }>({ name: 'pause', group: FLOOR, synopsis: '--reason <text>', args: [0, 0], method: 'pause',
    options: { reason: reasonOpt('Why (required).') },
    params: call => ({ reason: required(call.values, 'reason') }), human: r => r.paused ? 'paused' : 'running',
    summary: 'Pause processing: Sources still record Triggers; evaluation, launches and replies wait.' }),
  rpc<{ paused: boolean }>({ name: 'resume', group: FLOOR, synopsis: '[--reason <text>]', args: [0, 0], method: 'resume',
    options: { reason: reasonOpt('Why.') }, params: call => ({ ...optional(call.values, 'reason') }),
    human: r => r.paused ? 'paused' : 'running', summary: 'Resume processing.' }),
  rpc({ name: 'up', group: FLOOR, synopsis: '[--existing|--plan|--fresh]', args: [0, 0], method: 'up',
    options: { existing: { type: 'boolean', help: 'Restore the standing workers that are there (the default).' },
      plan: { type: 'boolean', help: 'Only print what up would do.' },
      fresh: { type: 'boolean', help: 'Start a standing worker fresh where it cannot be restored.' } },
    params: call => {
      const modes = (['existing', 'plan', 'fresh'] as const).filter(mode => flag(call.values, mode))
      if (modes.length > 1) throw new UsageError('give one of --existing, --plan, --fresh')
      return { mode: modes[0] ?? 'existing' }
    },
    summary: 'Bring the standing workers up.' }),
  rpc({ name: 'down', group: FLOOR, synopsis: '--reason <text>', args: [0, 0], method: 'down', options: { reason: reasonOpt('Why (required).') },
    params: call => ({ reason: required(call.values, 'reason') }), summary: 'Take the standing workers down.' }),
  rpc<HelloResult>({ name: 'whoami', group: FLOOR, synopsis: '', args: [0, 0], method: 'whoami', human: whoamiText,
    summary: 'Who the floor takes this connection to be: the person, or a worker on its Ticket.' }),
  rpc({ name: 'say', group: FLOOR, synopsis: '<text>... [--to <ticket>] [--recipe <name>]', args: [1, Infinity], method: 'say',
    options: { to: { type: 'string', value: '<ticket>', help: 'Tell this Ticket\'s worker instead of the floor.' },
      recipe: { type: 'string', value: '<name>', help: 'Run the request under this recipe instead of the floor\'s default.' } },
    params: call => ({ text: words(call.positionals, 0), ...optional(call.values, 'to'), ...optional(call.values, 'recipe') }),
    summary: 'Tell the floor something as its owner (a direct Trigger), or a Ticket with --to.',
    notes: ['`bin/floor-say` is the same verb: `floor-say <text>...`.'] }),
  rpc<ViewAnswer>({ name: 'view', group: FLOOR, synopsis: '<name> [--sql] [--limit <n>]', args: [1, 1], method: 'view',
    options: { sql: { type: 'boolean', help: 'Print the view\'s SQL instead of running it.' },
      limit: { type: 'string', value: '<n>', help: 'At most this many rows.' } },
    params: call => {
      const limit = count(call.values, 'limit')
      return { name: call.positionals[0], ...flag(call.values, 'sql') ? { sql: true } : {}, ...limit ? { limit } : {} }
    },
    human: viewText, summary: 'A named view as a table: needs-me, running, parked, held, recent.' }),

  rpc<WorkerRow[]>({ name: 'ps', group: WORKERS, synopsis: '[--all] [--agency <id>]', args: [0, 0], method: 'ps',
    options: { all: { type: 'boolean', help: 'Include the ended workers.' }, agency: { type: 'string', value: '<id>', help: 'Only the workers of this agency.' } },
    params: call => ({ ...flag(call.values, 'all') ? { all: true } : {}, ...optional(call.values, 'agency') }), human: psText,
    summary: 'The floor\'s workers, with their agency: each binding joined with its hc terminal.' }),
  {
    name: 'relay', group: WORKERS, synopsis: '[--watch]', args: [0, 0], method: 'events.watch',
    options: { watch: { type: 'boolean', help: 'Keep printing a frame per change until the floor or the reader goes away.' } },
    summary: 'The workers as NDJSON relay frames for a rail (the protocol Imagine\'s session catalogue reads): a snapshot, then with --watch every change.',
    notes: [
      'Each line is one JSON frame of `events.watch {frames: \'relay\'}`. First `{"version":1,"type":"snapshot","epoch":…,"seq":…,"sessions":{<sessionId>: <row>}}`; then, with `--watch`, `{"version":1,"type":"upsert","epoch":…,"seq":…,"session":<row>}` or `{…,"type":"remove","sessionId":…}`, each with the next `seq` of the same `epoch`. A new stream may start a new epoch: a reader takes its snapshot as the new baseline.',
      'A row: `sessionId` (the worker name, each `.` as `_`), `title` (its Ticket\'s, else the worker name), `status` (`working`, `needs-approval`, `needs-answer`, `finished`, `failed` or `idle`), `revision` and `attentionRevision` (the `seq` of its last change, and of its last status or count change), `pendingApprovals`, `pendingQuestions`, `updatedAt` (ms); and the floor\'s own `worker`, `role`, `state`, `recipe`, `harness`, `ticket`, `assignment`, `report`, `word` (hc\'s OSC 7501 word), `why` (the codes behind the counts) and `question`.',
      'The rows are the workers of `agency ps --all`, less the Assignment workers that ended longer ago than the control row\'s `relayKeepEndedMinutes` (default 60).',
      'With `--watch` it runs until the floor closes the stream (exit 5; run it again for a fresh snapshot) or its reader goes away: stdin, when it is a pipe, reaches its end, or stdout breaks (exit 0). `--json` changes nothing: every line is JSON.',
    ],
    run: relay,
  },
  {
    name: 'attach', group: WORKERS, synopsis: '<worker> [--read-only]', args: [1, 1], method: 'ps',
    options: { 'read-only': { type: 'boolean', help: 'Watch without typing (hc attach --observe).' } },
    summary: 'Attach this terminal to a worker\'s hc terminal; Ctrl+\\ detaches and leaves it running.',
    notes: ['Finds the worker through `ps`, then runs `$HC_BIN attach <address>` (default `herdr-core`) with a cleaned environment, so a core it might start inherits no tokens. Exits with hc\'s code.'],
    run: async call => {
      const row = attachTarget(await call.call<WorkerRow[]>('ps', {}), call.positionals[0]!)
      return attach(call.io, row, flag(call.values, 'read-only'))
    },
  },
  rpc<{ text: string }>({ name: 'read', group: WORKERS, synopsis: '<worker> [--lines <n>]', args: [1, 1], method: 'worker.read',
    options: { lines: { type: 'string', value: '<n>', help: 'The last this many lines.' } },
    params: call => { const lines = count(call.values, 'lines'); return { worker: call.positionals[0], ...lines ? { lines } : {} } },
    human: r => r.text, summary: 'The screen of one of the floor\'s workers.' }),
  rpc({ name: 'send', group: WORKERS, synopsis: '<worker> <text>... [--wait] [--if idle|working] [--force] [--timeout <s>]', args: [2, Infinity],
    method: 'worker.send',
    options: { wait: { type: 'boolean', help: 'Wait until the worker has taken the text.' },
      if: { type: 'string', value: 'idle|working', help: 'Send only while the worker shows this status.' },
      force: { type: 'boolean', help: 'Send although the worker\'s program is blocked on a question.' },
      timeout: { type: 'string', value: '<s>', help: 'How long --wait waits, in seconds.' } },
    params: call => {
      const when = text(call.values, 'if')
      if (when !== undefined && when !== 'idle' && when !== 'working') throw new UsageError('--if takes idle or working')
      const timeout = count(call.values, 'timeout')
      return { worker: call.positionals[0], text: words(call.positionals, 1), ...flag(call.values, 'wait') ? { wait: true } : {},
        ...when ? { if: when } : {}, ...flag(call.values, 'force') ? { force: true } : {}, ...timeout ? { timeout } : {} }
    },
    timeoutMs: call => flag(call.values, 'wait') ? Math.max(CALL_TIMEOUT_MS, ((count(call.values, 'timeout') ?? 600) + 15) * 1000) : CALL_TIMEOUT_MS,
    summary: 'A guarded send to one of the floor\'s workers: a program blocked on a question refuses it (exit 9).' }),
  ...([
    { decision: 'approve', done: 'approved', summary: 'Approve, this once, the permission prompt a worker is blocked on: hc presses the prompt\'s choice 1 (Yes). Only a person can.',
      also: ' A prompt whose screen numbers no choices, such as Claude\'s folder-trust dialog, is refused: answer it with `agency attach`.' },
    { decision: 'deny', done: 'denied', summary: 'Deny the permission prompt a worker is blocked on: hc presses Escape. Only a person can.',
      also: ' Claude Code also ends its turn on Escape ("Interrupted · What should Claude do instead?"): the worker waits idle, so `agency send` it what to do next.' },
  ] as const).map(({ decision, done, summary, also }) => rpc<{ worker: string; asked?: string }>({ name: decision, group: WORKERS, synopsis: '<worker>',
    args: [1, 1], method: 'approval.answer', params: call => ({ worker: call.positionals[0], decision }),
    human: r => `${done} ${r.worker}${r.asked ? `: ${oneLine(r.asked, 100)}` : ''}`, summary,
    notes: [`\`agency status\` and \`agency view needs-me\` show what each blocked worker asks; \`agency read <worker>\` shows its screen.${also}`] })),
  rpc({ name: 'adopt', group: WORKERS, synopsis: '<terminal> --as <name> [--role worker] [--recipe <name>] [--force]', args: [1, 1],
    method: 'worker.adopt',
    options: { as: { type: 'string', value: '<name>', help: 'The standing worker it becomes (required).' },
      role: { type: 'string', value: 'worker', help: 'Its role when no standing entry of that name sets one (only worker).' },
      recipe: { type: 'string', value: '<name>', help: 'The recipe it is recorded under when no standing entry of that name sets one.' },
      force: { type: 'boolean', help: 'Adopt a terminal labelled owner=… (a person\'s own terminal) anyway.' } },
    params: call => {
      const role = text(call.values, 'role')
      if (role !== undefined && role !== 'worker') throw new UsageError('--role takes worker: the floor has no brain')
      return { terminal: call.positionals[0], as: required(call.values, 'as'), ...role ? { role } : {}, ...optional(call.values, 'recipe'),
        ...flag(call.values, 'force') ? { force: true } : {} }
    },
    summary: 'Bind an existing hc terminal as a standing worker.' }),
  rpc({ name: 'discover', group: WORKERS, synopsis: '', args: [0, 0], method: 'worker.discover',
    summary: 'hc terminals the floor has not bound.', notes: [NOT_BUILT] }),
  rpc({ name: 'handover', group: WORKERS, synopsis: '<worker> --to <name>', args: [1, 1], method: 'worker.handover',
    options: { to: { type: 'string', value: '<name>', help: 'The successor (required).' } },
    params: call => ({ worker: call.positionals[0], to: required(call.values, 'to') }),
    summary: 'Hand a standing worker over to a successor.', notes: [NOT_BUILT] }),

  rpc<TicketRow[]>({ name: 'ticket ls', group: TICKETS, synopsis: '[--open] [--agency <id>] [--limit <n>]', args: [0, 0], method: 'ticket.ls',
    options: { open: { type: 'boolean', help: 'Open Tickets only.' }, agency: { type: 'string', value: '<id>', help: 'Only the Tickets of this agency.' },
      limit: { type: 'string', value: '<n>', help: 'At most this many (default 100).' } },
    params: call => { const limit = count(call.values, 'limit'); return { ...flag(call.values, 'open') ? { open: true } : {}, ...optional(call.values, 'agency'), ...limit ? { limit } : {} } },
    human: ticketLsText, summary: 'Tickets with their agency, newest first.' }),
  rpc<TicketShow>({ name: 'ticket show', group: TICKETS, synopsis: '<id>', args: [1, 1], method: 'ticket.show',
    params: call => ({ id: call.positionals[0] }), human: ticketShowText, summary: 'One Ticket with its hc binding and its events.' }),
  rpc<{ ticket: string; undelivered: number }>({ name: 'ticket note', group: TICKETS, synopsis: '<id> <text>...', args: [2, Infinity],
    method: 'ticket.note', params: call => ({ id: call.positionals[0], text: words(call.positionals, 1) }),
    human: r => `noted on ${r.ticket}; ${r.undelivered} undelivered`, summary: 'Give an open Ticket\'s worker a fact, as context.' }),
  rpc<{ ticket: string; assignment: string; recipe?: string }>({ name: 'ticket retry', group: TICKETS, synopsis: '<id> [--recipe <name>]',
    args: [1, 1], method: 'ticket.retry', options: { recipe: { type: 'string', value: '<name>', help: 'Run the retry under this recipe.' } },
    params: call => ({ id: call.positionals[0], ...optional(call.values, 'recipe') }),
    human: r => `retried ${r.ticket}: assignment ${r.assignment}${r.recipe ? ` under ${r.recipe}` : ''}`,
    summary: 'Retry a Ticket whose worker reported failed or blocked.' }),
  rpc<{ ticket: string; ended?: unknown }>({ name: 'ticket close', group: TICKETS, synopsis: '<id> --reason <reason> [--target <t>]', args: [1, 1],
    method: 'ticket.close',
    options: { reason: { type: 'string', value: '<reason>', help: `Why it ends (required): ${CLOSURE_REASONS.join(', ')}.` },
      target: { type: 'string', value: '<t>', help: 'The successor, who it went up to, or the new owner (superseded, escalation, handed_off_to need one).' } },
    params: call => closureParams(call.positionals[0]!, call.values),
    human: r => `closed ${r.ticket}${isRecord(r.ended) && r.ended.reason ? `: ${cell(r.ended.reason)}` : ''}`,
    summary: 'End a Ticket with a closure reason.',
    notes: ['A missing or unknown reason, or a missing target, is refused before the floor is asked: invalid_params, exit 6.'] }),
  rpc<{ ticket: string; assignment: string; recipe: string }>({ name: 'ticket handoff', group: TICKETS, synopsis: '<id> --to <recipe>', args: [1, 1],
    method: 'ticket.handoff', options: { to: { type: 'string', value: '<recipe>', help: 'The recipe the Ticket runs under next (required).' } },
    params: call => ({ id: call.positionals[0], to: required(call.values, 'to') }),
    human: r => `handed ${r.ticket} to recipe ${r.recipe}: assignment ${r.assignment}`,
    summary: 'End the current Assignment and run the Ticket under another recipe.' }),
  rpc<{ ticket: string; attention: { question: string } }>({ name: 'ticket block', group: TICKETS, synopsis: '<id> --on <what> --why <text>',
    args: [1, 1], method: 'ticket.block',
    options: { on: { type: 'string', value: '<what>', help: 'What it waits on (required).' }, why: reasonOpt('Why (required).') },
    params: call => ({ id: call.positionals[0], on: required(call.values, 'on'), why: required(call.values, 'why') }),
    human: r => `blocked ${r.ticket}: ${r.attention.question}`, summary: 'Mark a Ticket blocked on something, for a person; its worker is told.' }),
  rpc<{ ticket: string; resolved: string }>({ name: 'ticket resolve', group: TICKETS, synopsis: '<id> [<answer>...]', args: [1, Infinity],
    method: 'ticket.resolve',
    params: call => ({ id: call.positionals[0], ...call.positionals.length > 1 ? { text: words(call.positionals, 1) } : {} }),
    human: r => `resolved ${r.ticket}: ${r.resolved}`, summary: 'Clear a Ticket\'s open question; an answer is told to its worker.' }),
  rpc<{ ticket: string; message: string; state: string; reused: boolean }>({ name: 'inbox leave', group: TICKETS, synopsis: '<id> <text>... [--message <id>]',
    args: [2, Infinity], method: 'inbox.leave',
    options: { message: { type: 'string', value: '<id>', help: 'An id for the message; leaving it again with the same text answers the one kept.' } },
    params: call => ({ id: call.positionals[0], text: words(call.positionals, 1), ...optional(call.values, 'message') }),
    human: r => `${r.reused ? 'already kept' : 'kept'} message ${r.message} for the worker of ${r.ticket}: ${r.state}`,
    summary: 'Leave a message in an open Ticket\'s inbox; its running worker is typed one doorbell line and reads it through its tool.' }),
  rpc<{ ticket: string; id: string; seq: number; from: string; at: string; state: string; ringUncertain?: boolean; text: string }[]>({ name: 'inbox ls', group: TICKETS, synopsis: '[<id>]',
    args: [0, 1], method: 'inbox.ls', params: call => call.positionals[0] === undefined ? {} : { id: call.positionals[0] },
    // A doorbell whose answer was lost is never typed again: `rung (unconfirmed)` says to read the worker's screen.
    human: rows => rows.length ? rows.map(row => [row.ticket, row.id, row.state === 'rung' && row.ringUncertain ? 'rung (unconfirmed)' : row.state,
      row.from, row.at, oneLine(row.text, 60)].join('  ')).join('\n') : 'no messages',
    summary: 'The messages left for a Ticket\'s worker, or for every open Ticket, with where each stands: queued, rung, read, delivered or superseded.' }),
  rpc<{ ticket: string; messages: { id: string; from: string; at: string; text: string }[] }>({ name: 'inbox read', group: TICKETS, identity: 'worker', synopsis: '', args: [0, 0],
    method: 'inbox.read', human: r => r.messages.length ? r.messages.map(row => `${row.id} (${row.from}, ${row.at}):\n${row.text}`).join('\n\n') : 'no messages',
    summary: 'A worker reads the messages left for it; they stay until it acknowledges them.',
    notes: ['It says hello with `$HC_TERMINAL_ID` (else `$AGENCY_WORKER`) and the token in `$AGENCY_FLOOR_TOKEN_FILE` first. Outside a worker\'s terminal it exits 13 without connecting.'] }),
  rpc<{ ticket: string; acknowledged: string[] }>({ name: 'inbox ack', group: TICKETS, identity: 'worker', synopsis: '[<message-id>...]', args: [0, Infinity],
    method: 'inbox.ack', params: call => call.positionals.length ? { ids: call.positionals } : {},
    human: r => `acknowledged ${r.acknowledged.length} message${r.acknowledged.length === 1 ? '' : 's'}`,
    summary: 'A worker acknowledges the messages it read (all of them without ids); the person then sees them as delivered.' }),
  rpc<{ ticket: string; state: string }>({ name: 'report', group: TICKETS, identity: 'worker',
    synopsis: '<state> <summary>... [--pr <number>] [--human-action <text>] [--question-for <trigger>] [--reply-to <trigger>]', args: [2, Infinity], method: 'report',
    options: { 'human-action': { type: 'string', value: '<text>', help: 'What a person must do (required with blocked).' },
      'question-for': { type: 'string', value: '<trigger>', help: 'The Trigger whose asker the question is for.' },
      'reply-to': { type: 'string', value: '<trigger>', help: 'The Trigger this report answers.' },
      pr: { type: 'string', value: '<number>', help: 'The pull request of this work: the Ticket follows it and ends when it merges.' } },
    params: call => {
      const pr = text(call.values, 'pr')
      if (pr !== undefined && !/^[1-9]\d*$/.test(pr)) throw new UsageError('--pr takes a pull request number')
      const human = text(call.values, 'human-action')
      const question = text(call.values, 'question-for')
      const reply = text(call.values, 'reply-to')
      return { state: call.positionals[0], summary: words(call.positionals, 1), ...human === undefined ? {} : { human_action: human },
        ...question === undefined ? {} : { question_for_trigger_id: question }, ...reply === undefined ? {} : { reply_to_trigger_id: reply },
        ...pr === undefined ? {} : { pr_number: Number(pr) } }
    },
    human: r => `reported ${r.state} on ticket ${r.ticket}`,
    summary: 'A worker reports on its own Ticket: progress, ready, blocked, failed or dropped.',
    notes: ['It says hello with `$HC_TERMINAL_ID` (else `$AGENCY_WORKER`) and the token in `$AGENCY_FLOOR_TOKEN_FILE` first. Outside a worker\'s terminal it exits 13 without connecting.'] }),

  rpc({ name: 'workflow start', group: WORKFLOWS, synopsis: '<script> [--cwd <dir>] [--args <json>] [--recipe <name>] [--max-agents <n>] [--budget <tokens>]',
    args: [1, 1], method: 'workflow.start',
    options: { cwd: { type: 'string', value: '<dir>', help: 'The directory every node works in (default: here).' },
      args: { type: 'string', value: '<json>', help: 'The value the script reads as args.' },
      recipe: { type: 'string', value: '<name>', help: 'The nodes\' default recipe.' },
      'max-agents': { type: 'string', value: '<n>', help: 'The run\'s lifetime cap on agent() calls (default 1000).' },
      budget: { type: 'string', value: '<tokens>', help: 'The run\'s token ceiling: output tokens its nodes reported (default none).' } },
    params: call => {
      const raw = text(call.values, 'args')
      let args: unknown
      if (raw !== undefined) {
        try {
          args = JSON.parse(raw)
        } catch {
          throw new UsageError(`--args is not JSON: ${raw}`)
        }
      }
      const script = call.positionals[0]!
      const cwd = text(call.values, 'cwd')
      const maxAgents = count(call.values, 'max-agents')
      const budget = count(call.values, 'budget')
      return { script: isAbsolute(script) ? script : resolve(call.io.cwd, script), cwd: cwd === undefined ? call.io.cwd : resolve(call.io.cwd, cwd),
        ...raw === undefined ? {} : { args }, ...optional(call.values, 'recipe'), ...maxAgents ? { max_agents: maxAgents } : {},
        ...budget ? { budget } : {} }
    },
    timeoutMs: () => 5 * CALL_TIMEOUT_MS,
    summary: 'Start a workflow run of a script: each agent() call becomes a node Ticket with no Eval.' }),
  rpc({ name: 'workflow status', group: WORKFLOWS, synopsis: '[<run>]', args: [0, 1], method: 'workflow.status',
    params: call => call.positionals[0] === undefined ? {} : { run: call.positionals[0] },
    human: (answer: { runs: RunStatus[] }, call) => call.positionals[0] === undefined ? runsText(answer) : runText(answer), summary: 'One run\'s state, or the newest runs.' }),
  rpc({ name: 'workflow ls', group: WORKFLOWS, synopsis: '', args: [0, 0], method: 'workflow.ls', human: runsText, summary: 'The newest runs.' }),
  rpc({ name: 'workflow trace', group: WORKFLOWS, synopsis: '<run>', args: [1, 1], method: 'workflow.trace',
    params: call => ({ run: call.positionals[0] }), human: traceText, summary: 'One run\'s journal.' }),
  rpc({ name: 'workflow abort', group: WORKFLOWS, synopsis: '<run> [--reason <text>]', args: [1, 1], method: 'workflow.abort',
    options: { reason: reasonOpt('Why.') }, params: call => ({ run: call.positionals[0], ...optional(call.values, 'reason') }),
    summary: 'End a run: its open node Tickets stop.' }),
  rpc({ name: 'workflow hold', group: WORKFLOWS, synopsis: '<run> [--reason <text>]', args: [1, 1], method: 'workflow.hold',
    options: { reason: reasonOpt('Why.') }, params: call => ({ run: call.positionals[0], ...optional(call.values, 'reason') }),
    summary: 'Hold a run between nodes: running nodes finish, none starts, until it is resumed.',
    notes: ['A held run stays held across a restart of the floor. `agency workflow status <run>` says who held it, when, and after which node.'] }),
  rpc({ name: 'workflow resume', group: WORKFLOWS, synopsis: '<run>', args: [1, 1], method: 'workflow.resume',
    params: call => ({ run: call.positionals[0] }), summary: 'Resume a held run from its journal; no finished node runs again.' }),

  rpc<ScheduledOutcomes>({ name: 'scheduled outcomes', group: SCHEDULED, synopsis: '[<item>] [--agency <id>] [--limit <n>]', args: [0, 1], method: 'scheduled.outcomes',
    options: { agency: { type: 'string', value: '<id>', help: 'Only the items of this agency.' }, limit: { type: 'string', value: '<n>', help: 'At most this many (default 20).' } },
    params: call => { const limit = count(call.values, 'limit'); return { ...call.positionals[0] === undefined ? {} : { item: call.positionals[0] }, ...optional(call.values, 'agency'), ...limit ? { limit } : {} } },
    human: scheduledOutcomesText, summary: 'What each scheduled occurrence became (a Ticket or a workflow run) and how that ended.',
    notes: ['A read of the floor\'s own records: it writes nothing. `scheduled ls`, `history` and `run` belong to the heartbeat\'s CLI; this is what the floor made of the records it dropped. An `open` occurrence became a Ticket or run that has not ended; `agency workflow status <run>` names the occurrence of a run it started.'] }),

  rpc<RecipeRow[]>({ name: 'recipe ls', group: RECIPES, synopsis: '', args: [0, 0], method: 'recipe.ls', human: recipeLsText,
    summary: 'The recipes workers run under.' }),
  rpc({ name: 'recipe show', group: RECIPES, synopsis: '<name>', args: [1, 1], method: 'recipe.show',
    params: call => ({ name: call.positionals[0] }), summary: 'One recipe.' }),
  {
    name: 'recipe check', group: RECIPES, synopsis: '[<name>]', args: [0, 1], method: 'recipe.check',
    summary: 'Check each recipe against hc (its template) and the host (its directory; for a step recipe, its promoted steps/<name>, which must be there and executable).', notes: ['Exits 1 when a recipe has a problem.'],
    run: async call => {
      const rows = await call.call<{ name: string; ok: boolean; problems: string[] }[]>('recipe.check',
        call.positionals[0] === undefined ? {} : { name: call.positionals[0] })
      call.print(rows, (answer: typeof rows) => table(['RECIPE', 'OK', 'PROBLEMS'],
        answer.map(row => [row.name, row.ok ? 'yes' : 'no', row.problems.join('; ') || '-'])))
      return rows.every(row => row.ok) ? 0 : 1
    },
  },
  rpc<RecipeReloadAnswer>({ name: 'recipe reload', group: RECIPES, synopsis: '', args: [0, 0], method: 'recipe.reload', human: recipeReloadText,
    summary: 'Read the recipes from floor.jsonc again.',
    notes: ['Swaps the recipes and defaultRecipe at once; running workers keep the argv they started with. standing, executor and every other block wait for a restart, and the answer names those the file changed.',
      'A file that does not load exits 6 (invalid_params) with its problems, and the floor keeps the recipes it had.'] }),
]
