// `scheduled.outcomes` on a real socket: the person reads what each occurrence became and how that ended; a worker may not, and
// the method takes no param it does not name.
import { afterEach, describe, expect, it } from 'vitest'
import { ControlError } from '@agency/rpc'
import { SOURCE as SCHEDULED, scheduledTrigger, type OccurrenceRecord } from '@factory-floor/floor/sources/scheduled'
import type { ScheduledOutcomes } from '@factory-floor/floor/scheduled-outcomes'
import { controlFloor, type ControlFixture } from './floor.ts'

let fx: ControlFixture | undefined
afterEach(async () => {
  const errors = fx?.errors ?? []
  await fx?.close(); fx = undefined
  expect(errors).toEqual([])
})

const record = (item: string, due: string): OccurrenceRecord => ({ v: 1, kind: 'schedule', namespace: 'agency/communications', item, name: item, cwd: '/tmp/agency',
  due, missed: 0, revision: '5a1c7e9b3d20', text: 'Do it.', by: 'scheduled-heartbeat', at: due })

describe('scheduled.outcomes', () => {
  it('answers each occurrence with what it became and how that ended, for one item or all, and refuses a worker and an unknown param', async () => {
    const f = (fx = await controlFloor())
    const first = scheduledTrigger(record('nightly', '2026-11-26T02:00:00.000Z'), 'agency+communications~nightly@20261126T0200Z', { missed: 0 })
    const second = scheduledTrigger(record('weekly', '2026-11-27T02:00:00.000Z'), 'agency+communications~weekly@20261127T0200Z', { missed: 0 })
    expect(first.source).toBe(SCHEDULED)
    // The fixture's settings list no scheduled row, so the default admission turns each occurrence away, and the answer says so.
    f.h.receive(first); f.h.receive(second)
    const person = await f.connect()
    const all = await person.call<ScheduledOutcomes>('scheduled.outcomes')
    expect(all.occurrences.map(row => [row.item, row.state])).toEqual([['weekly', 'refused'], ['nightly', 'refused']])
    const one = await person.call<ScheduledOutcomes>('scheduled.outcomes', { item: 'nightly', limit: 5 })
    expect(one).toMatchObject({ item: 'nightly', more: false })
    expect(one.occurrences).toMatchObject([{ occurrence: 'agency+communications~nightly@20261126T0200Z', agency: 'agency/communications', due: '2026-11-26T02:00:00.000Z' }])

    const bogus = await person.call('scheduled.outcomes', { all: true }).then(() => undefined, (error: unknown) => error)
    expect((bogus as ControlError).kind).toBe('invalid_params')
    const ticket = await f.ticket()
    const w = await f.worker(ticket)
    const worker = await f.connect({ terminal: w.address, token: w.token })
    const refused = await worker.call('scheduled.outcomes').then(() => undefined, (error: unknown) => error)
    expect((refused as ControlError).kind).toBe('forbidden')
  })
})
