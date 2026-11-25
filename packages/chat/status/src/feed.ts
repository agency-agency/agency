// Feeds a StatusModel's changes to an AlertScheduler: the one place the two meet, so the service and the tests wire
// them alike.
import type { AlertScheduler } from './alert-scheduler.ts'
import type { StatusChange, StatusModel } from './model.ts'
import { shownStatusOf } from './worker.ts'

/**
 * Tell `scheduler` what `changes` (from `model.seed` or `model.apply`) did to each worker's shown status. A seed's
 * changes and a terminal just created are first readings: they set the baseline and are not timed, so a turn already
 * under way when chat first saw it is not taken for a short one. A removed worker is forgotten.
 */
export function feedAlerts(scheduler: AlertScheduler, model: StatusModel, changes: readonly StatusChange[], options: { seed?: boolean } = {}): void {
  for (const change of changes) {
    if (change.type === 'removed') {
      scheduler.forget(change.worker)
      continue
    }
    if (change.type !== 'status' && change.type !== 'created') continue
    const state = model.get(change.terminal)
    if (!state) continue
    scheduler.status(change.worker, shownStatusOf(state), {
      blockedKind: state.status?.kind ?? null,
      timed: options.seed !== true && change.type === 'status',
    })
  }
}
