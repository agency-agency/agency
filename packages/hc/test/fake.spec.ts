import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  HC_END_REASONS,
  HC_PORT_METHODS,
  HcBlocked,
  HcFinished,
  HcLive,
  HcNameTaken,
  HcNoCore,
  HcNotFound,
  HcPortError,
  HcStatusMismatch,
  HcUncertain,
  HcUnavailable,
  isHcError,
} from '../src/index.ts'
import type { HcRunRequest, HcStreamItem } from '../src/index.ts'
import { FakeHc, HC_0_1_22_METHODS, reportingAgent } from '../src/fake.ts'

function request(name: string, extra: Partial<HcRunRequest> = {}): HcRunRequest {
  return {
    argv: ['agent', '--task'],
    cwd: '/work',
    env: {},
    labels: { 'floor.id': 'm1', 'floor.ticket': 'tk1' },
    name,
    outlive_parent: true,
    no_parent: true,
    no_notify: true,
    ...extra,
  }
}

async function collect(hc: FakeHc, filter = {}) {
  const items: HcStreamItem[] = []
  const sub = await hc.subscribe(filter, (item) => items.push(item))
  return { items, sub }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('FakeHc', () => {
  it('says hello like a 0.1.22 core and lists every method the port needs', async () => {
    const hc = new FakeHc({ coreId: 'c1' })
    const hello = await hc.hello()
    expect(hello).toMatchObject({ core: { id: 'c1' }, version: '0.1.22', generation: 1 })
    expect(hello.methods).toHaveLength(36)
    for (const method of Object.values(HC_PORT_METHODS)) expect(HC_0_1_22_METHODS).toContain(method)
  })

  it('runs a terminal: live record, labels kept, `created` event, addresses never reused', async () => {
    const hc = new FakeHc()
    const { items } = await collect(hc)
    const t = await hc.run(request('fl-a-a1'))
    expect(t).toMatchObject({ address: 't1', name: 'fl-a-a1', state: 'live', turn: 0, reported: false, status: null })
    expect(t.labels['floor.id']).toBe('m1')
    await hc.kill('t1')
    await hc.rm('t1')
    const again = await hc.run(request('fl-a-a1'))
    expect(again.address).toBe('t2')
    await hc.flush()
    expect(items.map((i) => i.type)).toEqual(['created', 'finished', 'removed', 'created'])
    expect(items.map((i) => ('seq' in i ? i.seq : 0))).toEqual([1, 2, 3, 4])
  })

  it('refuses bad and id-shaped names, and a name a live terminal holds (name_taken)', async () => {
    const hc = new FakeHc()
    await expect(hc.run(request('Bad Name'))).rejects.toMatchObject({ kind: 'invalid_params' })
    await expect(hc.run(request('t12'))).rejects.toMatchObject({ kind: 'invalid_params' })
    await expect(hc.run(request('x'.repeat(33)))).rejects.toMatchObject({ kind: 'invalid_params' })
    await hc.run(request('w1'))
    const error = await hc.run(request('w1')).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(HcNameTaken)
    expect(error).toMatchObject({ kind: 'name_taken', uncertain: false })
    await hc.kill('w1')
    await expect(hc.run(request('w1'))).resolves.toMatchObject({ address: 't2' })
  })

  it('a missing cwd is spawn_failed', async () => {
    const hc = new FakeHc({ cwdExists: (cwd) => cwd !== '/gone' })
    await expect(hc.run(request('w1', { cwd: '/gone' }))).rejects.toMatchObject({ kind: 'spawn_failed' })
  })

  it('status and turn changes: turn rises when the root record leaves working; status event precedes turn', async () => {
    const hc = new FakeHc({ now: () => 5 })
    hc.program('agent', reportingAgent())
    const { items } = await collect(hc)
    await hc.run(request('w1'))
    const t = hc.terminal('w1')
    expect(t.record).toMatchObject({ status: { state: 'idle', app: 'fake-agent' }, reported: true, turn: 0 })
    const sent = await hc.send('w1', 'do the thing', { if: 'idle' })
    expect(sent).toEqual({ turn: 0, started: true, status: 'idle' })
    expect(t.record).toMatchObject({ status: { state: 'done' }, turn: 1 })
    t.status('working', { progress: 40 })
    t.status('working', { id: 'task-1' })
    t.status('blocked', { kind: 'question', msg: 'proceed?' })
    expect(t.record).toMatchObject({ status: { state: 'blocked', kind: 'question', msg: 'proceed?' }, turn: 2 })
    expect(t.record.records).toEqual({ 'task-1': { state: 'working' } })
    t.status('clear', { id: 'task-1' })
    expect(t.record.records).toEqual({})
    await hc.flush()
    const kinds = items.map((i) => (i.type === 'turn' ? `turn:${i.data.turn}:${i.data.state}` : i.type))
    expect(kinds).toEqual([
      'created',
      'status',
      'status',
      'status',
      'turn:1:done',
      'status',
      'status',
      'status',
      'turn:2:blocked',
      'status',
    ])
  })

  it('a non-reporting program gives started null and wait treats it as working until exit', async () => {
    vi.useFakeTimers()
    const hc = new FakeHc()
    await hc.run(request('w1'))
    expect(await hc.send('w1', 'hi')).toEqual({ turn: 0, started: null, status: null })
    const check = hc.wait('w1', 30)
    await vi.advanceTimersByTimeAsync(30_000)
    await expect(check).resolves.toMatchObject({ ended: false, reason: 'timeout' })
    const done = hc.wait('w1', 30)
    hc.terminal('w1').exit(3)
    await expect(done).resolves.toMatchObject({ ended: true, reason: 'exit', exit_code: 3 })
  })

  it('wait ends when a reporting program stops working', async () => {
    const hc = new FakeHc()
    hc.program('agent', { start: (t) => t.status('working') })
    await hc.run(request('w1'))
    const waiting = hc.wait('w1', 60)
    hc.terminal('w1').status('done')
    await expect(waiting).resolves.toMatchObject({ ended: true, reason: 'status', status: 'done', turn: 1 })
    await expect(hc.wait('w1', 60)).resolves.toMatchObject({ ended: true, reason: 'status' })
  })

  it('a blocked send is refused and types nothing; force types; `if` still holds under force', async () => {
    const hc = new FakeHc()
    hc.program('agent', reportingAgent({ reply: (t) => t.status('blocked', { kind: 'permission' }) }))
    await hc.run(request('w1'))
    await hc.send('w1', 'start')
    expect(hc.peek('w1').status).toMatchObject({ state: 'blocked', kind: 'permission' })
    const before = await hc.read('w1')
    const blocked = await hc.send('w1', 'yes').catch((e: unknown) => e)
    expect(blocked).toBeInstanceOf(HcBlocked)
    expect(blocked).toMatchObject({ kind: 'blocked', uncertain: false, method: 'terminal.send' })
    expect((blocked as HcBlocked).hint).toContain('read its screen')
    expect(await hc.read('w1')).toBe(before)
    await expect(hc.send('w1', 'yes', { force: true, if: 'idle' })).rejects.toBeInstanceOf(HcStatusMismatch)
    await expect(hc.send('w1', 'yes', { force: true })).resolves.toMatchObject({ status: 'blocked' })
  })

  it('status_mismatch when `if` does not hold', async () => {
    const hc = new FakeHc()
    hc.program('agent', reportingAgent())
    await hc.run(request('w1'))
    await hc.send('w1', 'one')
    const error = await hc.send('w1', 'two', { if: 'idle' }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(HcStatusMismatch)
    expect((error as HcStatusMismatch).message).toBe('t1 is done, not idle')
    await expect(hc.send('w1', 'two', { if: 'working' })).rejects.toMatchObject({ kind: 'status_mismatch' })
  })

  it('send with wait returns how the turn ended', async () => {
    const hc = new FakeHc()
    hc.program('agent', reportingAgent())
    await hc.run(request('w1'))
    const r = await hc.send('w1', 'go', { if: 'idle', wait: true })
    expect(r.wait).toMatchObject({ ended: true, reason: 'status', status: 'done', turn: 1 })
  })

  it.each(HC_END_REASONS.filter((r) => r !== 'spawn_pending'))('every finished reason: %s', async (reason) => {
    const hc = new FakeHc()
    hc.program('agent', { start: (t) => t.status('working') })
    const { items } = await collect(hc)
    await hc.run(request('w1'))
    hc.terminal('w1').end(reason, { exit_code: reason === 'exited' ? 0 : null, signal: reason === 'killed' ? 9 : null })
    const t = hc.peek('w1')
    expect(t).toMatchObject({ state: 'finished', reason, status: null, pid: null, turn: 1 })
    await hc.flush()
    expect(items.slice(-3).map((i) => i.type)).toEqual(['status', 'turn', 'finished'])
    expect(items.at(-1)).toMatchObject({ type: 'finished', data: { reason } })
    await expect(hc.send('w1', 'x')).rejects.toBeInstanceOf(HcFinished)
  })

  it('spawn_pending stays live; a kept terminal that loses its program gets `lost` and stays live', async () => {
    const hc = new FakeHc()
    const { items } = await collect(hc)
    await hc.run(request('w1'))
    hc.terminal('w1').end('spawn_pending')
    expect(hc.peek('w1')).toMatchObject({ state: 'live', reason: 'spawn_pending' })
    hc.terminal('w1').lose('holder_lost')
    expect(hc.peek('w1')).toMatchObject({ state: 'live', reason: 'holder_lost', pid: null })
    await hc.flush()
    expect(items.at(-1)).toMatchObject({ type: 'lost', data: { reason: 'holder_lost', finished_ms: null } })
  })

  it('kill ends with reason killed (SIGHUP); rm of a live terminal is HcLive; get of a removed one is undefined', async () => {
    const hc = new FakeHc()
    await hc.run(request('w1'))
    await expect(hc.rm('w1')).rejects.toBeInstanceOf(HcLive)
    await expect(hc.kill('w1')).resolves.toMatchObject({ state: 'finished', reason: 'killed', signal: 1, exit_code: null })
    await hc.rm('t1')
    await expect(hc.get('t1')).resolves.toBeUndefined()
    await expect(hc.send('t1', 'x')).rejects.toBeInstanceOf(HcNotFound)
  })

  it('a template launch whose first message was not sent: first_message.sent = false, nothing typed', async () => {
    const hc = new FakeHc({
      templates: [
        { name: 'claude-t', description: 'Claude', command: 'claude', firstMessage: { sent: false, reason: 'not ready in 60 s' } },
        { name: 'ready-t', description: 'ok', command: 'agent' },
      ],
    })
    const inputs: string[] = []
    hc.program(() => true, { start: (t) => t.status('idle'), input: (_t, text) => inputs.push(text) })
    const stuck = await hc.run(request('w1', { argv: ['claude-t', 'the brief'] }))
    expect(stuck).toMatchObject({ template: 'claude-t', first_message: { sent: false, reason: 'not ready in 60 s' } })
    expect(inputs).toEqual([])
    const ok = await hc.run(request('w2', { argv: ['ready-t', 'the brief'] }))
    expect(ok.first_message).toMatchObject({ sent: true, turn: 0 })
    expect(inputs).toEqual(['the brief'])
    expect(await hc.templates()).toEqual([
      { name: 'claude-t', description: 'Claude', command: 'claude', error: null },
      { name: 'ready-t', description: 'ok', command: 'agent', error: null },
    ])
  })

  it('list filters by labels (AND) and hides finished terminals unless all', async () => {
    const hc = new FakeHc()
    await hc.run(request('w1'))
    await hc.run(request('w2', { labels: { 'floor.id': 'm2' } }))
    await hc.run(request('w3'))
    await hc.kill('w3')
    expect((await hc.list({ labels: { 'floor.id': 'm1' } })).map((t) => t.name)).toEqual(['w1'])
    expect((await hc.list({ labels: { 'floor.id': 'm1' }, all: true })).map((t) => t.name)).toEqual(['w1', 'w3'])
    expect(await hc.list({ labels: { 'floor.id': 'm1', 'floor.ticket': 'nope' } })).toEqual([])
  })

  it('label changes: a terminal entering a filtered view carries `record`; one leaving still gets the event', async () => {
    const hc = new FakeHc()
    await hc.run(request('w1', { labels: {} }))
    const { items, sub } = await collect(hc, { labels: { 'floor.id': 'm1' } })
    expect(sub.terminals).toEqual([])
    await hc.label('w1', { 'floor.id': 'm1' })
    await hc.label('w1', { 'floor.id': '' })
    await hc.label('w1', { other: 'x' })
    await hc.flush()
    expect(items).toHaveLength(2)
    expect(items[0]).toMatchObject({ type: 'labels', data: { labels: { 'floor.id': 'm1' }, record: { address: 't1' } } })
    expect(items[1]).toMatchObject({ type: 'labels', data: { labels: {} } })
    expect(JSON.stringify(items[1])).not.toContain('record')
    await expect(hc.label('w1', { 'a=b': 'x' })).rejects.toMatchObject({ kind: 'invalid_params' })
  })

  it('event stream with missed: a stalled subscriber gets one snapshot instead of the backlog', async () => {
    const hc = new FakeHc()
    hc.program('agent', reportingAgent())
    const { items, sub } = await collect(hc, { labels: { 'floor.id': 'm1' } })
    expect(sub.seq).toBe(0)
    await hc.run(request('w1'))
    await hc.flush()
    const seen = items.length
    hc.stallEvents()
    await hc.send('w1', 'go')
    await hc.run(request('w2'))
    hc.releaseEvents()
    await hc.flush()
    const after = items.slice(seen)
    expect(after).toHaveLength(1)
    const missed = after[0]!
    expect(missed.type).toBe('missed')
    if (missed.type !== 'missed') throw new Error('expected missed')
    expect(missed.terminals.map((t) => t.name)).toEqual(['w1', 'w2'])
    expect(missed.terminals[0]).toMatchObject({ turn: 1, status: { state: 'done' } })
    hc.terminal('w2').status('working')
    hc.heartbeat()
    await hc.flush()
    expect(items.at(-2)).toMatchObject({ type: 'status', seq: missed.seq + 1 })
    expect(items.at(-1)).toEqual({ type: 'heartbeat', seq: missed.seq + 1 })
  })

  it('a dropped connection: streams close, waits fail, calls are no_core until reconnect', async () => {
    const hc = new FakeHc()
    await hc.run(request('w1'))
    const { items } = await collect(hc)
    const waiting = hc.wait('w1', 60)
    hc.disconnect('socket reset')
    await expect(waiting).rejects.toBeInstanceOf(HcUnavailable)
    const error = await hc.get('w1').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(HcNoCore)
    expect(error).toMatchObject({ kind: 'no_core', method: 'terminal.get' })
    await hc.flush()
    expect(items).toEqual([{ type: 'closed', why: 'socket reset' }])
    hc.terminal('w1').exit(0)
    await hc.flush()
    expect(items).toHaveLength(1)
    hc.reconnect()
    await expect(hc.get('w1')).resolves.toMatchObject({ state: 'finished' })
  })

  it('a core id change (state wiped): new id, no terminals, addresses restart, seq restarts', async () => {
    const hc = new FakeHc({ coreId: 'core-a' })
    await hc.run(request('w1'))
    await hc.run(request('w2'))
    const { items } = await collect(hc)
    hc.restartCore()
    await hc.flush()
    expect(items).toEqual([{ type: 'closed', why: 'the core restarted with its state wiped' }])
    const hello = await hc.hello()
    expect(hello.core.id).not.toBe('core-a')
    await expect(hc.get('t1')).resolves.toBeUndefined()
    const fresh = await collect(hc)
    expect(fresh.sub).toMatchObject({ seq: 0, terminals: [] })
    await expect(hc.run(request('w9'))).resolves.toMatchObject({ address: 't1' })
  })

  it('a planned restart keeps programs and the core id', async () => {
    const hc = new FakeHc({ coreId: 'core-a' })
    await hc.run(request('w1'))
    hc.restartCore({ wipe: false })
    expect((await hc.hello()).core.id).toBe('core-a')
    const { sub } = await collect(hc)
    expect(sub.seq).toBe(0)
    expect(sub.terminals.map((t) => t.address)).toEqual(['t1'])
  })

  it('stopCore: live programs end with server_stop before the streams close', async () => {
    const hc = new FakeHc()
    await hc.run(request('w1'))
    const { items } = await collect(hc)
    hc.stopCore()
    await hc.flush()
    expect(items.map((i) => i.type)).toEqual(['finished', 'closed'])
    expect(items[0]).toMatchObject({ data: { reason: 'server_stop' } })
    await expect(hc.list({})).rejects.toBeInstanceOf(HcNoCore)
  })

  it('injected failures: a definite kind fails before any effect; uncertain carries the call out then loses the answer', async () => {
    const hc = new FakeHc()
    hc.program('agent', reportingAgent())
    hc.failNext('run', { kind: 'unavailable', message: 'holder busy' })
    await expect(hc.run(request('w1'))).rejects.toMatchObject({ kind: 'unavailable', message: 'holder busy' })
    expect(await hc.list({ all: true })).toEqual([])
    await hc.run(request('w1'))
    hc.failNext('send', 'uncertain')
    const lost = await hc.send('w1', 'go').catch((e: unknown) => e)
    expect(lost).toBeInstanceOf(HcUncertain)
    expect(lost).toMatchObject({ kind: 'uncertain', uncertain: true })
    expect(hc.peek('w1').turn).toBe(1)
    expect(hc.sends('w1')).toHaveLength(1)
    hc.failNext('send', { kind: 'cancelled', when: (args) => args[1] === 'only-this' })
    await expect(hc.send('w1', 'other')).resolves.toBeDefined()
    const odd = await hc.send('w1', 'only-this').catch((e: unknown) => e)
    expect(odd).toBeInstanceOf(HcPortError)
    expect(isHcError(odd, 'cancelled')).toBe(true)
  })

  it('subscriptions filter by terminal; close stops delivery; returned records are copies', async () => {
    const hc = new FakeHc()
    await hc.run(request('w1'))
    await hc.run(request('w2'))
    const { items, sub } = await collect(hc, { terminal: 'w2' })
    expect(sub.terminals.map((t) => t.name)).toEqual(['w2'])
    hc.terminal('w1').status('idle')
    hc.terminal('w2').status('idle')
    await hc.flush()
    expect(items.map((i) => ('terminal' in i ? i.terminal : ''))).toEqual(['t2'])
    sub.close()
    hc.terminal('w2').status('working')
    await hc.flush()
    expect(items).toHaveLength(1)
    const copy = await hc.get('w1')
    copy!.labels.x = 'mutated'
    expect(hc.peek('w1').labels.x).toBeUndefined()
    await expect(hc.subscribe({ terminal: 'nope' }, () => {})).rejects.toBeInstanceOf(HcNotFound)
  })

  it('read returns the last lines typed and printed; names resolve to the live terminal first', async () => {
    const hc = new FakeHc()
    await hc.run(request('w1'))
    hc.terminal('w1').print('line one\nline two')
    await hc.send('w1', 'typed')
    expect(await hc.read('w1', 2)).toBe('line two\ntyped')
    await hc.kill('w1')
    await hc.run(request('w1'))
    expect((await hc.get('w1'))?.address).toBe('t2')
    expect(hc.calls.filter((c) => c.method === 'run')).toHaveLength(2)
  })
})
