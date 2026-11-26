// A StatusModel and an AlertScheduler wired as ChatService wires them (feedAlerts), over the fake clock: what the
// ported Ovis status-hub cases drive. Not a spec file; the specs import it.
import type { Alert } from '@factory-floor/chat-model/api'
import type { HcEventLike, HcTerminalLike } from '@factory-floor/chat-model/hc-port'
import { AlertScheduler, feedAlerts, shownStatusOf, StatusModel, type AlertPrefs, type AlertTiming } from '../../src/index.ts'
import { FakeClock, resetSeq } from '../helpers.ts'

export function rig(terminals: HcTerminalLike[], options: { timing?: Partial<AlertTiming>; prefs?: AlertPrefs; inUse?: (w: string) => boolean } = {}) {
  resetSeq(0)
  const clock = new FakeClock()
  const alerts: Alert[] = []
  const scheduler = new AlertScheduler({
    now: clock.now, setTimer: clock.setTimer, onAlert: (a) => alerts.push(a),
    ...(options.timing ? { timing: options.timing } : {}),
    ...(options.prefs ? { prefs: options.prefs } : {}),
    ...(options.inUse ? { inUse: options.inUse } : {}),
  })
  const model = new StatusModel()
  feedAlerts(scheduler, model, model.seed(terminals, 0), { seed: true })
  const send = (...events: HcEventLike[]) => {
    for (const e of events) feedAlerts(scheduler, model, model.apply(e))
  }
  const reseed = (records: HcTerminalLike[], seq: number) => feedAlerts(scheduler, model, model.seed(records, seq), { seed: true })
  const shown = (address: string) => {
    const state = model.get(address)
    return state ? shownStatusOf(state) : undefined
  }
  const kinds = () => alerts.map((a) => `${a.worker} ${a.kind}`)
  return { clock, alerts, scheduler, model, send, reseed, shown, kinds }
}
