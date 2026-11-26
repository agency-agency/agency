// Derived from devswha/ovis@741a7f1d (MIT), server/core/first-status-hub.test.ts
// Ported to StatusModel + AlertScheduler (feedAlerts). Ovis handed web push a new pane's creation status before the
// snapshot's; here a terminal created during the subscription keeps its creation status as the alert baseline, so the
// snapshot that shows it blocked alerts, while a terminal first seen in a snapshot only sets the baseline.
import { expect, it } from 'vitest'
import { st, term, ev } from '../helpers.ts'
import { rig } from './rig.ts'

const T = { short: 10, long: 10, longTurn: 0 }

it("hands web push alone a new pane's creation status, before the snapshot's, and the queue the snapshot as for any pane", () => {
  const blockedRecord = term('t1', { name: 'w2', argv: ['codex'], status: st('blocked', { app: 'codex', kind: 'question' }) })

  const created = rig([], { timing: T })
  created.send(ev('created', 't1', term('t1', { name: 'w2', argv: ['codex'] })))
  created.reseed([blockedRecord], 5)
  created.clock.advance(10)

  const known = rig([blockedRecord], { timing: T })
  known.clock.advance(10)

  expect(created.alerts).toEqual([{ worker: 'w2', kind: 'blocked', blockedKind: 'question', at: created.clock.now() }])
  expect(known.alerts).toEqual([])
  // whatever the alert side heard, both models now hold the same card
  expect(created.model.cards()).toEqual(known.model.cards())
})
