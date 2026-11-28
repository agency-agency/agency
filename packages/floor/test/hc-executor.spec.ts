// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), tests/dshd-executor.spec.ts
// Changed: the spec pattern (a real Store and Engine, a fake worker runtime, the test deciding each candidate) over FakeHc and the hc
// executor: report-based ending, guarded delivery and its ownership check, no count of workers (rules R3 and R5),
// name_taken adoption, a core id change and the boot sweep.
import { existsSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { canRetry, latestAssignment } from '@factory-floor/core'
import { LABEL } from '@factory-floor/hc'
import { reportingAgent } from '@factory-floor/hc/fake'
import { KV } from '@factory-floor/store'
import { workerName } from '../src/executor/names.ts'
import { AGENT, MASTER, hcFloor, type HcFloor } from './hc-harness.ts'

/** What the one writer, @agency/atomic-write, was asked to write. */
const written = vi.hoisted(() => ({ calls: [] as { path: string; mode: number }[] }))
vi.mock('@agency/atomic-write', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@agency/atomic-write')>()
  return {
    ...actual,
    writeFileAtomic: (async (...args: Parameters<typeof actual.writeFileAtomic>) => {
      written.calls.push({ path: args[0], mode: args[2].mode })
      return actual.writeFileAtomic(...args)
    }) as typeof actual.writeFileAtomic,
  }
})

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
    const brief = request!.argv[2]!
    expect(brief).toContain(`Ticket ${ticket.id} (attempt 1)`)
    expect(brief).toContain(`Work in ${f.get(ticket.id).execution!.directory}`)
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
    expect(written.calls).toContainEqual({ path: request.argv[4], mode: 0o600 })
    expect(statSync(request.argv[4]!).mode & 0o777).toBe(0o600)
    expect(readFileSync(request.argv[4]!, 'utf8')).toContain(`Ticket ${ticket.id} (attempt 1)`)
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

  it('records what a blocked terminal asks on the binding and clears it when the worker moves on', async () => {
    const f = floor()
    const ticket = await f.ticket('4')
    const { address } = f.binding(ticket.id)!
    f.hc.terminal(address!).status('blocked', { kind: 'permission', msg: 'Bash: git push origin main' })
    await f.settle()
    expect(f.binding(ticket.id)).toMatchObject({ lastStatus: 'blocked', lastAsk: { kind: 'permission', msg: 'Bash: git push origin main' } })
    f.hc.terminal(address!).status('working')
    await f.settle()
    expect(f.binding(ticket.id)!.lastAsk).toBeUndefined()
    // Blocked with neither a kind nor a message: nothing to show, so no ask is recorded.
    f.hc.terminal(address!).status('blocked')
    await f.settle()
    expect(f.binding(ticket.id)).toMatchObject({ lastStatus: 'blocked' })
    expect(f.binding(ticket.id)!.lastAsk).toBeUndefined()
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

  it('types nothing into a terminal that is no longer the Assignment\'s: a reused address, another worker\'s labels', async () => {
    const f = floor()
    const ticket = await f.ticket('5o')
    const { address } = f.binding(ticket.id)!
    // The stream stalls, so only the send's own look can notice. hc hands an address out again after a core restart; here
    // another floor's terminal answers at this worker's address.
    f.hc.stallEvents()
    await f.hc.label(address!, { [LABEL.assignment]: 'someone-else', [LABEL.id]: 'another-floor' })
    const failed = vi.spyOn(f.engine, 'deliveryFailed')
    f.engine.note(ticket.id, 'this was meant for the worker that held the address before')
    await f.settle()
    expect(f.hc.sends(address!)).toHaveLength(0)
    expect(failed).toHaveBeenCalledWith(ticket.id, expect.any(String), expect.stringMatching(/no longer this assignment's.*nothing was typed/))
  })

  it('types nothing into an address the core of a restart no longer knows', async () => {
    const f = floor()
    const ticket = await f.ticket('5p')
    const { address } = f.binding(ticket.id)!
    f.hc.stallEvents()
    f.hc.restartCore()
    // The new core's first terminal takes the first address again.
    await f.hc.run({ argv: ['stranger'], cwd: f.directory, env: {}, labels: { [LABEL.id]: MASTER }, name: 'stranger', outlive_parent: true, no_parent: true, no_notify: true })
    const failed = vi.spyOn(f.engine, 'deliveryFailed')
    f.engine.note(ticket.id, 'one more thing')
    await f.settle()
    expect(f.hc.sends(address!)).toHaveLength(0)
    expect(failed).toHaveBeenCalledWith(ticket.id, expect.any(String), expect.stringMatching(/no longer this assignment's/))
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
  })

  it('keeps a ready report on a Ticket that follows its open PR when the worker then exits: no failure, the Ticket stays open', async () => {
    const f = floor()
    const t = await f.ticket('9')
    f.engine.bindThread(t.id, { source: 'github', id: '5' }, true)
    await f.report(t.id, 'ready', 'Opened PR 5.')
    expect(f.get(t.id).ended).toBeUndefined()
    f.hc.terminal(f.binding(t.id)!.address!).exit(0)
    await f.settle()
    expect(f.binding(t.id)!.ended?.verdict).toBe('completed')
    expect(latestAssignment(f.get(t.id))!.report).toMatchObject({ state: 'ready', summary: 'Opened PR 5.' })
    expect(f.get(t.id).ended).toBeUndefined()
    expect(f.get(t.id).assignments.some(item => item.report?.summary.includes('exited without a report'))).toBe(false)
    // A person's message meanwhile reaches no worker: the Ticket shows the failed delivery, and a retry starts a new worker.
    f.engine.note(t.id, 'one more thing')
    await f.settle()
    expect(f.get(t.id).delivery?.error).toMatch(/has ended \(completed\)/)
    expect(canRetry(f.get(t.id))).toBe(true)
    // The merge the Source observes ends the Ticket with the worker's own report, and the ended worker's terminal goes.
    f.engine.threadClosed({ source: 'github', id: '5' }, 'merged', new Date(f.clock.now + 1000).toISOString())
    expect(f.get(t.id).ended).toMatchObject({ outcome: 'merged' })
    await f.settle()
    expect(f.binding(t.id)!.removedAt).toBeDefined()
  })

  it('fails a ready report on a Ticket that follows its open PR when an Input reached the worker after it, and it then exits', async () => {
    const f = floor()
    const t = await f.ticket('9b')
    f.engine.bindThread(t.id, { source: 'github', id: '6' }, true)
    await f.report(t.id, 'ready', 'Opened PR 6.')
    f.clock.now += 1000
    f.engine.note(t.id, 'also fix the typo')
    await f.settle()
    expect(latestAssignment(f.get(t.id))!.deliveredAt).toBeDefined()
    f.hc.terminal(f.binding(t.id)!.address!).exit(0)
    await f.settle()
    expect(latestAssignment(f.get(t.id))!.report).toMatchObject({ state: 'failed', summary: `Worker ${f.binding(t.id)!.name} exited without a report.` })
    expect(f.get(t.id).ended).toBeUndefined()
  })

  it('keeps a blocked, a failed and a waiting report with a question when the worker then exits: each is its last word to a person', async () => {
    const f = floor()
    const blocked = await f.ticket('9c')
    const failed = await f.ticket('9d')
    const asking = await f.ticket('9e')
    await f.report(blocked.id, 'blocked', 'Needs the deploy key.')
    await f.report(failed.id, 'failed', 'The migration cannot run on this schema.')
    await f.report(asking.id, 'waiting', 'Two ways to go.', { question: 'Rename the table or add a view?' })
    for (const t of [blocked, failed, asking]) f.hc.terminal(f.binding(t.id)!.address!).exit(0)
    await f.settle()
    expect(latestAssignment(f.get(blocked.id))!.report).toMatchObject({ state: 'blocked', summary: 'Needs the deploy key.' })
    expect(latestAssignment(f.get(failed.id))!.report).toMatchObject({ state: 'failed', summary: 'The migration cannot run on this schema.' })
    expect(latestAssignment(f.get(asking.id))!.report).toMatchObject({ state: 'waiting', summary: 'Two ways to go.' })
    expect(f.get(asking.id).attention?.question).toBe('Rename the table or add a view?')
    for (const t of [blocked, failed, asking]) {
      expect(f.binding(t.id)!.ended?.verdict).toBe('completed')
      expect(f.get(t.id).ended).toBeUndefined()
    }
  })

  it('fails a waiting report with a question when an Input reached the worker after it, and it then exits', async () => {
    const f = floor()
    const t = await f.ticket('9f')
    await f.report(t.id, 'waiting', 'Two ways to go.', { question: 'Rename the table or add a view?' })
    f.clock.now += 1000
    f.engine.note(t.id, 'the table is shared')
    await f.settle()
    expect(latestAssignment(f.get(t.id))!.deliveredAt).toBeDefined()
    f.hc.terminal(f.binding(t.id)!.address!).exit(0)
    await f.settle()
    expect(latestAssignment(f.get(t.id))!.report).toMatchObject({ state: 'failed', summary: `Worker ${f.binding(t.id)!.name} exited without a report.` })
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

describe('hc executor: no count of workers', () => {
  it('launches every admitted Ticket, however many: twenty workers where the old ceiling was 16 and its default 3', async () => {
    const f = floor()
    const tickets = []
    for (let n = 0; n < 20; n++) tickets.push(await f.ticket(`cap${n}`))
    expect(runs(f)).toHaveLength(20)
    for (const ticket of tickets) expect(f.binding(ticket.id)!.state).toBe('running')
    expect(f.executor.workers()).toMatchObject({ running: 20, held: [] })
    expect(f.executor.workers().wip).toEqual([{ recipe: 'agent', count: 20 }])
  })

  it('a launch waits only while hc is unreachable, says why, never fails, and starts once hc is back', async () => {
    const f = floor()
    f.hc.disconnect('the core is down')
    const t = await f.ticket('hold1')
    await f.advance(6 * 3_600_000, 600_000)
    const held = latestAssignment(f.get(t.id))!
    expect(held.state).toBe('pending')
    expect(held.report).toBeUndefined()
    expect(f.effects.pending('launch', held.id)).toBe(true)
    expect(f.executor.workers().held).toEqual([{ assignment: held.id, ticket: t.id, reason: expect.stringMatching(/^hc is not reachable: .*the core is down/) }])
    expect(f.executor.workers().running).toBe(0)
    const row = f.store.db.prepare("SELECT attempts FROM effect WHERE kind = 'launch'").get() as { attempts: number }
    expect(row.attempts).toBe(0)
    f.hc.reconnect()
    await f.advance(10 * 60_000, 60_000)
    expect(f.binding(t.id)!.state).toBe('running')
    expect(f.executor.workers().held).toEqual([])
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

  it('R5: a workflow run waiting on its nodes is no worker; its node is', async () => {
    const f = floor()
    f.store.set(KV.workflow.run('run-1'), { id: 'run-1', state: 'running' } as never)
    const node = await f.ticket('26', { meta: { kind: 'workflow-node', run: 'run-1', labels: { 'floor.run': 'run-1', 'floor.node': 'n1', 'floor.id': 'forged' } } })
    expect(f.binding(node.id)!.state).toBe('running')
    const labels = f.hc.peek(f.binding(node.id)!.address!).labels
    expect(labels).toMatchObject({ 'floor.run': 'run-1', 'floor.node': 'n1', [LABEL.id]: MASTER })
    expect(f.executor.workers().running).toBe(1)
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

  it('briefs a worker with the directory its terminal starts in, after a reroute to a recipe with a cwd of its own', async () => {
    const f = floor({ recipes: { agent: AGENT, elsewhere: { ...AGENT, argv: ['other-agent', '--print'], cwd: tmpdir() } } })
    const t = await f.ticket('27c')
    f.hc.terminal(f.binding(t.id)!.address!).exit(1)
    await f.settle()
    f.store.atomic(() => { f.executor.reroute(t.id, 'elsewhere'); f.engine.retryTicket(t.id) })
    await f.advance(10_000)
    // The Ticket's own directory stays where its accept put it; the rerouted worker starts in its recipe's cwd and is told so.
    expect(f.get(t.id).execution!.directory).not.toBe(tmpdir())
    const request = runs(f).at(-1)!.args[0] as { argv: string[]; cwd: string }
    expect(request.cwd).toBe(tmpdir())
    expect(request.argv.at(-1)).toContain(`- Work in ${tmpdir()}, the directory you were started in.`)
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

  it('does not remove a template worker still ending after its kill: hc refuses a live terminal, so the floor says it and leaves it', async () => {
    const { FakeHc } = await import('@factory-floor/hc/fake')
    const hc = new FakeHc({ templates: [{ name: 'claude-tpl', description: 'claude', command: 'claude', firstMessage: { sent: false, reason: 'not ready' } }] })
    const kill = hc.kill.bind(hc)
    // `terminal.kill` answered before the program ended: the terminal it reports is still live.
    vi.spyOn(hc, 'kill').mockImplementation(async address => ({ ...await kill(address), state: 'live' }))
    const f = floor({ hc, recipes: { agent: { ...AGENT, argv: undefined, template: 'claude-tpl' } } })
    const t = await f.ticket('34')
    expect(f.hc.calls.some(call => call.method === 'rm')).toBe(false)
    expect(f.warnings.join('\n')).toContain('still ending after its kill')
    expect(f.store.get(KV.hc.infra(t.id))?.count).toBe(1)
  })

  it('says nothing when the template worker it clears is gone from hc before its removal: that is what a removal wants', async () => {
    const { FakeHc } = await import('@factory-floor/hc/fake')
    const hc = new FakeHc({ templates: [{ name: 'claude-tpl', description: 'claude', command: 'claude', firstMessage: { sent: false, reason: 'not ready' } }] })
    hc.failNext('rm', { kind: 'not_found' })
    const f = floor({ hc, recipes: { agent: { ...AGENT, argv: undefined, template: 'claude-tpl' } } })
    const t = await f.ticket('35')
    expect(f.hc.calls.some(call => call.method === 'rm')).toBe(true)
    expect(f.warnings.join('\n')).not.toContain('could not clear')
    expect(f.store.get(KV.hc.infra(t.id))?.count).toBe(1)
  })

  it('resumes after a restart: adopts the running worker, relaunches pending work after the delay, sweeps and cuts', async () => {
    const clock = { now: Date.parse('2026-11-26T01:00:00.000Z') }
    const f = floor({ clock, tunables: { resumeDelaySeconds: 120, stopGraceSeconds: 0 } })
    const { hc } = f
    const running = await f.ticket('40')
    const done = await f.ticket('41')
    await f.report(done.id, 'ready', 'done')
    // The removal of the ended worker had not run when the floor stopped.
    f.store.set(KV.hc.binding(latestAssignment(f.get(done.id))!.id), { ...f.binding(done.id)!, removedAt: undefined } as never)
    const pending = await f.ticket('42')
    // hc is down while this Ticket is accepted, so its launch waits.
    hc.disconnect()
    const third = await f.ticket('43')
    expect(latestAssignment(f.get(third.id))!.state).toBe('pending')
    // A running Assignment whose binding is gone (the binding row was lost).
    f.store.delete(KV.hc.binding(latestAssignment(f.get(pending.id))!.id))
    const { directory } = f
    await f.stop()
    floors = floors.filter(item => item !== f)
    hc.reconnect()
    clock.now += 60_000
    const g = floor({ directory, hc, clock, tunables: { resumeDelaySeconds: 120, stopGraceSeconds: 0 } })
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
