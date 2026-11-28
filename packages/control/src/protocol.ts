// The control protocol (plan P2 §2.7): every method the floor's control socket answers, who may call it, and the shapes of
// the answers the CLI and the MCP bridge read. It holds no floor code (its one floor import is a type), so a client imports it
// without the floor.
import type { HeldLaunch } from '@factory-floor/floor/executor/port'

/** Who a connection is, as `hello` resolves it: the floor's person, a worker on a Ticket, or the brain. */
export type ControlRole = 'person' | 'worker' | 'brain'
export const CONTROL_ROLES: readonly ControlRole[] = ['person', 'worker', 'brain']

/**
 * The one role the worker-only socket (`<profile>.worker.sock`, R22) serves. Its worker methods are those whose roles name
 * it; every other method (`say`, `eval.decide`, `worker.send`, `up`, ...) is refused there, as is any `hello` that does
 * not prove a Ticket's worker with its launch token.
 */
export const WORKER_SOCKET_ROLE: ControlRole = 'worker'

/** One method of the table: the roles that may call it, and whether it answers with a stream of notifications. */
export interface MethodSpec {
  readonly roles: readonly ControlRole[]
  /** The method keeps sending notifications named after it until the connection ends. */
  readonly stream?: true
  readonly summary: string
}

const ALL = CONTROL_ROLES
const PERSON_BRAIN: readonly ControlRole[] = ['person', 'brain']

/** The built-in methods. Plugins add more with `ctx.control.register(method, handler, {roles})`. */
export const METHODS = {
  hello: { roles: ALL, summary: 'Say who this connection is: a terminal and its launch token, or nothing for the person.' },
  whoami: { roles: ALL, summary: 'What hello answered on this connection.' },
  status: { roles: ALL, summary: 'Pause state, health, counts, workers running and launches held, hc, the brain and the web port.' },
  estate: { roles: PERSON_BRAIN, summary: 'The work in process per recipe beside the open Intents no live Ticket works on; a read.' },
  pause: { roles: PERSON_BRAIN, summary: 'Pause processing: Sources still record Triggers; evaluation, launches and replies wait.' },
  resume: { roles: PERSON_BRAIN, summary: 'Resume processing.' },
  ps: { roles: PERSON_BRAIN, summary: 'The floor\'s workers: each binding joined with its hc terminal.' },
  say: { roles: PERSON_BRAIN, summary: 'Tell the floor something as its owner, or a Ticket with `to`.' },
  'eval.ls': { roles: PERSON_BRAIN, summary: 'The candidates waiting for a decision.' },
  'eval.read': { roles: PERSON_BRAIN, summary: 'One candidate, by its Eval id.' },
  'eval.decide': { roles: PERSON_BRAIN, summary: 'Decide a candidate: accept, ignore, unavailable or stop.' },
  'ticket.ls': { roles: PERSON_BRAIN, summary: 'Tickets, open ones only with `open`.' },
  'ticket.show': { roles: PERSON_BRAIN, summary: 'One Ticket with its hc binding and its events.' },
  'ticket.note': { roles: PERSON_BRAIN, summary: 'Give an open Ticket\'s worker a fact, as context.' },
  'ticket.retry': { roles: PERSON_BRAIN, summary: 'Retry a Ticket whose worker reported failed or blocked, under another recipe with `recipe`.' },
  'ticket.close': { roles: PERSON_BRAIN, summary: 'End a Ticket with a closure reason (and a target where the reason needs one).' },
  'ticket.handoff': { roles: PERSON_BRAIN, summary: 'End the current Assignment and run the Ticket under another recipe.' },
  'ticket.block': { roles: PERSON_BRAIN, summary: 'Mark a Ticket blocked on something, for a person; its worker is told.' },
  'ticket.resolve': { roles: PERSON_BRAIN, summary: 'Clear a Ticket\'s open question, with an answer its worker is told.' },
  report: { roles: ['worker'], summary: 'A worker reports on its own Ticket (the orchestrator_report tool).' },
  'workflow.start': { roles: PERSON_BRAIN, summary: 'Start a workflow run of a script.' },
  'workflow.status': { roles: PERSON_BRAIN, summary: 'One run\'s state, or the newest runs.' },
  'workflow.ls': { roles: PERSON_BRAIN, summary: 'The newest runs.' },
  'workflow.trace': { roles: PERSON_BRAIN, summary: 'One run\'s journal.' },
  'workflow.abort': { roles: PERSON_BRAIN, summary: 'End a run: its open node Tickets stop.' },
  view: { roles: PERSON_BRAIN, summary: 'A named view (needs-me, running, parked, held, recent) as columns and rows, with its SQL.' },
  'recipe.ls': { roles: PERSON_BRAIN, summary: 'The recipes workers run under.' },
  'recipe.show': { roles: PERSON_BRAIN, summary: 'One recipe.' },
  'recipe.check': { roles: PERSON_BRAIN, summary: 'Check each recipe against hc (its template) and the host (its directory).' },
  'recipe.reload': { roles: PERSON_BRAIN, summary: 'Read the recipes from floor.jsonc again.' },
  'worker.read': { roles: PERSON_BRAIN, summary: 'The screen of one of the floor\'s workers.' },
  'worker.send': { roles: PERSON_BRAIN, summary: 'A guarded send to one of the floor\'s workers: a blocked program refuses it.' },
  'worker.adopt': { roles: PERSON_BRAIN, summary: 'Bind an existing hc terminal as a standing worker.' },
  'worker.discover': { roles: PERSON_BRAIN, summary: 'hc terminals the floor has not bound.' },
  'worker.handover': { roles: PERSON_BRAIN, summary: 'Hand a standing worker over to a successor.' },
  up: { roles: ['person'], summary: 'Bring the standing workers up.' },
  down: { roles: ['person'], summary: 'Take the standing workers down.' },
  'tools.list': { roles: ['worker', 'brain'], summary: 'The MCP tools of the caller\'s role.' },
  'tools.call': { roles: ['worker', 'brain'], summary: 'Call one of the caller\'s MCP tools.' },
  'events.watch': { roles: PERSON_BRAIN, stream: true, summary: 'Stream event rows as `events.watch` notifications, from `since` (default: now); with `frames: \'relay\'`, the workers as relay frames instead: a snapshot, then an upsert or a remove per change.' },
} as const satisfies Record<string, MethodSpec>

export type BuiltinMethod = keyof typeof METHODS

// Shapes the clients read. Each is plain JSON.

/** `hello` and `whoami`. */
export interface HelloResult {
  role: ControlRole
  worker?: string
  ticket?: string
  assignment?: string
  recipe?: string
  floor: { id: string; version: string }
}

/** One launch waiting, as status prints it: the executor's own type, so the wire and the executor never disagree. */
export type { HeldLaunch }

export interface StatusResult {
  paused: boolean
  health: { name: string; state: string; detail: string; at?: string }[]
  counts: { open: number; running: number; evaluating: number; needsMe: number }
  /** The workers running, and the launches waiting with why; no number limits how many workers run. */
  workers: { running: number; held: HeldLaunch[] }
  hc: { connected: boolean; core: string | null; version: string | null; why: string | null }
  brain: { worker: string; address: string; status: string | null; live: boolean } | null
  web: { port: number | null }
}

export interface ViewAnswer { name: string; columns: string[]; rows: unknown[][]; sql: string; description: string }

/** One `events.watch` notification: an event row. */
export interface EventNotification { seq: number; at: string; type: string; ticket: string | null; thread: string | null; run: string | null; data: unknown }
