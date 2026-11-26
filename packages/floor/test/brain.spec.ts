// The brain (F18) on FakeHc inside the real composition: candidate cards, relays and notices typed into the brain's
// terminal only while it can take them, and the standing workers' honest restore, adopt and down.
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LABEL } from '@factory-floor/hc'
import { FakeHc, reportingAgent } from '@factory-floor/hc/fake'
import { KV } from '@factory-floor/store'
import { readToken, tokenSha256 } from '@factory-floor/control'
import { attachBrain, BrainDelivery, brainBinding, noticeText, typeGuard } from '../src/app/brain.ts'
import { Standing, standingId, StandingRefused } from '../src/app/standing.ts'
import { standingBrief, BRAIN_NOTE } from '../src/brain-plugin.ts'
import type { Machine, StandingWorker } from '../src/machine.ts'
import type { WorkerLaunch, WorkerView } from '../src/runtime-types.ts'
import { floorConfig } from '../src/floor-config.ts'
import { DIRECT_SETTINGS, said, testFloor } from './composition-fixture.ts'

const BRAIN: StandingWorker = { name: 'brain', role: 'brain', recipe: 'brain', resume: ['fake-brain', '--resume', '{sessionId}', '--mcp', '{mcpConfig}'] }

async function brainFloor(options: { standing?: StandingWorker[] } = {}) {
  const floor = await testFloor({ settings: DIRECT_SETTINGS })
  const f = floor.floor
  const hc = new FakeHc()
  hc.program(() => true, reportingAgent({ app: 'fake-brain' }))
  const warnings: string[] = []
  const log = { info: () => {}, warn: (format: string, ...args: unknown[]) => { warnings.push([format, ...args].join(' ')) } }
  const machine: Machine = { ...f.machine, recipes: { ...f.machine.recipes,
    brain: { harness: 'fake', argv: ['fake-brain', '--mcp', '{mcpConfig}'], env: { BRAIN_MODE: 'spec' }, passEnv: ['HOME', 'PATH'], reportsStatus: true,
      use_when: 'specs', caveat: '' } }, standing: options.standing ?? [BRAIN] }
  const launches: WorkerLaunch[] = [], started: WorkerView[] = [], ended: WorkerView[] = []
  /** What a harness plugin on the waterfall would set as the thread id, when the spec sets one. */
  const harness: { sessionId?: string } = {}
  const standing = new Standing({
    store: f.store, machine, masterId: f.masterId, hc, socket: join(floor.directory, 'control.sock'), log, brief: worker => `brief of ${worker.name}`,
    launch: async (launch, run) => {
      if (harness.sessionId && !launch.binding.sessionId) launch.binding.sessionId = harness.sessionId
      launches.push(structuredClone(launch))
      return run(launch)
    },
    mcpConfig: async id => { const file = join(floor.directory, `${id}.mcp.json`); writeFileSync(file, '{}'); return file },
    started: worker => { started.push(worker) }, ended: worker => { ended.push(worker) },
    environment: () => ({ HOME: floor.directory, PATH: '/usr/bin:/nix/store/abc-node/bin', SECRET_THING: 'never' }),
  })
  const delivery = new BrainDelivery({ store: f.store, masterId: f.masterId, hc, core: () => hc.coreId, log })
  const detach = attachBrain(f, delivery)
  /** The texts typed into `address`, in order. */
  const typed = (address: string) => hc.sends(address).map(call => call.args[1] as string)
  return { floor, f, hc, standing, delivery, detach, machine, launches, started, ended, harness, warnings, typed }
}
type BrainFloor = Awaited<ReturnType<typeof brainFloor>>

let current: BrainFloor | undefined
afterEach(async () => { current?.detach(); await current?.floor.remove(); current = undefined })

describe('brain delivery', () => {
  it('types a candidate card into an idle brain once, and later passes never type it again', async () => {
    const b = current = await brainFloor()
    const [row] = await b.standing.up('fresh')
    expect(row).toMatchObject({ worker: 'brain', role: 'brain', restore: 'fresh', action: 'launched' })
    const brain = brainBinding(b.f.store)!
    b.f.receive(said('1', 'bump the version'))
    await b.f.idle()
    const [candidate] = b.f.assessor.pending()
    const cards = b.typed(brain.address).map(text => JSON.parse(text) as { kind: string; eval_id: string; trigger_id: string })
    expect(cards).toEqual([expect.objectContaining({ kind: 'candidate', eval_id: candidate!.evalId, trigger_id: 'direct:1' })])
    expect(b.f.store.threads.get(candidate!.thread.key)!.evaluating?.delivered).toBeDefined()
    await b.f.pump(); await b.f.idle()
    expect(b.typed(brain.address)).toHaveLength(1)
    // The brain's own send went with hc's idle guard.
    expect(b.hc.sends(brain.address)[0]!.args[2]).toEqual({ if: 'idle' })
  })

  it('defers a card while the brain is working or blocked, and types it once the brain is idle again', async () => {
    const b = current = await brainFloor()
    await b.standing.up('fresh')
    const brain = brainBinding(b.f.store)!
    b.hc.reportStatus(brain.address, 'working', { app: 'fake-brain' })
    b.f.receive(said('2', 'tidy the changelog'))
    await b.f.idle()
    expect(b.typed(brain.address)).toEqual([])
    const [candidate] = b.f.assessor.pending()
    expect(b.f.store.threads.get(candidate!.thread.key)!.evaluating?.delivered).toBeUndefined()
    b.hc.reportStatus(brain.address, 'blocked', { kind: 'permission', app: 'fake-brain' })
    await new Promise(resolve => setTimeout(resolve, 5500))
    await b.f.idle()
    expect(b.typed(brain.address)).toEqual([])
    expect(b.f.health.assessment?.state).not.toBe('error')
    b.hc.reportStatus(brain.address, 'idle', { app: 'fake-brain' })
    // The service's pass loop kicks the effect queue every passSeconds; testFloor runs no loop, so the spec kicks it.
    await vi.waitFor(() => { b.f.effects.kick(); expect(b.typed(brain.address)).toHaveLength(1) }, { timeout: 12_000, interval: 250 })
    expect(JSON.parse(b.typed(brain.address)[0]!)).toMatchObject({ kind: 'candidate', eval_id: candidate!.evalId })
  }, 30_000)

  it('keeps candidates, relays and notices waiting while no brain is bound', async () => {
    const b = current = await brainFloor()
    b.f.receive(said('3', 'nobody home'))
    b.f.brain.relay('report:1', '{"kind":"worker_report"}')
    b.f.brain.notify('prompts', { prompt_config_saved: 2 }, 'Prompt configuration saved')
    await b.f.idle()
    expect(b.hc.sends()).toEqual([])
    expect(b.f.assessor.pending()).toHaveLength(1)
    expect([b.f.effects.pending('relay', 'report:1'), b.f.effects.pending('notice', 'prompts')]).toEqual([true, true])
    expect(await b.f.brain.delivery('prompts')).toBe('pending')
  })

  it('types relays and notices into the brain in their order, each one JSON line', async () => {
    const b = current = await brainFloor()
    await b.standing.up('fresh')
    const brain = brainBinding(b.f.store)!
    const report = JSON.stringify({ kind: 'worker_report', ticket: { id: 'tk1' }, summary: 'done' })
    b.f.brain.relay('report:1', report)
    b.f.brain.relay('report:2', report.replace('tk1', 'tk2'))
    await b.f.idle()
    b.f.brain.notify('prompts', { prompt_config_saved: 2 }, 'Prompt configuration saved')
    expect(await b.f.brain.delivery('prompts')).toBe('injected')
    expect(b.typed(brain.address)).toEqual([report, report.replace('tk1', 'tk2'), noticeText({ prompt_config_saved: 2 }, 'Prompt configuration saved')])
    expect(b.typed(brain.address).every(text => !text.includes('\n'))).toBe(true)
  })

  it('counts a send that got no answer as delivered and never types it twice', async () => {
    const b = current = await brainFloor()
    await b.standing.up('fresh')
    const brain = brainBinding(b.f.store)!
    b.hc.failNext('send', { kind: 'uncertain' })
    b.f.brain.relay('report:9', '{"kind":"worker_report"}')
    await b.f.idle()
    await new Promise(resolve => setTimeout(resolve, 2500))
    await b.f.idle()
    expect(b.hc.sends(brain.address)).toHaveLength(1)
    expect(b.f.effects.pending('relay', 'report:9')).toBe(false)
    expect(b.warnings.join('\n')).toContain('never typed twice')
  }, 15_000)

  it('refuses a second delivery on the same floor', async () => {
    const b = current = await brainFloor()
    expect(() => attachBrain(b.f, b.delivery)).toThrow('already')
  })

  it('guards by the status word: idle with if:idle, done or a silent program unguarded, the rest wait', () => {
    expect([typeGuard('idle', true), typeGuard('done', true), typeGuard(null, false), typeGuard(null, true), typeGuard('working', true),
      typeGuard('blocked', true), typeGuard('error', true)]).toEqual(['idle', 'unguarded', 'unguarded', 'wait', 'wait', 'wait', 'wait'])
  })
})

describe('standing workers', () => {
  it('plans without changing anything, holds a brain that can only start fresh, and starts it fresh only when asked', async () => {
    const b = current = await brainFloor()
    expect(await b.standing.up('plan')).toEqual([{ worker: 'brain', role: 'brain', recipe: 'brain', restore: 'fresh', action: 'planned', why: 'it was never bound' }])
    expect(await b.standing.up('existing')).toEqual([expect.objectContaining({ worker: 'brain', restore: 'fresh', action: 'held' })])
    expect([b.launches, brainBinding(b.f.store)]).toEqual([[], undefined])
    const [row] = await b.standing.up('fresh')
    const binding = brainBinding(b.f.store)!
    expect(row).toMatchObject({ action: 'launched', restore: 'fresh', address: binding.address })
    const terminal = b.hc.peek(binding.address)
    expect(terminal.name).toBe('brain')
    expect(terminal.labels).toEqual({ [LABEL.id]: b.f.masterId, [LABEL.worker]: 'brain', [LABEL.role]: 'brain', [LABEL.recipe]: 'brain' })
    const [launch] = b.launches
    const mcp = join(b.floor.directory, `${standingId('brain')}.mcp.json`)
    const briefFile = join(b.floor.directory, 'briefs', `${standingId('brain')}.md`)
    expect(launch!.argv).toEqual(['fake-brain', '--mcp', mcp, `Read your brief at ${briefFile}`])
    expect(readFileSync(briefFile, 'utf8')).toBe('brief of brain')
    expect(statSync(briefFile).mode & 0o777).toBe(0o600)
    // passEnv copies PATH without its Nix store entries, never an unlisted credential; the floor's AGENCY_* come last.
    expect(launch!.env).toMatchObject({ HOME: b.floor.directory, PATH: '/usr/bin', BRAIN_MODE: 'spec', AGENCY_WORKER: 'brain', AGENCY_RECIPE: 'brain',
      AGENCY_FLOOR_SOCKET: join(b.floor.directory, 'control.sock') })
    expect(launch!.env.SECRET_THING).toBeUndefined()
    const token = await readToken(launch!.env.AGENCY_FLOOR_TOKEN_FILE!)
    expect(binding).toMatchObject({ worker: 'brain', role: 'brain', restore: 'fresh', core: b.hc.coreId, pid: terminal.pid, tokenSha256: tokenSha256(token) })
    expect(b.started.map(view => [view.worker, view.role])).toEqual([['brain', 'brain']])
    expect(b.f.store.read.events({ type: 'standing.up' })).toHaveLength(2)
  })

  it('restores honestly: a live brain is resumed, a lost one with a recorded thread is rebuilt, never fresh unasked', async () => {
    const b = current = await brainFloor()
    b.harness.sessionId = 'thread-1'
    await b.standing.up('fresh')
    const first = brainBinding(b.f.store)!
    expect(first.sessionId).toBe('thread-1')
    expect(await b.standing.up('existing')).toEqual([expect.objectContaining({ restore: 'resumed', action: 'kept', address: first.address })])
    expect(b.launches).toHaveLength(1)
    // The core restarts with the same id and loses its terminals (F11's measurement); the new t1 is not the brain.
    b.hc.restartCore({ coreId: b.hc.coreId })
    await b.hc.run({ argv: ['bash'], cwd: b.floor.directory, env: {}, labels: {}, name: 'someone', outlive_parent: true, no_parent: true, no_notify: true })
    expect(await b.standing.up('plan')).toEqual([expect.objectContaining({ restore: 'rebuilt', action: 'planned' })])
    const [rebuilt] = await b.standing.up('existing')
    expect(rebuilt).toMatchObject({ restore: 'rebuilt', action: 'launched' })
    const mcp = join(b.floor.directory, `${standingId('brain')}.mcp.json`)
    expect(b.launches[1]!.argv).toEqual(['fake-brain', '--resume', 'thread-1', '--mcp', mcp])
    expect(brainBinding(b.f.store)).toMatchObject({ restore: 'rebuilt', sessionId: 'thread-1', address: rebuilt!.address })
    // Lost again, now with no thread recorded: it is held, not started fresh.
    b.harness.sessionId = undefined
    b.f.store.set(KV.workers.binding('brain'), { ...brainBinding(b.f.store)!, sessionId: undefined })
    await b.hc.kill(rebuilt!.address!)
    expect(await b.standing.up('existing')).toEqual([expect.objectContaining({ restore: 'fresh', action: 'held' })])
    expect(b.launches).toHaveLength(2)
  })

  it('adopts a live terminal as the brain, refusing a person\'s terminal without force, another floor\'s and a Ticket\'s worker', async () => {
    const b = current = await brainFloor()
    const run = (name: string, labels: Record<string, string>) =>
      b.hc.run({ argv: ['fake-brain'], cwd: b.floor.directory, env: {}, labels, name, outlive_parent: true, no_parent: true, no_notify: true })
    const tom = await run('toms', { owner: 'tom' })
    const other = await run('elsewhere', { [LABEL.id]: 'floor-other' })
    const ticketWorker = await run('fl-x-a1', { [LABEL.id]: b.f.masterId, [LABEL.assignment]: 'as1', [LABEL.ticket]: 'tk1', [LABEL.role]: 'worker' })
    const refused = async (call: Promise<unknown>) => { try { await call } catch (error) { return error as StandingRefused } throw new Error('not refused') }
    expect((await refused(b.standing.adopt(tom.address, 'brain'))).kind).toBe('forbidden')
    expect((await refused(b.standing.adopt(other.address, 'brain'))).kind).toBe('forbidden')
    expect((await refused(b.standing.adopt(ticketWorker.address, 'brain'))).kind).toBe('conflict')
    expect((await refused(b.standing.adopt('t99', 'brain'))).kind).toBe('not_found')
    expect((await refused(b.standing.adopt(tom.address, 't1'))).kind).toBe('invalid_params')
    const adopted = await b.standing.adopt(tom.address, 'brain', { force: true })
    expect(adopted).toMatchObject({ worker: 'brain', role: 'brain', recipe: 'brain', address: tom.address })
    expect(b.hc.peek(tom.address).labels).toMatchObject({ owner: 'tom', [LABEL.id]: b.f.masterId, [LABEL.worker]: 'brain', [LABEL.role]: 'brain' })
    expect(brainBinding(b.f.store)).toMatchObject({ adopted: true, restore: 'resumed', pid: tom.pid })
    expect(existsSync(adopted.tokenFile)).toBe(true)
    // A second terminal cannot become the brain while the first runs.
    const second = await run('another', {})
    expect((await refused(b.standing.adopt(second.address, 'brain'))).kind).toBe('conflict')
    // The adopted brain takes candidates.
    b.f.receive(said('4', 'route me'))
    await b.f.idle()
    expect(b.typed(tom.address)).toHaveLength(1)
  })

  it('down stops what the floor started, keeps its binding for a rebuild, and releases what a person handed it', async () => {
    const b = current = await brainFloor({ standing: [BRAIN, { name: 'helper', role: 'worker', recipe: 'brain' }] })
    await b.standing.up('fresh')
    const brain = brainBinding(b.f.store)!
    const loose = await b.hc.run({ argv: ['bash'], cwd: b.floor.directory, env: {}, labels: {}, name: 'loose', outlive_parent: true, no_parent: true, no_notify: true })
    await b.standing.adopt(loose.address, 'aide')
    const rows = await b.standing.down('maintenance')
    expect(rows.map(row => [row.worker, row.action]).sort()).toEqual([['aide', 'released'], ['brain', 'stopped'], ['helper', 'stopped']])
    expect(b.hc.peek(loose.address)).toMatchObject({ state: 'live', labels: {} })
    expect(b.f.store.get(KV.workers.binding('aide'))).toBeUndefined()
    expect(b.f.store.get(KV.workers.binding('brain'))).toMatchObject({ worker: 'brain', address: brain.address })
    expect(b.f.store.get(KV.workers.binding('brain'))!.tokenSha256).toBeUndefined()
    expect(b.ended.map(view => view.worker).sort()).toEqual(['aide', 'brain', 'helper'])
    expect(await b.standing.up('existing')).toEqual([expect.objectContaining({ worker: 'brain', action: 'held' }), expect.objectContaining({ worker: 'helper', action: 'held' })])
  })
})

describe('standing config and brief', () => {
  const base = { owner: { id: 'tom' }, recipes: { brain: { harness: 'claude', argv: ['claude'] } }, defaultRecipe: 'brain' }
  it('reads the standing block with the brain first, and refuses two brains, an unknown recipe and an id-shaped name', () => {
    const { machine } = floorConfig(JSON.stringify({ ...base, standing: [{ name: 'aide', recipe: 'brain' }, { name: 'brain', role: 'brain', recipe: 'brain' }] }), '/tmp/s')
    expect(machine.standing!.map(worker => worker.name)).toEqual(['brain', 'aide'])
    expect(floorConfig(JSON.stringify(base), '/tmp/s').machine.standing).toEqual([])
    expect(() => floorConfig(JSON.stringify({ ...base, standing: [{ name: 'a', role: 'brain', recipe: 'brain' }, { name: 'b', role: 'brain', recipe: 'brain' }] }), '/tmp/s'))
      .toThrow('at most one standing worker is the brain')
    expect(() => floorConfig(JSON.stringify({ ...base, standing: [{ name: 'brain', recipe: 'nope' }] }), '/tmp/s')).toThrow('names no recipe nope')
    expect(() => floorConfig(JSON.stringify({ ...base, standing: [{ name: 't7', recipe: 'brain' }] }), '/tmp/s')).toThrow('hc terminal name')
    expect(() => floorConfig(JSON.stringify({ ...base, standing: [{ name: 'brain', recipe: 'brain', resume: ['claude', '--continue'] }] }), '/tmp/s'))
      .toThrow('{sessionId}')
  })

  it('briefs a fresh brain with its note and the brain\'s composed prompt', async () => {
    const b = current = await brainFloor()
    const brief = standingBrief(b.f, BRAIN)
    expect(brief.startsWith(BRAIN_NOTE)).toBe(true)
    expect(brief).toContain('You are the brain of the agency floor: assess and route')
  })
})
