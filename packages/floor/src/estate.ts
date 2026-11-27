/**
 * The estate (Tom's R15, 25 Nov: "what compute is idle vs what intent is unaddressed"): the idle capacity of each recipe
 * beside the open Intents that no live Ticket works on. It is a read: nothing here writes the store, starts a worker or
 * touches the intent directory, whose files are opened read-only by `readIntents`.
 *
 * A recipe's idle capacity is what the CONWIP gate (`HcExecutor.admit`) would still let in for it now: the floor cap minus
 * all work in process, and the recipe's own cap (`maxWorkers`) minus its own, whichever is smaller. No cap on either axis
 * reads as `idle: null`, unbounded. An open Intent is a file in the intent directory (not `README.md`, not `resolved/`): it
 * stays open until its owner resolves it, so one whose Ticket completed is still listed, with that Ticket as `last`.
 */
import { liveTicket, threadKey, type DecisionKind, type Ticket } from '@factory-floor/core'
import type { Store } from '@factory-floor/store'
import { wipOn, type WipCount } from './conwip.ts'
import type { ExecutorPort } from './executor/port.ts'
import type { Machine, Recipe } from './machine.ts'
import type { Workers } from './runtime-types.ts'
import { intentDir, intentThread, intentTitle, readIntents, SOURCE as INTENT, type IntentFile } from './sources/intent.ts'
import type { SourceRegistry } from './sources/registry.ts'

export type { WipCount } from './conwip.ts'

/** One recipe in the estate: its cap, what runs under it now, and what the gate would still admit. */
export interface EstateRecipe {
  recipe: string
  harness: string
  /** The recipe's own cap (`maxWorkers`), or null when only the floor cap binds it. */
  cap: number | null
  /** Its work in process: running workers, launches under way and stops not yet recorded. */
  running: number
  /** How many more launches of it the gate would admit now; null when neither the floor nor the recipe has a cap. */
  idle: number | null
  /** Which cap sets `idle`: the recipe's when it is the tighter one (or a tie), else the floor's; null with no cap. */
  limit: 'recipe' | 'floor' | null
  use_when: string
}

/**
 * Where an open Intent stands on the floor, the first that holds:
 * - `unscoped`: this version of the file has no "Done means" section, so the intent Source does not offer it;
 * - `unread`: the floor has no Trigger of this version of the file (its Source is off, or has not polled it yet);
 * - `evaluating`: an Eval is open on its Thread, or Triggers wait for the next one;
 * - `ended`: its newest Ticket ended after the newest Decision, with that Ticket's outcome in `last`;
 * - `ignore`, `unavailable`, `stop`, `accept`, `reopen`: the kind of the newest Decision on its Thread;
 * - `taken`: read as a Trigger, with no Decision yet.
 */
export type EstateIntentState = 'unscoped' | 'unread' | 'evaluating' | 'ended' | 'taken' | DecisionKind

/** One open Intent with no live Ticket. */
export interface EstateIntent {
  slug: string
  /** The file's first heading, when it has one. */
  title?: string
  path: string
  /** The file's mtime. */
  modified: string
  /** The first 12 hex of the file's sha256, as in its Trigger id `intent:<agency>:<slug>@<version>`. */
  version: string
  thread: string
  state: EstateIntentState
  /** Why it is `unscoped`; absent in every other state. */
  unscoped?: string
  /** The newest Decision on its Thread. */
  decision?: { kind: DecisionKind; at: string }
  /** Its newest ended Ticket. */
  last?: { ticket: string; title: string; outcome: string; at: string }
}

export interface Estate {
  at: string
  /** While paused, idle capacity is not used: launches wait for `resume`. */
  paused: boolean
  /** The floor-wide cap and what is in process across every recipe; `max` is null when the executor reports no cap. */
  floor: { max: number | null; running: number; idle: number | null }
  recipes: EstateRecipe[]
  intents: {
    /**
     * `on`: the intent Source is installed and this is the directory of the first agency it reads; `off`: it is not installed,
     * or names no agency, and this is the master agency's directory, read for this view only.
     */
    source: 'on' | 'off'
    directory: string
    /** The agency whose Intent directory this is: its id. */
    agency: string
    /** Oldest file first. */
    open: EstateIntent[]
    /** Open Intents a live Ticket works on: counted, not listed. */
    worked: number
    /** Names in the directory that are not read as Intents (not a slug, a link, another user's file). */
    skipped: number
  }
}

/** What the estate reads: the recipes, CONWIP's numbers, the store and where the Intents are. */
export interface EstateInput {
  recipes: Readonly<Record<string, Pick<Recipe, 'harness' | 'maxWorkers' | 'use_when'>>>
  /** The floor cap (settings `executor.maxWorkers`), or null when the executor reports none. */
  max: number | null
  /** Work in process by recipe, as the gate counts it. */
  wip: readonly WipCount[]
  paused: boolean
  store: Pick<Store, 'threads' | 'tickets' | 'triggers' | 'decisions'>
  intents: { directory: string; agency: string; source: 'on' | 'off' }
  now?: () => Date
}

const lesser = (a: number | null, b: number | null): number | null => a === null ? b : b === null ? a : Math.min(a, b)

/** Each recipe's cap, work in process and idle capacity, by recipe name. */
export function estateRecipes(input: Pick<EstateInput, 'recipes' | 'max' | 'wip'>): { floor: Estate['floor']; recipes: EstateRecipe[] } {
  const running = input.wip.reduce((sum, entry) => sum + entry.count, 0)
  const floorIdle = input.max === null ? null : Math.max(0, input.max - running)
  const recipes = Object.entries(input.recipes).sort(([a], [b]) => a.localeCompare(b)).map(([name, recipe]): EstateRecipe => {
    const own = wipOn(input.wip, 'recipe', name)
    const cap = recipe.maxWorkers ?? null
    const recipeIdle = cap === null ? null : Math.max(0, cap - own)
    const idle = lesser(recipeIdle, floorIdle)
    const limit = idle === null ? null : recipeIdle !== null && recipeIdle === idle ? 'recipe' as const : 'floor' as const
    return { recipe: name, harness: recipe.harness, cap, running: own, idle, limit, use_when: recipe.use_when }
  })
  return { floor: { max: input.max, running, idle: floorIdle }, recipes }
}

/** Where one Intent file stands, or undefined when a live Ticket works on it. */
function standing(file: IntentFile, store: EstateInput['store'], open: readonly Ticket[]): EstateIntent | undefined {
  const thread = threadKey(intentThread(file.agency, file.slug))
  const record = store.threads.get(thread)
  const ofIntent = (ticket: Ticket) => record?.subscriptions.includes(ticket.id) || ticket.origin.triggerIds.some(id => id.startsWith(`${thread}@`))
  if (open.some(ticket => liveTicket(ticket) && ofIntent(ticket))) return undefined
  const version = file.sha256.slice(0, 12)
  const newest = store.decisions.byThread(thread).at(-1)
  const ended = (record?.subscriptions ?? []).flatMap(id => {
    const ticket = store.tickets.get(id)
    return ticket?.ended ? [{ ticket: ticket.id, title: ticket.title, outcome: ticket.ended.outcome, at: ticket.ended.at }] : []
  }).sort((a, b) => a.at.localeCompare(b.at)).at(-1)
  const state: EstateIntentState = !store.triggers.get(`${thread}@${version}`) ? file.unscoped ? 'unscoped' : 'unread'
    : record?.evaluating || record?.pending.length ? 'evaluating'
      : ended && (!newest || ended.at >= newest.at) ? 'ended'
        : newest ? newest.kind : 'taken'
  const title = intentTitle(file.text)
  return { slug: file.slug, ...title ? { title } : {}, path: file.path, modified: file.modified, version, thread, state,
    ...state === 'unscoped' ? { unscoped: file.unscoped } : {}, ...newest ? { decision: { kind: newest.kind, at: newest.at } } : {}, ...ended ? { last: ended } : {} }
}

/** The estate now: reads the intent directory once, read-only, and the store; writes nothing. */
export async function estate(input: EstateInput): Promise<Estate> {
  const { floor, recipes } = estateRecipes(input)
  const round = await readIntents(input.intents.directory, input.intents.agency)
  const open = input.store.tickets.open()
  const rows = round.files.map(file => standing(file, input.store, open))
  const listed = rows.filter((row): row is EstateIntent => row !== undefined)
    .sort((a, b) => a.modified.localeCompare(b.modified) || a.slug.localeCompare(b.slug))
  return {
    at: (input.now?.() ?? new Date()).toISOString(), paused: input.paused, floor, recipes,
    intents: { ...input.intents, open: listed, worked: rows.length - listed.length, skipped: round.skipped.length },
  }
}

/**
 * What the estate reads of a running floor: the `orchestrator` service (`FloorRuntime`) or the control socket's view of it.
 * The control method `estate` (`agency status --estate`) and the brain's `orchestrator_estate` both read it through
 * `floorEstate`, so the two answer the same data.
 */
export interface EstateFloor {
  readonly machine: Machine
  readonly store: EstateInput['store']
  readonly sources: Pick<SourceRegistry, 'kind'>
  readonly executor: Pick<ExecutorPort, 'conwip'>
  readonly workers: Pick<Workers, 'list'>
  paused(): boolean
}

/**
 * Where the Intents are: the directory of the first agency the installed intent Source reads, else the master agency's
 * `~/.agency/intent`, read for this view only while the Source is off or names no agency.
 */
export function estateIntents(floor: Pick<EstateFloor, 'machine' | 'sources'>): EstateInput['intents'] {
  const facts = floor.sources.kind(INTENT)?.facts?.(floor.machine)
  return typeof facts?.directory === 'string' && facts.directory
    ? { directory: facts.directory, agency: String(facts.agency), source: 'on' } : { directory: intentDir({ agencyRoot: '' }), agency: 'master', source: 'off' }
}

/** Work in process by recipe: the gate's own count when the executor reports it, else the floor's running workers. */
function wipOf(floor: Pick<EstateFloor, 'workers'>, reported: WipCount[] | undefined): WipCount[] {
  if (reported) return reported
  const counts = new Map<string, number>()
  for (const view of floor.workers.list()) {
    if (view.role === 'worker' && view.ticket && view.state !== 'ended') counts.set(view.recipe, (counts.get(view.recipe) ?? 0) + 1)
  }
  return [...counts].map(([recipe, count]) => ({ recipe, count }))
}

/** The estate of a running floor now; a read, as `estate` is. */
export async function floorEstate(floor: EstateFloor): Promise<Estate> {
  const conwip = floor.executor.conwip?.()
  return estate({ recipes: floor.machine.recipes, max: conwip?.max ?? null, wip: wipOf(floor, conwip?.wip), paused: floor.paused(),
    store: floor.store, intents: estateIntents(floor) })
}
