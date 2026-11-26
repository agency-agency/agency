// The relay rows (plan P2 F31): what each worker's row says, read from its binding, its Ticket and what hc's stream shows
// of its terminal; and the one feed per control server that every `events.watch {frames: 'relay'}` watcher shares
// (`../relay.ts` numbers the rows and holds the frame rules).
//
// A row's status, the first that holds:
// - `needs-approval`: hc shows the terminal blocked on a permission prompt (OSC 7501 `blocked`, kind `permission`).
// - `needs-answer`: a question waits for a person. Each counts once in `pendingQuestions`: the Ticket's open question,
//   a blocked report nobody answered (`waitsForPerson`), the harness blocked on a question or a login, the idle nudges
//   used up (the reasons `agency view needs-me` gives). Ticket reasons count only for the worker that carries the open
//   Ticket now (its latest Assignment).
// - `failed` or `finished`: the worker's report, unless an Input reached it since (`failed`; `ready` and `dropped` are
//   finished). An ended worker without one goes by its binding's verdict (`completed`, `stopped`, `superseded` are
//   finished), else by its Ticket having ended, else by its exit code.
// - hc's word: `working`; `error` is failed; `idle` and `done` are idle, as is a `waiting` report.
// - `working` while it launches, or while its terminal runs without a word (a program that never reports); else `idle`.
// The rows are the workers `agency ps --all` lists, less the ended Assignment workers older than `relayKeepEndedMs`:
// standing workers (the brain) and live workers first, in `ps` order, then the ended ones, newest end first.
import { waitsForPerson, type Ticket } from '@factory-floor/core'
import type { HcTerminal } from '@factory-floor/hc'
import { KV, type HcBinding, type HcVerdict } from '@factory-floor/store'
import type { WorkerView } from '@factory-floor/floor/runtime-types'
import { RELAY_VERSION, RelayFeed, relayText, sessionIdOf, type RelayFacts, type RelayFrame, type RelayStatus, type RelayWatchResult } from '../relay.ts'
import type { HandlerDeps } from './port.ts'
import type { HandlerCall } from './router.ts'

/** How long an ended Assignment worker keeps its row by default: long enough to be seen finished or failed. */
export const RELAY_KEEP_ENDED_MS = 60 * 60_000

/** One worker with what its row is read from. */
export interface RelaySubject {
  view: WorkerView
  /** Its terminal as hc's stream shows it, when it is on the core hc follows. */
  terminal?: HcTerminal
  ticket?: Ticket
  /** Its hc binding, for an Assignment's worker. */
  binding?: HcBinding
}

const FINISHED: ReadonlySet<HcVerdict> = new Set<HcVerdict>(['completed', 'stopped', 'superseded'])

/** What `subject`'s row says. @param nudgeMax - the executor's `idleNudgeMax`. */
export function relayFacts(subject: RelaySubject, nudgeMax: number): RelayFacts {
  const { view, terminal, ticket, binding } = subject
  const assignment = view.assignment === undefined ? undefined : ticket?.assignments.find(entry => entry.id === view.assignment)
  const open = ticket !== undefined && !ticket.ended && assignment !== undefined && ticket.assignments.at(-1)?.id === assignment.id ? ticket : undefined
  const live = view.state !== 'ended' && terminal?.state === 'live'
  const word = live ? terminal.status?.state ?? undefined : undefined
  const kind = word === 'blocked' ? terminal?.status?.kind ?? null : null
  const report = assignment?.report
  /** The report, unless an Input reached the worker after it. */
  const standing = report && !(assignment.deliveredAt !== undefined && assignment.deliveredAt >= report.at) ? report.state : undefined
  const why: string[] = []
  if (kind === 'permission') why.push('permission')
  if (open?.attention) why.push('attention')
  if (open && report?.state === 'blocked' && waitsForPerson(open)) why.push('blocked')
  if (word === 'blocked' && kind !== 'permission') why.push(kind === 'auth' ? 'auth' : 'question')
  if (open && live && binding?.state === 'running' && (binding.nudges ?? 0) >= nudgeMax) why.push('nudgesExhausted')
  const pendingApprovals = kind === 'permission' ? 1 : 0
  const pendingQuestions = why.length - pendingApprovals
  const status: RelayStatus = pendingApprovals ? 'needs-approval' : pendingQuestions ? 'needs-answer'
    : settled({ view, terminal, ticket, binding, word, live, standing })
  return {
    sessionId: sessionIdOf(view.worker), title: relayText(ticket?.title ?? '') || view.worker, status, pendingApprovals, pendingQuestions,
    worker: view.worker, role: view.role, state: view.state, recipe: view.recipe, harness: view.harness,
    ...view.ticket ? { ticket: view.ticket } : {}, ...view.assignment ? { assignment: view.assignment } : {},
    ...report ? { report: report.state } : {}, ...word !== undefined ? { word } : {}, why,
    ...open?.attention ? { question: relayText(open.attention.question) } : {},
  }
}

/** The status of a worker nothing waits on. */
function settled(facts: RelaySubject & { word: string | undefined; live: boolean; standing: string | undefined }): RelayStatus {
  const { view, terminal, ticket, binding, word, live, standing } = facts
  if (standing === 'failed') return 'failed'
  if (standing === 'ready' || standing === 'dropped') return 'finished'
  if (view.state === 'ended') {
    const verdict = binding?.ended?.verdict
    if (verdict) return FINISHED.has(verdict) ? 'finished' : 'failed'
    if (ticket?.ended) return 'finished'
    return terminal?.exit_code === 0 ? 'finished' : 'failed'
  }
  if (word === 'error') return 'failed'
  if (word === 'working') return 'working'
  if (word === 'idle' || word === 'done' || standing === 'waiting') return 'idle'
  return view.state === 'launching' || (live && word === undefined) ? 'working' : 'idle'
}

const millis = (iso: string | undefined): number | undefined => {
  const at = iso === undefined ? NaN : Date.parse(iso)
  return Number.isNaN(at) ? undefined : at
}

/** The workers that have a row at `now`, each with what it is read from, in row order. */
export function relaySubjects(deps: Pick<HandlerDeps, 'floor' | 'hc'>, now: number, keepEndedMs: number): RelaySubject[] {
  const { floor, hc } = deps
  const core = hc.state.core?.id
  const tickets = new Map<string, Ticket | undefined>()
  const ticketOf = (id: string) => {
    if (!tickets.has(id)) tickets.set(id, floor.store.tickets.get(id))
    return tickets.get(id)
  }
  const kept: RelaySubject[] = []
  const ended: { subject: RelaySubject; at: number }[] = []
  for (const view of floor.workers.list({ all: true })) {
    const terminal = core !== undefined && view.core === core && view.address !== '' ? hc.terminal(view.address) : undefined
    const binding = view.assignment === undefined ? undefined : floor.store.get(KV.hc.binding(view.assignment))
    const ticket = view.ticket === undefined ? undefined : ticketOf(view.ticket)
    const subject: RelaySubject = { view, ...terminal ? { terminal } : {}, ...ticket ? { ticket } : {}, ...binding ? { binding } : {} }
    // Standing workers keep their row while they are bound; so does every worker that has not ended.
    if (view.state !== 'ended' || view.assignment === undefined) {
      kept.push(subject)
      continue
    }
    const at = terminal?.finished_ms ?? millis(binding?.ended?.at) ?? millis(binding?.launchedAt) ?? 0
    if (now - at <= keepEndedMs) ended.push({ subject, at })
  }
  return [...kept, ...ended.sort((a, b) => b.at - a.at).map(entry => entry.subject)]
}

/**
 * The `events.watch {frames: 'relay'}` handler of one control server: one feed, read every `watchPollMs` while anyone
 * watches. A watch is answered `{frames, version, epoch}`; its first notification is the snapshot (sent after the answer),
 * then every frame of the feed. A read that fails closes every watching connection, so each reader comes back for a
 * fresh snapshot, and is reported to `onError`.
 */
export function relayWatch(deps: HandlerDeps): (call: HandlerCall) => RelayWatchResult {
  const feed = new RelayFeed()
  const keep = deps.relayKeepEndedMs ?? RELAY_KEEP_ENDED_MS
  const watchers = new Map<(frame: RelayFrame) => boolean, HandlerCall['connection']>()
  let timer: ReturnType<typeof setInterval> | undefined
  const stop = () => {
    clearInterval(timer)
    timer = undefined
  }
  /** Brings the feed up to date and sends its frames to every watcher; false when the read failed. */
  const refresh = (): boolean => {
    let frames: RelayFrame[]
    try {
      frames = feed.update(relaySubjects(deps, Date.now(), keep).map(subject => relayFacts(subject, deps.idleNudgeMax)))
    } catch (error) {
      deps.onError?.(error, { method: 'events.watch', connection: 0 })
      for (const connection of watchers.values()) connection.close()
      watchers.clear()
      stop()
      return false
    }
    for (const frame of frames) for (const [watcher] of [...watchers]) if (!watcher(frame)) watchers.delete(watcher)
    if (!watchers.size) stop()
    return true
  }
  return call => {
    const notify = (frame: RelayFrame) => call.connection.notify('events.watch', frame)
    // After the answer: the replies of this call are written a few microtasks from now, an immediate runs after them.
    const start = setImmediate(() => {
      if (call.signal.aborted) return
      if (!refresh()) {
        call.connection.close()
        return
      }
      if (!notify(feed.snapshot())) return
      watchers.set(notify, call.connection)
      timer ??= setInterval(refresh, deps.watchPollMs)
    })
    call.signal.addEventListener('abort', () => {
      clearImmediate(start)
      watchers.delete(notify)
      if (!watchers.size) stop()
    }, { once: true })
    return { frames: 'relay', version: RELAY_VERSION, epoch: feed.epoch }
  }
}
