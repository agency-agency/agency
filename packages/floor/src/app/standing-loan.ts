/**
 * Standing workers that take Tickets: a worker a person brought up once (`agency up`, or `agency adopt`), by name, that the
 * floor hands a Ticket's Assignment to instead of launching a fresh terminal. An entry opts in with `takesTickets` in
 * `floor.jsonc`; without it a standing worker stays a helper that no Assignment is given. It takes only a Ticket that would
 * run in its own directory: a program started elsewhere cannot work in the Ticket's, so such a Ticket gets its own terminal.
 *
 * A loan changes three things on the standing terminal:
 * - its labels: the Assignment's labels are put on (as a launched worker's terminal carries them), so every check the
 *   executor makes of a worker's terminal (ownership, delivery, watch) holds for it as for a launched one;
 * - its launch token: the token file the program was started with (`AGENCY_FLOOR_TOKEN_FILE`) is issued afresh and its hash
 *   goes on the Assignment's binding, so the program's next `hello` is the Assignment's worker, and nothing else;
 * - its brief: the Ticket's brief is typed into the terminal with a guarded send, as a person would type it.
 * Giving it back puts the standing worker's own labels back, removes the rest, and issues its own token again. A worker at
 * rest when its Ticket ends is given back; one still at work on it then is stopped, as any worker is (`HcExecutor.stopWorker`).
 *
 * Which Assignment a standing terminal carries is read from hc and the store, never from memory: a floor that died with a
 * loan open finds the Assignment's labels on the terminal at its next start and keeps it, gives it back or stops it
 * (`executor/recovery.ts`).
 */
import { join, resolve } from 'node:path'
import { issueToken, revokeToken } from '@agency/rpc'
import { floorLabels, LABEL, type HcPort, type HcTerminal } from '@factory-floor/hc'
import { KV, type HcBinding, type Store, type WorkerBinding } from '@factory-floor/store'
import type { Machine, StandingWorker } from '../machine.ts'
import { standingId, stillBound } from './standing.ts'

const TOKEN_DIR = 'tokens'
/** The prefix of every label the floor sets: giving a terminal back removes each one that is not the standing worker's own. */
const FLOOR_PREFIX = 'floor.'

export interface LoanHost {
  readonly store: Pick<Store, 'get' | 'set' | 'keys'>
  readonly machine: Pick<Machine, 'stateDir' | 'standing'>
  readonly masterId: string
  readonly hc: Pick<HcPort, 'get' | 'label'>
}

/** A standing worker that can take an Assignment now. */
export interface FreeWorker { entry: StandingWorker; binding: WorkerBinding; terminal: HcTerminal }

/** Whether `entry` is one a Ticket may be handed to. */
export const takesTickets = (entry: StandingWorker): boolean => entry.takesTickets === true

/**
 * Whether the program in `terminal` is at work: in a turn, or held by a dialog. Such a worker takes no brief, and when the
 * Ticket it works ends it is stopped, never given back, so the Ticket's turn does not run on after its end.
 */
export function atWork(terminal: Pick<HcTerminal, 'status'>): boolean {
  const word = terminal.status?.state
  return word === 'working' || word === 'blocked'
}

/** The standing worker whose terminal is `address` on `core`: the lender of a terminal that carries an Assignment's labels. */
export function lenderOf(store: Pick<Store, 'get' | 'keys'>, address: string, core: string): WorkerBinding | undefined {
  for (const key of store.keys(KV.workers.binding)) {
    const binding = store.get(key)
    if (binding && binding.address === address && binding.core === core) return binding
  }
  return undefined
}

/** The standing worker's terminal as its binding names it, when it is still that program: same core, our labels, same pid. */
async function bound(host: LoanHost, entry: StandingWorker, core: string): Promise<FreeWorker | undefined> {
  const binding = host.store.get(KV.workers.binding(entry.name))
  const terminal = binding && binding.core === core ? await host.hc.get(binding.address) : undefined
  return binding && terminal && stillBound(binding, terminal, core, host.masterId) ? { entry, binding, terminal } : undefined
}

/** The directory a standing worker's program runs in, as its binding recorded it at launch or adoption. */
const directoryOf = (found: FreeWorker): string | undefined => found.binding.cwd ?? found.terminal.cwd

/**
 * The first standing worker, by `floor.jsonc` order, that takes Tickets under `recipe`, runs in `directory` (the one the
 * Ticket's worker would start in), is bound to a live terminal of this floor on `core`, carries no Assignment and is not at
 * work. `taken` is the caller's own set of the standing workers an Assignment is being given to now: a worker is added to it
 * before this awaits hc, so two launches never choose the same worker. The worker returned stays in `taken` until the caller
 * removes it.
 */
export async function freeStandingWorker(host: LoanHost, recipe: string, directory: string, core: string, taken: Set<string>): Promise<FreeWorker | undefined> {
  for (const entry of host.machine.standing ?? []) {
    if (!takesTickets(entry) || entry.recipe !== recipe || taken.has(entry.name)) continue
    taken.add(entry.name)
    const found = await bound(host, entry, core).catch((error: unknown) => { taken.delete(entry.name); throw error })
    const here = found && directoryOf(found)
    if (found && here !== undefined && resolve(here) === resolve(directory) && !found.terminal.labels[LABEL.assignment] && !atWork(found.terminal)
      && !holds(host.store, found.binding)) return found
    taken.delete(entry.name)
  }
  return undefined
}

/** Whether an Assignment's binding that has not ended holds the standing worker's terminal. */
function holds(store: Pick<Store, 'get' | 'keys'>, standing: WorkerBinding): boolean {
  return store.keys(KV.hc.binding).some(key => {
    const held = store.get(key)
    return held !== undefined && held.state !== 'ended' && held.core === standing.core && held.address === standing.address
  })
}

/** A fresh token for the standing worker, in the file its program was started with: the one before it stops working. */
export async function reissueToken(stateDir: string, worker: string): Promise<{ file: string; sha256: string }> {
  const dir = join(stateDir, TOKEN_DIR)
  await revokeToken(dir, standingId(worker))
  const token = await issueToken(dir, standingId(worker))
  return { file: token.file, sha256: token.sha256 }
}

/**
 * Gives a standing terminal back: the standing worker's own labels are put back and every other floor label (the
 * Assignment's, and any a Trigger asked for) is removed, and its own token is issued again so the Assignment's token no
 * longer opens anything. Safe to run twice. A terminal that is gone is not an error: only its token is issued again.
 */
export async function giveBack(host: LoanHost, standing: WorkerBinding): Promise<void> {
  const terminal = await host.hc.get(standing.address)
  if (terminal?.state === 'live') {
    const own = floorLabels({ masterId: host.masterId, worker: standing.worker, role: standing.role, recipe: standing.recipe })
    const lent = Object.keys(terminal.labels).filter(label => label.startsWith(FLOOR_PREFIX) && !Object.hasOwn(own, label))
    await host.hc.label(standing.address, { ...Object.fromEntries(lent.map(label => [label, ''])), ...own })
  }
  const token = await reissueToken(host.machine.stateDir, standing.worker)
  const latest = host.store.get(KV.workers.binding(standing.worker)) ?? standing
  host.store.set(KV.workers.binding(standing.worker), { ...latest, tokenSha256: token.sha256 })
}

/** Whether `binding`, an Assignment's, is a loan of the standing worker's terminal rather than a terminal of its own. */
export const lentBinding = (binding: Pick<HcBinding, 'name' | 'address' | 'core'>, standing: WorkerBinding | undefined): boolean =>
  standing !== undefined && binding.name === standing.worker && binding.address === standing.address && binding.core === standing.core
