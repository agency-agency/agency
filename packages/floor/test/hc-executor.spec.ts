// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), tests/dshd-executor.spec.ts
// Changed: the spec pattern (a real Store and Engine, a fake worker runtime, the test as the brain) over FakeHc and the hc
// executor: report-based ending, guarded delivery, CONWIP rules R1, R3 and R5, the person's extra slot, the last-slot
// race, name_taken adoption, a core id change and the boot sweep.
import { existsSync, readFileSync, statSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { latestAssignment } from '@factory-floor/core'
import { LABEL } from '@factory-floor/hc'
import { reportingAgent } from '@factory-floor/hc/fake'
import { KV } from '@factory-floor/store'
import { WORKER_NOTE } from '../src/executor/brief.ts'
import { workerName } from '../src/executor/names.ts'
import { AGENT, MASTER, hcFloor, type HcFloor } from './hc-harness.ts'

let floors: HcFloor[] = []
const floor = (options: Parameters<typeof hcFloor>[0] = {}): HcFloor => { const f = hcFloor(options); floors.push(f); return f }
afterEach(async () => {
  for (const f of floors) { await f.stop().catch(() => {}); f.remove() }
  floors = []
})
const runs = (f: HcFloor) => f.hc.calls.filter(call => call.method === 'run')

describe('hc executor: launch to report', () => {
  it('runs a worker with its brief, labels, token and environment, and ends it on the worker report', async () => {
    const f = floor()
    f.hc.program('fake-agent', reportingAgent())
    const ticket = await f.ticket('1', { name: 'tidy-changelog' })
    const assignment = latestAssignment(f.get(ticket.id))!
    const binding = f.binding(ticket.id)!
    expect(binding).toMatchObject({ executor: 'hc', state: 'running', recipe: 'agent', harness: 'fake', ticket: ticket.id, core: 'fake-core-1' })
    expect(binding.name).toBe(workerName(f.get(ticket.id).execution!.name, ticket.id, 1))
    expect(binding.name.length).toBeLessThanOrEqual(32)
    expect(assignment.state).toBe('running')

    const terminal = f.hc.peek(binding.address!)
    expect(terminal.labels).toMatchObject({ [LABEL.id]: MASTER, [LABEL.ticket]: ticket.id, [LABEL.assignment]: assignment.id,
      [LABEL.recipe]: 'agent', [LABEL.worker]: binding.name, [LABEL.role]: 'worker' })
    const [request] = runs(f).map(call => call.args[0] as { argv: string[]; env: Record<string, string>; cwd: string; outlive_parent: boolean; no_parent: boolean; no_notify: boolean })
    expect(request).toMatchObject({ outlive_parent: true, no_parent: true, no_notify: true })
    expect(request!.argv.slice(0, 2)).toEqual(['fake-agent', '--print'])
    const brief = JSON.parse(request!.argv[2]!) as { note: string; ticket_id: string; attempt: number }
    expect(brief).toMatchObject({ note: WORKER_NOTE, ticket_id: ticket.id, attempt: 1 })
    // PATH loses its Nix store entries; the AGENCY_* names reach the worker; the recipe's env is added.
    expect(request!.env.PATH).toBe('/run/current-system/sw/bin')
    expect(request!.env).toMatchObject({ AGENCY_TICKET: ticket.id, AGENCY_ASSIGNMENT: assignment.id, AGENCY_WORKER: binding.name,
      AGENCY_RECIPE: 'agent', AGENT_MODE: 'test', AGENCY_TICKET_DIR: f.get(ticket.id).execution!.directory })
    expect(request!.cwd).toBe(f.get(ticket.id).execution!.directory)
    expect(statSync(request!.cwd).isDirectory()).toBe(true)
    // The token file is 0600 and the binding keeps only its sha256.
    const tokenFile = request!.env.AGENCY_FLOOR_TOKEN_FILE!
    expect(statSync(tokenFile).mode & 0o777).toBe(0o600)
    expect(binding.tokenSha256).toMatch(/^[0-9a-f]{64}$/)
    expect(JSON.stringify(binding)).not.toContain(readFileSync(tokenFile, 'utf8').trim())
    expect(binding.frozen.env).toContain('AGENCY_FLOOR_TOKEN_FILE')
    expect(f.started.map(view => view.worker)).toEqual([binding.name])
    expect(f.launches).toHaveLength(1)

    // A turn that ends done tells the Engine; the report ends the Ticket, then the terminal is stopped and removed.
    f.hc.terminal(binding.address!).status('working')
    f.hc.terminal(binding.address!).status('done')
    await f.settle()
    expect(latestAssignment(f.get(ticket.id))!.idleAt).toBeDefined()
    const ended = await f.report(ticket.id, 'ready', 'Changelog tidied.')
    expect(ended.ended?.outcome).toBe('completed')
    await f.settle()
    // The worker that reported between turns (done) is stopped at once; one still working waits (report-grace.spec.ts).
    const after = f.binding(ticket.id)!
    expect(after.state).toBe('ended')
    expect(after.ended?.verdict).toBe('stopped')
    expect(after.removedAt).toBeDefined()
    expect(() => f.hc.peek(binding.address!)).toThrow()
    expect(existsSync(tokenFile)).toBe(false)
    expect(f.ended.map(view => view.worker)).toEqual([binding.name])
    expect(f.executor.activeCount()).toBe(0)
  })

  it('writes a long brief to a file, and lets a launch listener set the session id the argv reads', async () => {
    const recipe = { ...AGENT, argv: ['fake-agent', '--session', '{sessionId}', '--brief-file', '{briefFile}', '--name', '{worker}'] }
    const f = floor({ recipes: { agent: recipe }, onLaunch: launch => { launch.binding.sessionId = 'sess-1'; launch.env.FROM_LISTENER = '1' } })
    const ticket = await f.ticket('2')
    const binding = f.binding(ticket.id)!
    const request = runs(f)[0]!.args[0] as { argv: string[]; env: Record<string, string> }
    expect(request.argv.slice(0, 3)).toEqual(['fake-agent', '--session', 'sess-1'])
    expect(request.argv[4]).toMatch(/briefs\/.+\.json$/)
    expect(JSON.parse(readFileSync(request.argv[4]!, 'utf8')).ticket_id).toBe(ticket.id)
    expect(request.argv[6]).toBe(binding.name)
    expect(request.env.FROM_LISTENER).toBe('1')
    expect(binding.sessionId).toBe('sess-1')
    expect(binding.frozen.argv).toEqual(request.argv)
  })

  it('refuses a recipe that copies a credential-shaped variable, without a terminal', async () => {
    const f = floor({ recipes: { agent: { ...AGENT, passEnv: ['GITHUB_TOKEN'] } } })
    const ticket = await f.ticket('3')
    expect(runs(f)).toHaveLength(0)
    expect(latestAssignment(f.get(ticket.id))!.report).toMatchObject({ state: 'failed' })
    expect(latestAssignment(f.get(ticket.id))!.report!.summary).toContain('GITHUB_TOKEN')
  })
})

describe('hc executor: delivery', () => {
  it('types a later Input with a guarded send, and waits while the worker shows a dialog', async () => {
    const f = floor()
    const ticket = await f.ticket('4')
    const { address } = f.binding(ticket.id)!
    f.hc.terminal(address!).status('blocked', { kind: 'permission' })
    await f.settle()
    expect(f.binding(ticket.id)!.lastStatus).toBe('blocked')
    f.engine.note(ticket.id, 'the release is on Friday')
    await f.settle()
    expect(f.get(ticket.id).undelivered).toHaveLength(1)
    expect(f.hc.sends(address!)).toHaveLength(1)
    expect((f.hc.sends(address!)[0]!.args[2] as { force: boolean }).force).toBe(false)
    // A blocked worker is never killed for it.
    expect(f.hc.calls.some(call => call.method === 'kill')).toBe(false)
    f.hc.terminal(address!).status('idle')
    await f.advance(5_000, 1_000)
    expect(f.get(ticket.id).undelivered).toHaveLength(0)
    expect(f.hc.sends(address!).length).toBe(2)
    expect(String(f.hc.sends(address!).at(-1)!.args[1])).toContain('the release is on Friday')
  })

  it("one blocked worker's delivery holds back no other Ticket's", async () => {
    const f = floor()
    const a = await f.ticket('4a')
    const b = await f.ticket('4b')
    f.hc.terminal(f.binding(a.id)!.address!).status('blocked', { kind: 'question' })
    await f.settle()
    f.engine.note(a.id, 'for a')
    await f.settle()
    f.engine.note(b.id, 'for b')
    await f.settle()
    expect(f.get(a.id).undelivered).toHaveLength(1)
    expect(f.get(b.id).undelivered).toHaveLength(0)
  })

  it('records a failed delivery to a worker whose terminal ended', async () => {
    const f = floor()
    const ticket = await f.ticket('5')
    // The end reaches the floor only through the send: the stream stalls, and the next poll is 30 s away.
    f.hc.stallEvents()
    f.hc.terminal(f.binding(ticket.id)!.address!).exit(0)
    await f.settle()
    f.engine.note(ticket.id, 'one more thing')
    await f.settle()
    expect(f.get(ticket.id).delivery?.error).toMatch(/has ended/)
  })
})

describe('hc executor: verdicts on the running Assignment', () => {
  it('fails an Assignment whose worker exited 0 without a report, and one that exited 3 (agent budget)', async () => {
    const f = floor()
    const a = await f.ticket('6')
    const b = await f.ticket('7')
    f.hc.terminal(f.binding(a.id)!.address!).exit(0)
    f.hc.terminal(f.binding(b.id)!.address!).exit(3)
    await f.settle()
    expect(f.binding(a.id)!.ended?.verdict).toBe('completed')
    expect(latestAssignment(f.get(a.id))!.report).toMatchObject({ state: 'failed', summary: `Worker ${f.binding(a.id)!.name} exited without a report.` })
    expect(f.binding(b.id)!.ended).toMatchObject({ verdict: 'task-failed', exitCode: 3 })
    expect(latestAssignment(f.get(b.id))!.report!.state).toBe('failed')
    expect(f.store.get(KV.hc.infra(a.id))).toBeUndefined()
    expect(f.relays.some(text => text.includes('worker_report'))).toBe(true)
  })

  it('fails an Assignment whose worker someone else killed', async () => {
    const f = floor()
    const t = await f.ticket('8')
    f.hc.terminal(f.binding(t.id)!.address!).end('killed', { signal: 15 })
    await f.settle()
    expect(f.binding(t.id)!.ended?.verdict).toBe('killed')
    expect(latestAssignment(f.get(t.id))!.report!.summary).toMatch(/killed/)
  })

  it('relaunches a cut worker after resumeDelaySeconds, on the infrastructure budget', async () => {
    const f = floor({ tunables: { resumeDelaySeconds: 60 } })
    const t = await f.ticket('9')
    const first = f.binding(t.id)!
    f.hc.terminal(first.address!).end('holder_lost')
    await f.settle()
    expect(f.binding(t.id, 1)!.ended?.verdict).toBe('cut')
    // The operator sees it in the log (the boot line counts such a worker as adopted before anyone looked).
    expect(f.infos.some(line => line.includes(t.id) && line.includes('was cut (holder_lost)') && line.includes('infrastructure budget'))).toBe(true)
    const ticket = f.get(t.id)
    expect(ticket.assignments[0]!.endedReason).toBe('hostRestarted')
    expect(ticket.assignments[1]!.state).toBe('pending')
    expect(runs(f)).toHaveLength(1)
    expect(f.store.get(KV.hc.infra(t.id))?.count).toBe(1)
    await f.advance(65_000)
    expect(runs(f)).toHaveLength(2)
    expect(f.binding(t.id, 2)!.name).toMatch(/-a2$/)
    expect(f.get(t.id).assignments.every(item => item.report?.state !== 'failed')).toBe(true)
  })

  it('settles a worker on a core whose id changed as lost', async () => {
    const f = floor({ tunables: { resumeDelaySeconds: 0 } })
    const t = await f.ticket('10')
    f.hc.restartCore({ wipe: true })
    f.executor.install()
    await f.advance(31_000)
    expect(f.binding(t.id, 1)!.ended?.verdict).toBe('lost')
    expect(f.get(t.id).assignments[0]!.endedReason).toBe('hostRestarted')
    // The relaunch runs on the new core.
    expect(f.binding(t.id, 2)).toMatchObject({ state: 'running', core: 'fake-core-2' })
  })

  it('settles a terminal still spawn_pending after uncertainWatchLimit looks as never-ran', async () => {
    const f = floor({ tunables: { uncertainWatchLimit: 3, resumeDelaySeconds: 3600 } })
    const t = await f.ticket('11')
    f.hc.end(f.binding(t.id)!.address!, 'spawn_pending')
    await f.advance(120_000)
    expect(f.binding(t.id, 1)!.ended?.verdict).toBe('never-ran')
    expect(f.get(t.id).assignments[0]!.endedReason).toBe('hostRestarted')
  })
})

describe('hc executor: CONWIP', () => {
  it('R1: a launch held by the floor cap stays queued for hours, never failing, and starts once a slot frees', async () => {
    const f = floor({ maxWorkers: 1 })
    const a = await f.ticket('20')
    const b = await f.ticket('21')
    expect(runs(f)).toHaveLength(1)
    await f.advance(6 * 3_600_000, 600_000)
    const held = latestAssignment(f.get(b.id))!
    expect(held.state).toBe('pending')
    expect(held.report).toBeUndefined()
    expect(f.effects.pending('launch', held.id)).toBe(true)
    expect(f.executor.conwip()).toMatchObject({ max: 1, used: 1, held: [{ assignment: held.id, axis: 'floor', subject: 'floor', cap: 1 }] })
    const error = f.store.db.prepare("SELECT attempts, error FROM effect WHERE kind = 'launch'").get() as { attempts: number }
    expect(error.attempts).toBe(0)
    await f.report(a.id, 'ready', 'done')
    await f.advance(10_000)
    expect(runs(f)).toHaveLength(2)
    expect(f.binding(b.id)!.state).toBe('running')
  })

  it('two launches of one recipe cannot take its last slot at once', async () => {
    const f = floor({ maxWorkers: 3, recipes: { agent: { ...AGENT, maxWorkers: 1 } } })
    const a = await f.ticket('22')
    const b = await f.ticket('23')
    await f.settle()
    expect(runs(f)).toHaveLength(1)
    expect(f.binding(a.id)!.state).toBe('running')
    expect(f.executor.conwip().held).toEqual([{ assignment: latestAssignment(f.get(b.id))!.id, axis: 'recipe', subject: 'agent', cap: 1 }])
  })

  it('held launches take a freed slot oldest first, even when a later one comes due first (the conwip drill)', async () => {
    const f = floor({ maxWorkers: 3, recipes: { agent: { ...AGENT, maxWorkers: 1 } }, tunables: { stopGraceSeconds: 0 } })
    const a = await f.ticket('30')
    const b = await f.ticket('31')
    await f.advance(3_000)
    const c = await f.ticket('32')
    // b's held launch retries at 5 s and comes due again at 10 s; c's comes due at 8 s, first after the slot frees.
    await f.advance(2_000)
    const [heldB, heldC] = [latestAssignment(f.get(b.id))!.id, latestAssignment(f.get(c.id))!.id]
    expect(f.executor.conwip().held.map(item => item.assignment)).toEqual([heldB, heldC])
    await f.report(a.id, 'ready', 'done')
    expect(f.binding(a.id)!.state).toBe('ended')
    await f.advance(3_000)
    expect(latestAssignment(f.get(c.id))!.state).toBe('pending')
    await f.advance(2_000)
    expect(f.binding(b.id)!.state).toBe('running')
    expect(latestAssignment(f.get(c.id))!.state).toBe('pending')
    expect(f.executor.conwip().held).toEqual([{ assignment: heldC, axis: 'recipe', subject: 'agent', cap: 1 }])
  })

  it('a held launch holds back no later launch that its cap does not bind', async () => {
    const f = floor({ maxWorkers: 3, recipes: { agent: { ...AGENT, maxWorkers: 1 }, other: { ...AGENT, argv: ['other-agent', '--print'] } } })
    await f.ticket('33')
    const b = await f.ticket('34')
    const c = await f.ticket('35', { meta: { recipe: 'other' } })
    expect(f.binding(c.id)!.state).toBe('running')
    expect(f.executor.conwip().held).toEqual([{ assignment: latestAssignment(f.get(b.id))!.id, axis: 'recipe', subject: 'agent', cap: 1 }])
  })

  it('R3: five infrastructure failures leave the agent budget untouched; the sixth records the Ticket failed', async () => {
    const f = floor({ tunables: { infraAttempts: 5 } })
    f.hc.failNext('run', { kind: 'spawn_failed', times: 5 })
    const t = await f.ticket('24')
    await f.advance(6 * 60_000, 5_000)
    expect(runs(f)).toHaveLength(6)
    expect(f.binding(t.id)!.state).toBe('running')
    expect(latestAssignment(f.get(t.id))!.report).toBeUndefined()
    expect(f.store.get(KV.hc.infra(t.id))?.count).toBe(5)

    const g = floor({ tunables: { infraAttempts: 5 } })
    g.hc.failNext('run', { kind: 'spawn_failed', times: 6 })
    const u = await g.ticket('25')
    await g.advance(6 * 60_000, 5_000)
    expect(runs(g)).toHaveLength(6)
    expect(latestAssignment(g.get(u.id))!.report).toMatchObject({ state: 'failed' })
    expect(latestAssignment(g.get(u.id))!.report!.summary).toMatch(/6 infrastructure failures in a row.*No worker failed its task/)
    expect(g.store.get(KV.hc.infra(u.id))).toBeUndefined()
  }, 60_000)

  it('R5: a workflow run waiting on its nodes holds no worker slot', async () => {
    const f = floor({ maxWorkers: 1 })
    f.store.set(KV.workflow.run('run-1'), { id: 'run-1', state: 'running' } as never)
    const node = await f.ticket('26', { meta: { kind: 'workflow-node', run: 'run-1', labels: { 'floor.run': 'run-1', 'floor.node': 'n1', 'floor.id': 'forged' } } })
    expect(f.binding(node.id)!.state).toBe('running')
    const labels = f.hc.peek(f.binding(node.id)!.address!).labels
    expect(labels).toMatchObject({ 'floor.run': 'run-1', 'floor.node': 'n1', [LABEL.id]: MASTER })
    expect(f.executor.conwip().used).toBe(1)
  })

  it("a person's retry takes one slot beyond the floor cap; other work stays held", async () => {
    const f = floor({ maxWorkers: 1 })
    const b = await f.ticket('27')
    f.hc.terminal(f.binding(b.id)!.address!).exit(1)
    await f.settle()
    expect(latestAssignment(f.get(b.id))!.report!.state).toBe('failed')
    const a = await f.ticket('28')
    expect(f.binding(a.id)!.state).toBe('running')
    f.engine.retryTicket(b.id)
    await f.advance(10_000)
    expect(f.binding(b.id, 2)!.state).toBe('running')
    const c = await f.ticket('29')
    await f.advance(10_000)
    expect(latestAssignment(f.get(c.id))!.state).toBe('pending')
    expect(f.executor.conwip().held[0]).toMatchObject({ axis: 'floor', cap: 1 })
  })

  it("a person's reroute moves a Ticket's next Assignments to another recipe (ticket.retry --recipe, ticket.handoff)", async () => {
    const f = floor({ recipes: { agent: AGENT, other: { ...AGENT, argv: ['other-agent', '--print'] } } })
    const t = await f.ticket('27r')
    expect(f.binding(t.id)!.recipe).toBe('agent')
    f.hc.terminal(f.binding(t.id)!.address!).exit(1)
    await f.settle()
    expect(latestAssignment(f.get(t.id))!.report!.state).toBe('failed')
    // As the control server does it: the reroute and the retry in one transaction.
    f.store.atomic(() => { f.executor.reroute(t.id, 'other'); f.engine.retryTicket(t.id) })
    await f.advance(10_000)
    const second = f.binding(t.id, 2)!
    expect(second).toMatchObject({ state: 'running', recipe: 'other' })
    expect(f.hc.peek(second.address!).labels[LABEL.recipe]).toBe('other')
    expect((runs(f).at(-1)!.args[0] as { argv: string[] }).argv.slice(0, 2)).toEqual(['other-agent', '--print'])
    // It stays moved: a later plain retry keeps the recipe the person chose.
    f.hc.terminal(second.address!).exit(1)
    await f.settle()
    f.engine.retryTicket(t.id)
    await f.advance(10_000)
    expect(f.binding(t.id, 3)).toMatchObject({ state: 'running', recipe: 'other' })
    expect(() => { f.executor.reroute(t.id, 'nope') }).toThrow(/no recipe nope/)
    expect(f.store.get(KV.hc.recipe(t.id))).toBe('other')
  })
})

describe('hc executor: adoption and the boot sweep', () => {
  it('adopts a terminal a launch with no answer started (name taken by its own Assignment)', async () => {
    const f = floor()
    f.hc.failNext('run', { kind: 'uncertain', applied: true })
    const t = await f.ticket('30')
    expect(f.binding(t.id)!.state).toBe('running')
    expect(f.hc.calls.filter(call => call.method === 'run')).toHaveLength(1)
    expect((await f.hc.list({ labels: { [LABEL.ticket]: t.id } }))).toHaveLength(1)
  })

  it('adopts on name_taken when the holder names this Assignment, and waits when it does not', async () => {
    const f = floor()
    // The first launch finds no core and waits; meanwhile an earlier try's terminal holds the name.
    f.hc.failNext('hello', { kind: 'no_core' })
    const t = await f.ticket('31', { name: 'adopt-me' })
    const assignment = latestAssignment(f.get(t.id))!
    const name = `fl-adopt-me-${t.id.slice(0, 12)}-a1`
    await f.hc.run({ argv: ['fake-agent'], cwd: '/', env: {}, name, labels: { [LABEL.id]: MASTER, [LABEL.assignment]: assignment.id, [LABEL.role]: 'worker' },
      outlive_parent: true, no_parent: true, no_notify: true })
    await f.advance(10_000)
    expect(f.binding(t.id)).toMatchObject({ state: 'running', address: 't1', name })

    const g = floor()
    g.hc.failNext('hello', { kind: 'no_core' })
    const u = await g.ticket('32', { name: 'taken' })
    await g.hc.run({ argv: ['other'], cwd: '/', env: {}, name: `fl-taken-${u.id.slice(0, 12)}-a1`, labels: {}, outlive_parent: true, no_parent: true, no_notify: true })
    await g.advance(10_000)
    expect(g.binding(u.id)!.state).toBe('launching')
    expect(latestAssignment(g.get(u.id))!.report).toBeUndefined()
  })

  it('kills and counts a template worker whose first message was never sent, as an infrastructure failure', async () => {
    const { FakeHc } = await import('@factory-floor/hc/fake')
    const hc = new FakeHc({ templates: [{ name: 'claude-tpl', description: 'claude', command: 'claude', firstMessage: { sent: false, reason: 'not ready' } }] })
    const f = floor({ hc, recipes: { agent: { ...AGENT, argv: undefined, template: 'claude-tpl' } } })
    const t = await f.ticket('33')
    expect((runs(f)[0]!.args[0] as { argv: string[] }).argv[0]).toBe('claude-tpl')
    expect(f.hc.calls.some(call => call.method === 'kill')).toBe(true)
    expect(f.store.get(KV.hc.infra(t.id))?.count).toBe(1)
    expect(latestAssignment(f.get(t.id))!.state).toBe('pending')
  })

  it('resumes after a restart: adopts the running worker, relaunches pending work after the delay, sweeps and cuts', async () => {
    const clock = { now: Date.parse('2026-11-26T01:00:00.000Z') }
    const f = floor({ clock, maxWorkers: 2, tunables: { resumeDelaySeconds: 120, stopGraceSeconds: 0 } })
    const running = await f.ticket('40')
    const done = await f.ticket('41')
    await f.report(done.id, 'ready', 'done')
    // The removal of the ended worker had not run when the floor stopped.
    f.store.set(KV.hc.binding(latestAssignment(f.get(done.id))!.id), { ...f.binding(done.id)!, removedAt: undefined } as never)
    const pending = await f.ticket('42')
    const third = await f.ticket('43')
    expect(latestAssignment(f.get(third.id))!.state).toBe('pending')
    // A running Assignment whose binding is gone (the binding row was lost).
    f.store.delete(KV.hc.binding(latestAssignment(f.get(pending.id))!.id))
    const { directory, hc } = f
    await f.stop()
    floors = floors.filter(item => item !== f)
    clock.now += 60_000
    const g = floor({ directory, hc, clock, maxWorkers: 2, tunables: { resumeDelaySeconds: 120, stopGraceSeconds: 0 } })
    expect(g.boot).toEqual([{ adopted: 1, relaunched: 1, cut: 1, swept: 1 }])
    await g.settle()
    expect(g.binding(running.id)!.state).toBe('running')
    // Work from before the start waits resumeDelaySeconds from the start.
    expect(latestAssignment(g.get(third.id))!.state).toBe('pending')
    await g.advance(125_000)
    expect(g.binding(third.id)!.state).toBe('running')
    expect(g.binding(done.id)!.removedAt).toBeDefined()
    // The worker of the binding that was lost is a stray: stopped.
    expect(g.hc.calls.some(call => call.method === 'kill')).toBe(true)
  })
})
