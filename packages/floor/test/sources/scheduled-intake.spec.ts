// The scheduled Source as the heartbeat feeds it: an occurrence record in the inbox is one candidate carrying its agency,
// the same record replayed after a restart is none, and the Source reads the inbox it is configured with and no other.
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { newDirectory, restartableHost } from '../fixture.ts'
import { Config, inboxOf, readInbox, scheduledKind } from '../../src/sources/scheduled.ts'

const SETTINGS = { eval: { mode: 'auto' }, policy: { sources: { scheduled: { admission: { occurrence: { unlistedUnaddressed: 'inferred' } } } } } }
const record = (cwd: string) => ({ v: 1, kind: 'schedule', namespace: 'agency/communications', item: 'nightly-digest', name: 'Nightly digest', cwd,
  due: '2026-11-12T02:00:00.000Z', missed: 0, revision: '3f9d2b7c1a0e', text: 'Summarize yesterday.', by: 'scheduled-heartbeat', at: '2026-11-12T02:00:04.512Z' })
const NAME = 'agency+communications~nightly-digest@20261112T0200Z.json'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { for (const stop of cleanup.splice(0)) await stop() })

function setup() {
  const floor = restartableHost({ settings: SETTINGS }); cleanup.push(() => floor.remove())
  const state = join(floor.host.directory, 'master', 'factory-floor')
  const inbox = join(floor.host.directory, 'master', 'inbox', 'scheduled')
  const work = join(floor.host.directory, 'communications')
  mkdirSync(state, { recursive: true }); mkdirSync(inbox, { recursive: true, mode: 0o700 }); mkdirSync(work)
  const config = Config({})
  return { floor, state, inbox, work, config, kind: scheduledKind(config) }
}

describe('scheduled Source: heartbeat occurrences', () => {
  it('reads the inbox the heartbeat writes by default: inbox/scheduled beside the floor state directory', () => {
    const { state, inbox, config } = setup()
    expect(inboxOf(config, { stateDir: state })).toBe(inbox)
    expect(inboxOf(Config({}), { stateDir: '/home/me/.agency/state/master/factory-floor' })).toBe('/home/me/.agency/state/master/inbox/scheduled')
  })

  it('makes one candidate of an occurrence record, carrying its agency, and none of the same record replayed after a restart', async () => {
    const { floor, inbox, work, kind } = setup()
    floor.host.sources.register(kind)
    writeFileSync(join(inbox, NAME), JSON.stringify(record(work)))
    await readInbox(floor.host.context(kind), inbox)
    expect(floor.host.candidates).toHaveLength(1)
    const trigger = floor.host.candidates[0]!.triggers[0]!
    expect(trigger.meta).toMatchObject({ agency: 'agency/communications', cwd: work, kind: 'schedule', item: 'nightly-digest' })
    expect(readdirSync(join(inbox, '.done'))).toEqual([NAME])

    // The restart: a new host on the same Store. The heartbeat, or a restored backup, drops the same record again.
    await floor.restart({ settings: undefined })
    floor.host.sources.register(kind)
    // What the restart itself offers again (the pending candidate) is not the replay's.
    await floor.host.engine.evaluateDue()
    const offered = floor.host.candidates.length
    writeFileSync(join(inbox, NAME), JSON.stringify(record(work)))
    const tally = await readInbox(floor.host.context(kind), inbox)
    expect(tally.read).toBe(1)
    expect(floor.host.receive.mock.results.at(-1)!.value).toBe('duplicate')
    expect(floor.host.candidates).toHaveLength(offered)
    expect(floor.host.store.read.threadTriggers(`scheduled:${NAME.slice(0, -5)}`, 5)).toHaveLength(1)
  })

  it('reads the inbox it is given and no other, such as a sibling inbox of another floor', async () => {
    const { floor, inbox, work, kind } = setup()
    floor.host.sources.register(kind)
    const other = join(dirname(dirname(inbox)), 'other', 'inbox', 'scheduled')
    mkdirSync(other, { recursive: true, mode: 0o700 })
    writeFileSync(join(other, NAME), JSON.stringify(record(work)))
    const tally = await readInbox(floor.host.context(kind), inbox)
    expect(tally.read).toBe(0)
    expect(floor.host.candidates).toEqual([])
    expect(readdirSync(other)).toEqual([NAME])
  })
})
