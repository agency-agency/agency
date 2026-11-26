// A worker as the floor's launch events and `ctx.orchestrator.workers` show it, from its hc binding: the executor's view,
// moved out of hc-executor.ts so the workflow Source can ask a node worker's usage with it (N4).
import type { HcBinding } from '@factory-floor/store'
import type { WorkerState, WorkerView } from '../runtime-types.ts'

/** An Assignment's worker as the launch events show it, from its hc binding (the workflow Source asks its usage with it, N4). */
export function workerViewOf(assignmentId: string, binding: HcBinding): WorkerView {
  const state: WorkerState = binding.state === 'launching' ? 'launching' : binding.state === 'ended' ? 'ended'
    : binding.lastStatus === 'blocked' ? 'blocked' : binding.lastStatus === 'idle' || binding.lastStatus === 'done' ? 'idle' : 'running'
  return { worker: binding.name, role: 'worker', address: binding.address ?? '', core: binding.core, recipe: binding.recipe,
    harness: binding.harness ?? '', cwd: binding.cwd ?? '', ...binding.ticket ? { ticket: binding.ticket } : {}, assignment: assignmentId,
    ...binding.sessionId ? { sessionId: binding.sessionId } : {}, ...binding.transcriptPath ? { transcriptPath: binding.transcriptPath } : {},
    ...binding.configDir ? { configDir: binding.configDir } : {}, state }
}
