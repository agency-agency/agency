// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), tests/fixtures/workflow.ts
// Changed: any Source, not the workflow one; no seeded settings; the brain is the test; the in-process Runtime fixture (`host.ts`) contributes only `restart`; the composition's run-node and owner admission (F10).
/**
 * The floor's domain on a real Store and Engine in a directory that outlives one host, so a test can stop a host and start
 * another on the same Store as a restart does. The brain is the test, which decides each candidate; the Executor is a
 * stand-in that launches Assignments oldest first on a number of slots, and that the test ends by reporting. The Policy and
 * the Assessor are wrapped as the composition wraps them: the owner's own Sources are explicit (`withOwner`), and the nodes of
 * a running workflow run are admitted by the `node-admit` effect (`withRunNodes`, `RunNodeAssessor`), never by the test.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vi } from 'vitest'
import { Engine, type Assignment, type Candidate, type DomainEvent, type ReceiveResult, type Ticket, type Trigger, type WorkerReport } from '@factory-floor/core'
import { Effects, HealthBoard, Store } from '@factory-floor/store'
import { effectsInbox } from '../src/app/brain-inbox.ts'
import { sourceContextOf, type SourceContextDeps } from '../src/app/source-context.ts'
import { Commands } from '../src/infra/commands.ts'
import type { Machine } from '../src/machine.ts'
import { SettingsSchema, settingsPolicy } from '../src/policy.ts'
import { withOwner } from '../src/sources/direct.ts'
import { SourceRegistry } from '../src/sources/registry.ts'
import { isNodeTrigger, RunNodeAssessor, storedRuns, withRunNodes } from '../src/sources/workflow-admission.ts'

/** The Source the fixture's Triggers come from; no kind is registered for it, so it listens to every scope. */
export const SOURCE = 'test'
/** A sender a test may list in `policy.sources.test.allowed`. */
export const ALICE = { id: 'alice', name: 'Alice' }

export const newDirectory = (): string => mkdtempSync(join(tmpdir(), 'floor-'))

/** The machine settings of a test floor in `stateDir`: one `stand-in` recipe and no environment. */
export function testMachine(stateDir: string, overrides: Partial<Machine> = {}): Machine {
  return {
    stateDir, lockWaitMs: 0, promptMaxChars: 200_000, admissionContextMaxPages: 3, admissionContextTimeoutMs: 1000,
    owner: { id: 'test-owner' },
    recipes: { 'stand-in': { harness: 'stand-in', env: {}, passEnv: [], reportsStatus: true, use_when: 'tests', caveat: '' } },
    defaultRecipe: 'stand-in', cwd: stateDir, env: {}, passEnv: [],
    ...overrides,
  }
}

/** A person's message on the test Source, on a Thread of its own; `overrides` replace any field. */
export function message(id: string, text: string, overrides: Partial<Trigger> = {}): Trigger {
  return { id: `${SOURCE}:${id}`, source: SOURCE, threads: [{ source: SOURCE, id: `thread-${id}` }], actor: { source: SOURCE, id: ALICE.id },
    human: true, addressed: 'mention', at: new Date().toISOString(), text, meta: {}, ...overrides }
}

/**
 * One process's worth of the floor on the Store in `directory`, with `slots` workers. The Store keeps the settings it
 * holds, which a new one has none of: `settings` are saved over them when given, so a test states every setting it needs.
 */
export function floorHost(directory: string, options: { slots?: number; settings?: unknown; now?: () => string; ready?: Promise<void> } = {}) {
  const store = new Store(join(directory, 'floor.sqlite')).useSettings(SettingsSchema)
  if (options.settings !== undefined) store.saveSettings(options.settings)
  const board = new HealthBoard()
  const effects = new Effects(store, board)
  const brain = effectsInbox(effects)
  const sources = new SourceRegistry(() => store.settings(), board)
  const candidates: Candidate[] = []
  const launches: string[] = [], pending: { ticket: string; assignment: string }[] = [], running = new Set<string>()
  type Call = (ticket: Ticket, assignment: Assignment) => void
  const executor = { start: vi.fn<Call>((ticket, assignment) => { pending.push({ ticket: ticket.id, assignment: assignment.id }) }),
    deliver: vi.fn<Call>(), stop: vi.fn<(ticket: Ticket, assignment: Assignment, reason: string) => void>() }
  const machine = testMachine(directory)
  const runs = storedRuns(store)
  const assessor = new RunNodeAssessor({ request: candidate => { candidates.push(candidate) } }, effects, () => engine, runs)
  // A Source hears that a Ticket ended once the transaction that ended it commits, as the composition tells it.
  const emit = (event: DomainEvent) => {
    if (event.type !== 'ticket.ended') return
    const { ticketId } = event.data
    store.afterCommit(() => { const ticket = store.tickets.get(ticketId); if (ticket) sources.ticketEnded(ticket) })
  }
  const engine: Engine = new Engine({ repo: store, scope: sources, emit, assessor, executor,
    policy: () => withRunNodes(withOwner(settingsPolicy(store.settings(), sources), machine.owner, sources), runs, assessor),
    outbox: { send: () => {}, status: () => undefined, withdraw: () => {} }, ...options.now && { now: options.now } })
  effects.start()
  // The assessment of an Eval an earlier host started reaches this brain again, as the durable assessment effect does; a node's
  // admission is a durable effect of its own, which the Store kept.
  for (const thread of store.threads.active()) {
    const candidate = thread.evaluating && engine.candidate(thread.evaluating.primary ?? thread.evaluating.triggerIds[0]!)
    if (candidate && !candidate.triggers.every(isNodeTrigger)) candidates.push(candidate)
  }
  // Assignments an earlier host started still hold their slots; the stand-in has no terminal to lose.
  for (const ticket of store.tickets.open()) if (ticket.assignments.some(item => item.startedAt && !item.endedAt)) running.add(ticket.id)
  const slots = options.slots ?? 16
  /** Launches what waits, oldest first, while a slot is free. */
  const launch = () => {
    while (running.size < slots && pending.length) {
      const next = pending.shift()!
      running.add(next.ticket); launches.push(next.ticket)
      engine.assignmentStarted(next.ticket, next.assignment)
    }
  }
  const receive = vi.fn<(trigger: Trigger) => ReceiveResult>(trigger => { const result = engine.receive(trigger); engine.evaluateDue(); return result })
  const lifetime = new AbortController()
  const deps: SourceContextDeps = { store, engine, outbox: { send: () => {} }, commands: new Commands({}, lifetime.signal), sources, machine,
    ready: options.ready ?? Promise.resolve(), receive }
  const context = (kind: { kind: string; health: readonly string[] }) => sourceContextOf(deps, kind)

  /** The candidates whose Eval waits for a decision, oldest first. */
  const offered = () => candidates.filter(candidate => store.threads.get(candidate.thread.key)?.evaluating?.id === candidate.evalId)
  const offer = (trigger: string) => {
    const candidate = offered().find(item => item.triggers.some(entry => entry.id === trigger))
    if (!candidate) throw new Error(`No candidate for ${trigger}`)
    return candidate
  }
  /** Accepts the candidate of `trigger`, as the brain would, and launches what a slot allows. */
  function accept(trigger: string, outcome: { title?: string; rules?: string[]; name?: string } = {}): Ticket {
    const candidate = offer(trigger)
    const decision = engine.decide(candidate.triggers[0]!.id, { kind: 'accept', title: outcome.title ?? `Work ${trigger}`, scope: `Work ${trigger}`,
      reason: 'test accept', rules: outcome.rules ?? [], name: outcome.name ?? 'work' })
    launch()
    return store.tickets.get(decision.ticketId!)!
  }
  /** Ignores the candidate of `trigger` with `reason`. */
  function ignore(trigger: string, reason = 'test ignore'): void {
    engine.decide(offer(trigger).triggers[0]!.id, { kind: 'ignore', reason })
  }
  /** Ends the running Assignment of `ticketId` with a report, freeing its slot unless the report keeps it working. */
  function report(ticketId: string, summary: string, state: WorkerReport['state'] = 'ready', extra: Partial<WorkerReport> = {}): Ticket {
    const ticket = engine.report(ticketId, { state, summary, ...extra })
    if (state !== 'progress') { running.delete(ticketId); launch() }
    return ticket
  }
  /** Stops this host as a killed process would leave the Store: the effects drain and the Store closes. */
  async function stop() {
    lifetime.abort(); await effects.drain(); store.close()
  }
  return { store, engine, sources, board, effects, brain, executor, receive, candidates, offered, accept, ignore, report, launch, launches,
    running: () => [...running], stop, context, machine, directory }
}
export type FloorHost = ReturnType<typeof floorHost>

/** A floor host that can restart: `restart` stops it and starts a second host on the same Store; `remove` stops and deletes it. */
export function restartableHost(options: Parameters<typeof floorHost>[1] = {}) {
  const directory = newDirectory()
  let host = floorHost(directory, options)
  return {
    get host() { return host },
    async restart(next: Omit<Parameters<typeof floorHost>[1], 'settings'> = {}) { await host.stop(); host = floorHost(directory, { ...options, ...next, settings: undefined }) },
    async remove() { await host.stop(); rmSync(directory, { recursive: true, force: true }) },
  }
}
