// The scheduled Source as the heartbeat feeds it: an occurrence record in the inbox is one candidate carrying its agency,
// the same record replayed after a restart is none, and with its default row the Source reads the heartbeat's inbox and no other.
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { floorHost, newDirectory, restartableHost } from '../fixture.ts'
import * as scheduled from '../../src/sources/scheduled.ts'
import { Config, inboxOf, readInbox, scheduledKind } from '../../src/sources/scheduled.ts'
import { until } from './workflow-host.ts'

const SETTINGS = { eval: { mode: 'auto' }, policy: { sources: { scheduled: { admission: { occurrence: { unlistedUnaddressed: 'inferred' } } } } } }
const record = (cwd: string) => ({ v: 1, kind: 'schedule', namespace: 'agency/communications', item: 'nightly-digest', name: 'Nightly digest', cwd,
  due: '2026-11-12T02:00:00.000Z', missed: 0, revision: '3f9d2b7c1a0e', text: 'Summarize yesterday.', by: 'scheduled-heartbeat', at: '2026-11-12T02:00:04.512Z' })
const NAME = 'agency+communications~nightly-digest@20261112T0200Z.json'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { for (const stop of cleanup.splice(0).reverse()) await stop() })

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

  it('with its default row reads the heartbeat inbox and no other: not one inside the state directory, not another floor\'s', async () => {
    const root = newDirectory(); cleanup.push(async () => { rmSync(root, { recursive: true, force: true }) })
    const h = floorHost(join(root, 'master', 'factory-floor'), { settings: SETTINGS }); cleanup.push(() => h.stop())
    const work = join(root, 'communications'); mkdirSync(work)
    const heartbeat = join(root, 'master', 'inbox', 'scheduled')
    const inside = join(root, 'master', 'factory-floor', 'inbox', 'scheduled'), other = join(root, 'other', 'inbox', 'scheduled')
    for (const inbox of [heartbeat, inside, other]) mkdirSync(inbox, { recursive: true, mode: 0o700 })
    writeFileSync(join(heartbeat, NAME), JSON.stringify(record(work)))
    const elsewhere = { ...record(work), item: 'weekly-review', due: '2026-11-16T07:00:00.000Z' }
    writeFileSync(join(inside, 'agency+communications~weekly-review@20261116T0700Z.json'), JSON.stringify(elsewhere))
    writeFileSync(join(other, 'agency+communications~weekly-review@20261116T0700Z.json'), JSON.stringify(elsewhere))

    const ctx = new Context()
    ctx.plugin({ name: 'orchestrator-stand-in', apply: (child: Context) => { child.provide('orchestrator', { ...h, ready: Promise.resolve() }) } })
    const fiber = ctx.plugin(scheduled, {}); cleanup.push(async () => { await fiber.dispose() })
    await fiber
    await until(() => existsSync(join(heartbeat, '.done', NAME)))
    expect(h.offered().map(candidate => candidate.triggers[0]!.meta.item)).toEqual(['nightly-digest'])
    expect(readdirSync(inside)).toEqual(['agency+communications~weekly-review@20261116T0700Z.json'])
    expect(readdirSync(other)).toEqual(['agency+communications~weekly-review@20261116T0700Z.json'])
  })
})
