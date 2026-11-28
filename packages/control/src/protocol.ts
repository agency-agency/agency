// The control protocol (plan P2 §2.7): every method the floor's control socket answers, who may call it, and the shapes of
// the answers the CLI and the MCP bridge read. It holds no floor code (its one floor import is a type), so a client imports it
// without the floor.
import type { HeldLaunch } from '@factory-floor/floor/executor/port'

/** Who a connection is, as `hello` resolves it: the floor's person, or a worker on a Ticket. */
export type ControlRole = 'person' | 'worker'
export const CONTROL_ROLES: readonly ControlRole[] = ['person', 'worker']

/**
 * The one role the worker-only socket (`<profile>.worker.sock`, R22) serves. Its worker methods are those whose roles name
 * it; every other method (`say`, `ticket.close`, `worker.send`, `up`, ...) is refused there, as is any `hello` that does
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
const PERSON: readonly ControlRole[] = ['person']

/** The built-in methods. Plugins add more with `ctx.control.register(method, handler, {roles})`. */
export const METHODS = {
  hello: { roles: ALL, summary: 'Say who this connection is: a terminal and its launch token, or nothing for the person.' },
  whoami: { roles: ALL, summary: 'What hello answered on this connection.' },
  status: { roles: ALL, summary: 'Pause state, health, the Sources, counts, workers running and launches held with why, hc, what needs a person and the web port.' },
  estate: { roles: PERSON, summary: 'The work in process per recipe beside the open Intents no live Ticket works on; a read.' },
  pause: { roles: PERSON, summary: 'Pause processing: Sources still record Triggers; evaluation, launches and replies wait.' },
  resume: { roles: PERSON, summary: 'Resume processing.' },
  ps: { roles: PERSON, summary: 'The floor\'s workers: each binding joined with its hc terminal.' },
  say: { roles: PERSON, summary: 'Tell the floor something as its owner, or a Ticket with `to`.' },
  'ticket.ls': { roles: PERSON, summary: 'Tickets, open ones only with `open`.' },
  'ticket.show': { roles: PERSON, summary: 'One Ticket with its hc binding and its events.' },
  'ticket.note': { roles: PERSON, summary: 'Give an open Ticket\'s worker a fact, as context.' },
  'ticket.retry': { roles: PERSON, summary: 'Retry a Ticket whose worker reported failed or blocked, under another recipe with `recipe`.' },
  'ticket.close': { roles: PERSON, summary: 'End a Ticket with a closure reason (and a target where the reason needs one).' },
  'ticket.handoff': { roles: PERSON, summary: 'End the current Assignment and run the Ticket under another recipe.' },
  'ticket.block': { roles: PERSON, summary: 'Mark a Ticket blocked on something, for a person; its worker is told.' },
  'ticket.resolve': { roles: PERSON, summary: 'Clear a Ticket\'s open question, with an answer its worker is told.' },
  'inbox.leave': { roles: PERSON, summary: 'Leave a message in an open Ticket\'s inbox: its running worker is typed one doorbell line and reads the message through its tool.' },
  'inbox.ls': { roles: PERSON, summary: 'The messages left for one Ticket\'s worker, or for every open Ticket, each with where it stands: queued, rung, read, delivered or superseded.' },
  'inbox.read': { roles: ['worker'], summary: 'A worker reads the messages left for it (the orchestrator_inbox_read tool).' },
  'inbox.ack': { roles: ['worker'], summary: 'A worker acknowledges the messages it read (the orchestrator_inbox_ack tool).' },
  report: { roles: ['worker'], summary: 'A worker reports on its own Ticket (the orchestrator_report tool).' },
  'workflow.start': { roles: PERSON, summary: 'Start a workflow run of a script.' },
  'workflow.status': { roles: PERSON, summary: 'One run\'s state, or the newest runs.' },
  'workflow.ls': { roles: PERSON, summary: 'The newest runs.' },
  'workflow.trace': { roles: PERSON, summary: 'One run\'s journal.' },
  'workflow.abort': { roles: PERSON, summary: 'End a run: its open node Tickets stop.' },
  'workflow.hold': { roles: PERSON, summary: 'Hold a run between nodes: running nodes finish, none starts, until it is resumed.' },
  'workflow.resume': { roles: PERSON, summary: 'Resume a held run from its journal.' },
  'scheduled.outcomes': { roles: PERSON, summary: 'The recent occurrences of scheduled items, each with the Ticket or workflow run it became and how that ended; a read.' },
  view: { roles: PERSON, summary: 'A named view (needs-me, running, parked, held, recent) as columns and rows, with its SQL.' },
  'recipe.ls': { roles: PERSON, summary: 'The recipes workers run under.' },
  'recipe.show': { roles: PERSON, summary: 'One recipe.' },
  'recipe.check': { roles: PERSON, summary: 'Check each recipe against hc (its template) and the host (its directory).' },
  'recipe.reload': { roles: PERSON, summary: 'Read the recipes from floor.jsonc again.' },
  'worker.read': { roles: PERSON, summary: 'The screen of one of the floor\'s workers.' },
  'worker.send': { roles: PERSON, summary: 'A guarded send to one of the floor\'s workers: a blocked program refuses it.' },
  'approval.answer': { roles: PERSON, summary: 'Answer the permission prompt a worker\'s terminal is blocked on, approve (once) or deny, with keys pressed through hc.' },
  'worker.adopt': { roles: PERSON, summary: 'Bind an existing hc terminal as a standing worker.' },
  'worker.discover': { roles: PERSON, summary: 'hc terminals the floor has not bound.' },
  'worker.handover': { roles: PERSON, summary: 'Hand a standing worker over to a successor.' },
  up: { roles: ['person'], summary: 'Bring the standing workers up.' },
  down: { roles: ['person'], summary: 'Take the standing workers down.' },
  'tools.list': { roles: ['worker'], summary: 'The MCP tools of the caller\'s role.' },
  'tools.call': { roles: ['worker'], summary: 'Call one of the caller\'s MCP tools.' },
  'events.watch': { roles: PERSON, stream: true, summary: 'Stream event rows as `events.watch` notifications, from `since` (default: now); with `frames: \'relay\'`, the workers as relay frames instead: a snapshot, then an upsert or a remove per change.' },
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

/** A Source that is on, with the worst health its kind reports; `unreported` when its kind reports none. */
export interface SourceStatus { id: string; state: 'starting' | 'ready' | 'paused' | 'error' | 'unreported'; detail: string }
/** One Ticket or Decision that needs the person, with why (`needs-me.ts`) and the open question when there is one. */
export interface NeedsPerson { kind: 'ticket' | 'decision'; id: string; title?: string; why: string[]; question?: string; ask?: { kind?: string; msg?: string } }

/** The one honest screen: running or paused, hc, the Sources that are on, Tickets, workers, held launches with why, and what needs a person. */
export interface StatusResult {
  paused: boolean
  health: { name: string; state: string; detail: string; at?: string }[]
  sources: SourceStatus[]
  counts: { open: number; running: number; needsMe: number }
  /** The workers running, and the launches waiting with why; no number limits how many workers run. */
  workers: { running: number; held: HeldLaunch[] }
  hc: { connected: boolean; core: string | null; version: string | null; why: string | null }
  needsMe: NeedsPerson[]
  web: { port: number | null }
}

export interface ViewAnswer { name: string; columns: string[]; rows: unknown[][]; sql: string; description: string }

/** One `events.watch` notification: an event row. */
export interface EventNotification { seq: number; at: string; type: string; ticket: string | null; thread: string | null; run: string | null; data: unknown }
