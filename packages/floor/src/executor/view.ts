// A worker as the floor's launch events and `ctx.orchestrator.workers` show it, from its binding: the executor's view,
// moved out of hc-executor.ts so the workflow Source can ask a node worker's usage with it (N4) and the composition's
// `FloorWorkers` lists every worker with it.
import type { HcTerminal } from '@factory-floor/hc'
import type { HcBinding } from '@factory-floor/store'
import type { WorkerState, WorkerView } from '../runtime-types.ts'

/** A bound worker's state: a finished terminal ended it, else its live status, else the last status its binding recorded. */
export function workerState(terminal: HcTerminal | undefined, lastStatus: string | undefined): WorkerState {
  if (terminal?.state === 'finished') return 'ended'
  const word = terminal?.status?.state ?? lastStatus
  return word === 'blocked' ? 'blocked' : word === 'idle' || word === 'done' ? 'idle' : 'running'
}
/** The harness session facts a launch listener recorded on a binding. */
export const sessionFacts = (binding: Pick<HcBinding, 'sessionId' | 'transcriptPath' | 'configDir'>) => ({
  ...binding.sessionId ? { sessionId: binding.sessionId } : {}, ...binding.transcriptPath ? { transcriptPath: binding.transcriptPath } : {},
  ...binding.configDir ? { configDir: binding.configDir } : {} })

/**
 * An Assignment's worker as the launch events show it, from its hc binding (the workflow Source asks its usage with it, N4);
 * `terminal`, the live hc terminal when the caller read it, gives its state ahead of the binding's last status.
 */
export function workerViewOf(assignmentId: string, binding: HcBinding, terminal?: HcTerminal): WorkerView {
  const state: WorkerState = binding.state === 'launching' ? 'launching' : binding.state === 'ended' ? 'ended'
    : workerState(terminal, binding.lastStatus)
  return { worker: binding.name, role: 'worker', address: binding.address ?? '', core: binding.core, recipe: binding.recipe,
    harness: binding.harness ?? '', cwd: binding.cwd ?? '', ...binding.ticket ? { ticket: binding.ticket } : {}, assignment: assignmentId,
    ...sessionFacts(binding), state }
}

/**
 * What a terminal that shows `blocked` asks, in the program's own words as hc reports them (`kind` and `msg`): the binding's
 * `lastAsk`, which needs-me shows. Undefined unless it is blocked and said at least one of them.
 */
export function askOf(terminal: Pick<HcTerminal, 'status'>): HcBinding['lastAsk'] {
  const status = terminal.status
  if (status?.state !== 'blocked' || (!status.kind && !status.msg)) return undefined
  return { ...status.kind ? { kind: status.kind } : {}, ...status.msg ? { msg: status.msg } : {} }
}
