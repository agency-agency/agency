// The scheduled Source on the floor fixture: the v1 occurrence records are consumed into `.done/`, an invalid one goes to
// `.bad/` with its reason, each occurrence has its own Thread, the record's recipe (or its alias pair) reaches the Trigger,
// and the inbox defaults to the master state beside the floor's state directory, where the heartbeat writes.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { floorHost, newDirectory, type FloorHost } from '../fixture.ts'
import { Config, inboxOf, OccurrenceRecordSchema, readInbox, scheduledKind } from '../../src/sources/scheduled.ts'

const RECORDS = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', 'scheduled-occurrence-v1.json'), 'utf8')) as Record<string, unknown>[]

let hosts: FloorHost[] = [], directories: string[] = []
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop()
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

describe('scheduled Source', () => {
  it('accepts both v1 fixture records', () => {
    for (const record of RECORDS) expect(OccurrenceRecordSchema.safeParse(record).success).toBe(true)
  })

  it('consumes the occurrence fixture into .done/ and quarantines an invalid record in .bad/', async () => {
    const directory = newDirectory(); directories.push(directory)
    const h = floorHost(directory); hosts.push(h)
    const config = Config({ inbox: join(directory, 'inbox', 'scheduled') })
    const kind = scheduledKind(config)
    h.sources.register(kind)
    const inbox = inboxOf(config, h.machine)
    const work = join(directory, 'widgets')
    mkdirSync(work); mkdirSync(inbox, { recursive: true, mode: 0o700 })
    const [schedule, manual] = RECORDS.map(record => ({ ...record, cwd: work }))
    writeFileSync(join(inbox, 'team~widgets~nightly-digest@2026-11-12T02.json'), JSON.stringify({ ...schedule, pair: 'stand-in' }))
    writeFileSync(join(inbox, 'team~widgets~nightly-digest@run.json'), JSON.stringify({ ...manual, recipe: 'stand-in', pair: 'other' }))
    writeFileSync(join(inbox, 'broken.json'), '{"v": 2}')

    const tally = await readInbox(h.context(kind), inbox)
    expect(tally).toMatchObject({ read: 2, superseded: 0, invalid: 1, unreadable: 0, lastInvalid: 'broken.json' })
    expect(readdirSync(inbox).filter(name => name.endsWith('.json'))).toEqual([])
    expect(readdirSync(join(inbox, '.done')).sort()).toEqual(['team~widgets~nightly-digest@2026-11-12T02.json', 'team~widgets~nightly-digest@run.json'])
    expect(readdirSync(join(inbox, '.bad')).sort()).toEqual(['broken.json', 'broken.json.error'])

    // Each occurrence is a senderless Trigger on its own Thread, with the recipe it names.
    const triggers = h.store.read.threadTriggers('scheduled:team~widgets~nightly-digest@2026-11-12T02', 5)
      .concat(h.store.read.threadTriggers('scheduled:team~widgets~nightly-digest@run', 5))
    expect(triggers).toHaveLength(2)
    expect(triggers.map(trigger => trigger.meta.recipe)).toEqual(['stand-in', 'stand-in'])
    expect(triggers[0]!.text).toMatch(/^\[Scheduled occurrence\] team\/widgets:nightly-digest — Nightly digest\nDue 2026-11-12T02:00:00.000Z; 2 earlier/)
    expect(triggers[1]!.text).toContain('Recipe: stand-in.')
    // The environment a Ticket from an occurrence gets.
    expect(kind.environment!.values({ machine: h.machine, config: { pollSeconds: 10 }, trigger: triggers[0]! })).toEqual({
      AGENCY_SCHEDULED_OCCURRENCE: 'team~widgets~nightly-digest@2026-11-12T02', AGENCY_SCHEDULED_ITEM: 'team/widgets:nightly-digest',
      AGENCY_SCHEDULED_DUE: '2026-11-12T02:00:00.000Z', AGENCY_SCHEDULED_CWD: work })

    // A second round reads nothing, and a record written again is the same occurrence.
    expect(await readInbox(h.context(kind), inbox)).toMatchObject({ read: 0, invalid: 0 })
    writeFileSync(join(inbox, 'again.json'), JSON.stringify({ ...schedule, pair: 'stand-in' }))
    await readInbox(h.context(kind), inbox)
    expect(h.receive.mock.results.at(-1)!.value).toBe('duplicate')
    expect(existsSync(join(inbox, '.done', 'again.json'))).toBe(true)
  })

  it('reads the heartbeat inbox by default, beside the floor state directory, and another when the row names one', () => {
    const machine = { stateDir: '/home/me/.agency/state/master/factory-floor' }
    expect(inboxOf(Config({}), machine)).toBe('/home/me/.agency/state/master/inbox/scheduled')
    expect(inboxOf(Config({ inbox: '/home/me/.agency/state/master/inbox/scheduled' }), machine)).toBe('/home/me/.agency/state/master/inbox/scheduled')
  })
})
