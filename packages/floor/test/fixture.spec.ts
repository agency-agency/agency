// The fixture drives one person's request through the floor's domain: accept, a stand-in launch, a ready report, and a
// completed Ticket; a second host on the same Store sees the same Ticket.
import { afterEach, describe, expect, it } from 'vitest'
import { threadKey } from '@factory-floor/core'
import { ALICE, SOURCE, message, restartableHost } from './fixture.ts'

/** The settings a test states: Alice may ask on the test Source, and the brain assesses every candidate. */
const SETTINGS = { eval: { mode: 'auto' }, policy: { sources: { [SOURCE]: { allowed: [ALICE] } } } }

describe('floor fixture', () => {
  let floor: ReturnType<typeof restartableHost> | undefined
  afterEach(async () => { await floor?.remove(); floor = undefined })

  it('takes one trigger through accept, the stand-in executor and a ready report to a completed Ticket', async () => {
    floor = restartableHost({ slots: 1, settings: SETTINGS })
    const h = floor.host
    const trigger = message('1', '@floor please tidy the changelog')
    h.receive(trigger)
    expect(h.offered().map(candidate => candidate.triggers[0]!.id)).toEqual([trigger.id])
    expect(h.offered()[0]!.thread.key).toBe(threadKey(trigger.threads[0]!))

    const ticket = h.accept(trigger.id, { title: 'Tidy the changelog', name: 'tidy-changelog' })
    expect(h.executor.start).toHaveBeenCalledTimes(1)
    expect(h.launches).toEqual([ticket.id])
    expect(h.store.tickets.get(ticket.id)!.assignments[0]!.startedAt).toBeDefined()
    expect(h.offered()).toEqual([])

    const ended = h.report(ticket.id, 'Changelog tidied.')
    expect(ended.ended?.outcome).toBe('completed')
    expect(h.running()).toEqual([])

    await floor.restart()
    expect(floor.host.store.tickets.get(ticket.id)!.ended?.outcome).toBe('completed')
    expect(floor.host.offered()).toEqual([])
  })
})
