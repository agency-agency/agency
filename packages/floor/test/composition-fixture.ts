/**
 * The composition over a temp Store, for the composition specs: the real `FloorComposition` with a stand-in executor that
 * launches each Assignment from the durable `launch` effect on a number of slots (as the hc executor will), a clock the
 * test moves, and a restart that opens a second Store on the same file.
 */
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { latestAssignment, type Trigger } from '@factory-floor/core'
import { Later, Store } from '@factory-floor/store'
import { FloorComposition, type ExecutorFactory, type ExecutorHost, type FloorOptions } from '../src/app/composition.ts'
import { ticketExecution } from '../src/executor/brief.ts'
import { SettingsSchema } from '../src/policy.ts'
import { newDirectory, testMachine } from './fixture.ts'

/** The owner the test machine names; the `direct` Source's Triggers come from it. */
export const OWNER = 'test-owner'
/** Settings in which the owner may ask the floor on the `direct` Source, in observe mode (the default). */
export const DIRECT_SETTINGS = { policy: { sources: { direct: { allowed: [{ id: OWNER, name: 'Owner' }] } } } }

/** A person's request as the `direct` Source (`agency say`) makes it: addressed, from the owner, on a Thread of its own. */
export function said(id: string, text: string, at = new Date().toISOString()): Trigger {
  return { id: `direct:${id}`, source: 'direct', threads: [{ source: 'direct', id: `say-${id}` }], actor: { source: 'direct', id: OWNER },
    human: true, addressed: 'direct', at, text, meta: {} }
}

/** A clock the test moves; the Engine reads it. */
export function testClock(start = Date.parse('2026-11-26T01:00:00.000Z')) {
  let at = start
  return { now: () => new Date(at).toISOString(), advance(ms: number) { at += ms }, get ms() { return at } }
}

/** The stand-in executor: `launch` effects start Assignments while a slot is free; the test ends them by reporting. */
export function standInExecutor(slots = 4) {
  const running = new Set<string>()
  const launched: string[] = [], stopped: string[] = []
  let host: ExecutorHost | undefined
  const factory: ExecutorFactory = given => {
    host = given
    return {
      takesInput: true,
      prepare: (ticket, outcome) => ({ ...ticket, execution: ticketExecution(ticket, outcome, given.settings(), given.machine.stateDir) }),
      start: (ticket, assignment) => { given.effects.enqueue('launch', assignment.id, { ticketId: ticket.id, assignmentId: assignment.id }) },
      deliver: () => {},
      stop: ticket => { running.delete(ticket.id); stopped.push(ticket.id) },
      install: () => {
        given.effects.handle('launch', async ({ ticketId, assignmentId }) => {
          const assignment = given.store.tickets.get(ticketId)?.assignments.find(item => item.id === assignmentId)
          if (assignment?.state !== 'pending') return
          if (running.size >= slots) throw new Later('No worker slot is free')
          running.add(ticketId); launched.push(ticketId)
          given.engine.assignmentStarted(ticketId, assignmentId)
        }, { limit: () => given.paused() ? 0 : slots, retry: [50, 50] })
      },
      resume: () => {
        let adopted = 0
        for (const ticket of given.store.tickets.open()) {
          if (latestAssignment(ticket)?.state === 'running') { running.add(ticket.id); adopted++ }
        }
        given.boot.note({ adopted })
      },
      shutdown: async () => {},
      dispose: () => {},
      activeCount: () => running.size,
    }
  }
  return { factory, launched, stopped, running: () => [...running], get host() { return host! },
    /** Frees the slot of `ticketId`, as its worker's terminal ending does. */
    free(ticketId: string) { running.delete(ticketId) } }
}

/** A composition on a fresh Store in a temp directory; `restart` stops it and builds another on the same database. */
export async function testFloor(options: { settings?: unknown; slots?: number; clock?: ReturnType<typeof testClock>;
  extra?: Partial<Omit<FloorOptions, 'store' | 'machine' | 'executor'>> } = {}) {
  const directory = newDirectory()
  const lines: string[] = []
  const log = { info: (format: string, ...args: unknown[]) => { lines.push(format === '%s' ? String(args[0]) : `${format} ${args.join(' ')}`) },
    warn: () => {}, error: () => {} }
  const open = (settings?: unknown) => {
    const store = new Store(join(directory, 'orchestrator.sqlite')).useSettings(SettingsSchema)
    if (settings !== undefined) store.saveSettings(settings)
    const executor = standInExecutor(options.slots)
    const floor = new FloorComposition({ store, machine: testMachine(directory), executor: executor.factory, log, passMs: 3_600_000,
      // The specs of this fixture are of the person's and the brain's queue; rule admission has its own (`rule-admission.spec.ts`).
      admission: 'queue', ...options.clock ? { now: options.clock.now } : {}, ...options.extra })
    return { store, executor, floor }
  }
  let current = open(options.settings)
  await current.floor.ready
  return {
    get floor() { return current.floor }, get store() { return current.store }, get executor() { return current.executor }, lines, directory,
    /** Stops this floor as a process exit would, then starts a second one on the same database. */
    async restart() { await current.floor.stop(); current.store.close(); current = open(); await current.floor.ready },
    async remove() { await current.floor.stop(); current.store.close(); rmSync(directory, { recursive: true, force: true }) },
  }
}
