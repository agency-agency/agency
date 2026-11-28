/**
 * The estate (Tom's R15, 25 Nov: "what compute is idle vs what intent is unaddressed"): what runs under each recipe
 * beside the open Intents that no live Ticket works on. It is a read: nothing here writes the store, starts a worker or
 * touches the intent directory, whose files are opened read-only by `readIntents`. No number limits how many workers
 * run, so a recipe has no idle capacity to report, only its work in process. An open Intent is a file in the intent
 * directory of any of the agencies the intent Source reads (not `README.md`, not `resolved/`): it stays open until its owner resolves it, so one whose Ticket completed is
 * still listed, with that Ticket as `last`.
 */
import { MASTER } from '@agency/agencies'
import { liveTicket, threadKey, type DecisionKind, type Ticket } from '@factory-floor/core'
import type { Store } from '@factory-floor/store'
import type { ExecutorPort, WipCount } from './executor/port.ts'
import type { Machine, Recipe } from './machine.ts'
import type { Workers } from './runtime-types.ts'
import { intentDir, intentThread, intentTitle, readIntents, SOURCE as INTENT, type IntentAgency, type IntentFile } from './sources/intent.ts'
import type { SourceRegistry } from './sources/registry.ts'

/** One recipe in the estate: what runs under it now. */
export interface EstateRecipe {
  recipe: string
  harness: string
  /** Its work in process: running workers, launches under way and stops not yet recorded. */
  running: number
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
  /** The agency whose Intent directory holds the file: its id. */
  agency: string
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

/** One agency the estate read. */
export interface EstateAgency { agency: string; directory: string; worked: number; skipped: number; error?: string }

export interface Estate {
  at: string
  /** While paused, launches wait for `resume`. */
  paused: boolean
  /** What is in process across every recipe. */
  floor: { running: number }
  recipes: EstateRecipe[]
  intents: {
    /**
     * `on`: the intent Source is installed and `agencies` are the ones it reads (every agency the core finds, or those its row
     * narrows to); `off`: it is not installed, and `agencies` is the master agency's, read for this view only.
     */
    source: 'on' | 'off'
    /** Each agency read, with its Intent directory, what a live Ticket works on there and what is skipped; `error` when its directory could not be read. */
    agencies: EstateAgency[]
    /** Every agency's open Intents together, oldest file first. */
    open: EstateIntent[]
    /** Open Intents a live Ticket works on, in every agency: counted, not listed. */
    worked: number
    /** Names in the directories that are not read as Intents (not a slug, a link, another user's file). */
    skipped: number
  }
}

/** What the estate reads: the recipes, the work in process, the store and where the Intents are. */
export interface EstateInput {
  recipes: Readonly<Record<string, Pick<Recipe, 'harness' | 'use_when'>>>
  /** Work in process by recipe, as the executor counts it. */
  wip: readonly WipCount[]
  paused: boolean
  store: Pick<Store, 'threads' | 'tickets' | 'triggers' | 'decisions'>
  intents: { source: 'on' | 'off'; agencies: readonly IntentAgency[] }
  now?: () => Date
}

/** Each recipe's work in process, by recipe name. */
export function estateRecipes(input: Pick<EstateInput, 'recipes' | 'wip'>): { floor: Estate['floor']; recipes: EstateRecipe[] } {
  const running = input.wip.reduce((sum, entry) => sum + entry.count, 0)
  const recipes = Object.entries(input.recipes).sort(([a], [b]) => a.localeCompare(b)).map(([name, recipe]): EstateRecipe => ({
    recipe: name, harness: recipe.harness, running: input.wip.filter(entry => entry.recipe === name).reduce((sum, entry) => sum + entry.count, 0),
    use_when: recipe.use_when }))
  return { floor: { running }, recipes }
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
  return { agency: file.agency, slug: file.slug, ...title ? { title } : {}, path: file.path, modified: file.modified, version, thread, state,
    ...state === 'unscoped' ? { unscoped: file.unscoped } : {}, ...newest ? { decision: { kind: newest.kind, at: newest.at } } : {}, ...ended ? { last: ended } : {} }
}

/** The estate now: reads the intent directory of each agency once, read-only, and the store; writes nothing. */
export async function estate(input: EstateInput): Promise<Estate> {
  const { floor, recipes } = estateRecipes(input)
  const open = input.store.tickets.open()
  const listed: EstateIntent[] = []
  const agencies: EstateAgency[] = []
  for (const { agency, agencyRoot, dir } of input.intents.agencies) {
    // One agency's directory that cannot be read does not hide the others.
    let round: Awaited<ReturnType<typeof readIntents>>
    try { round = await readIntents(dir, agency, agencyRoot) } catch (error) {
      agencies.push({ agency, directory: dir, worked: 0, skipped: 0, error: String(error) })
      continue
    }
    const rows = round.files.map(file => standing(file, input.store, open))
    listed.push(...rows.filter((row): row is EstateIntent => row !== undefined))
    agencies.push({ agency, directory: dir, worked: rows.length - rows.filter(row => row !== undefined).length, skipped: round.skipped.length })
  }
  listed.sort((a, b) => a.modified.localeCompare(b.modified) || a.agency.localeCompare(b.agency) || a.slug.localeCompare(b.slug))
  return {
    at: (input.now?.() ?? new Date()).toISOString(), paused: input.paused, floor, recipes,
    intents: { source: input.intents.source, agencies, open: listed, worked: agencies.reduce((sum, item) => sum + item.worked, 0),
      skipped: agencies.reduce((sum, item) => sum + item.skipped, 0) },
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
  readonly executor: Pick<ExecutorPort, 'workers'>
  readonly workers: Pick<Workers, 'list'>
  paused(): boolean
}

/**
 * Where the Intents are: the agencies the installed intent Source reads, else the master agency's `~/.agency/intent`, read for
 * this view only while the Source is off.
 */
export async function estateIntents(floor: Pick<EstateFloor, 'sources'>): Promise<EstateInput['intents']> {
  const kind = floor.sources.kind(INTENT)
  return kind?.agencies ? { source: 'on', agencies: await kind.agencies() }
    : { source: 'off', agencies: [{ agency: MASTER, agencyRoot: '', dir: intentDir({ agencyRoot: '' }) }] }
}

/** Work in process by recipe: the executor's own count when it reports it, else the floor's running workers. */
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
  const reported = floor.executor.workers?.()
  return estate({ recipes: floor.machine.recipes, wip: wipOf(floor, reported?.wip), paused: floor.paused(),
    store: floor.store, intents: await estateIntents(floor) })
}
