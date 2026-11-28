// The relay frames (F31): the feed's numbering, what a worker's row says, and `events.watch {frames: 'relay'}` on a real
// socket over the F5 fixture floor and FakeHc. Every frame a watcher gets goes through `reader`, which applies the rules
// Imagine's session catalogue holds a relay to (re-expressed from its `receiveCatalogue`; see `src/relay.ts`).
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Ticket } from '@factory-floor/core'
import type { HcTerminal } from '@factory-floor/hc'
import type { HcBinding } from '@factory-floor/store'
import { KV } from '@factory-floor/store'
import type { WorkerView } from '@factory-floor/floor/runtime-types'
import { RELAY_STATUSES, RelayFeed, newEpoch, relayText, sessionIdOf, type RelayFacts, type RelayFrame, type RelayRow } from '../src/index.ts'
import { ControlError } from '@agency/rpc'
import { relayFacts, relaySubjects, RELAY_KEEP_ENDED_MS } from '../src/handlers/relay.ts'
import { controlFloor, type ControlFixture } from './floor.ts'

let fx: ControlFixture | undefined
afterEach(async () => {
  await fx?.close()
  fx = undefined
})

const ID = /^[\w-]{1,128}$/
const natural = (value: unknown): boolean => Number.isSafeInteger(value) && (value as number) >= 0

interface ReaderState { epoch?: string; seq: number; rows: Record<string, RelayRow> }
/** The reader's rules: a frame that breaks one throws, as it does in the reader (which then asks for a fresh snapshot). */
function reader(before: ReaderState, frame: RelayFrame): ReaderState {
  if (frame.version !== 1 || !ID.test(frame.epoch) || !natural(frame.seq)) throw new Error(`bad frame head ${JSON.stringify(frame)}`)
  const checkRow = (row: RelayRow) => {
    if (!ID.test(row.sessionId) || !RELAY_STATUSES.includes(row.status) || typeof row.title !== 'string' || row.title.length > 512) throw new Error(`bad row ${JSON.stringify(row)}`)
    for (const key of ['revision', 'attentionRevision', 'pendingApprovals', 'pendingQuestions', 'updatedAt'] as const) if (!natural(row[key])) throw new Error(`bad ${key}`)
    if (row.attentionRevision > row.revision) throw new Error('attentionRevision past revision')
  }
  if (frame.type === 'snapshot') {
    if (frame.epoch === before.epoch && frame.seq < before.seq) throw new Error('stale snapshot')
    for (const [id, row] of Object.entries(frame.sessions)) {
      checkRow(row)
      if (row.sessionId !== id || row.revision > frame.seq) throw new Error(`mismatched row ${id}`)
    }
    return { epoch: frame.epoch, seq: frame.seq, rows: { ...frame.sessions } }
  }
  if (frame.epoch !== before.epoch || frame.seq !== before.seq + 1) throw new Error(`gap: ${before.epoch}/${before.seq} then ${frame.epoch}/${frame.seq}`)
  if (frame.type === 'upsert') {
    checkRow(frame.session)
    if (frame.session.revision !== frame.seq) throw new Error('upsert revision is not its seq')
    return { ...before, seq: frame.seq, rows: { ...before.rows, [frame.session.sessionId]: frame.session } }
  }
  if (!ID.test(frame.sessionId)) throw new Error('bad remove')
  const rows = { ...before.rows }
  delete rows[frame.sessionId]
  return { ...before, seq: frame.seq, rows }
}
const fold = (frames: readonly RelayFrame[]): ReaderState => frames.reduce(reader, { seq: -1, rows: {} })

const facts = (sessionId: string, extra: Partial<RelayFacts> = {}): RelayFacts => ({ sessionId, title: sessionId, status: 'working',
  pendingApprovals: 0, pendingQuestions: 0, worker: sessionId, role: 'worker', state: 'running', recipe: 'fake', harness: 'fake', why: [], ...extra })

describe('RelayFeed', () => {
  it('numbers changes from one epoch: an upsert per new or changed row, a remove per gone one, each the next seq', () => {
    let clock = 1000
    const feed = new RelayFeed({ epoch: 'e-1', now: () => clock })
    expect(feed.snapshot()).toEqual({ version: 1, type: 'snapshot', epoch: 'e-1', seq: 0, sessions: {} })
    const first = feed.update([facts('a'), facts('b', { status: 'idle' })])
    expect(first.map(frame => [frame.type, frame.seq])).toEqual([['upsert', 1], ['upsert', 2]])
    expect(feed.update([facts('a'), facts('b', { status: 'idle' })])).toEqual([])
    clock = 2000
    // A title change is a new revision; the attention revision (the reader's "new" badge) stays.
    const [renamed] = feed.update([facts('a', { title: 'Renamed' }), facts('b', { status: 'idle' })])
    expect(renamed).toMatchObject({ type: 'upsert', seq: 3, session: { sessionId: 'a', title: 'Renamed', revision: 3, attentionRevision: 1, updatedAt: 2000 } })
    const [asked] = feed.update([facts('a', { title: 'Renamed', status: 'needs-answer', pendingQuestions: 1 }), facts('b', { status: 'idle' })])
    expect(asked).toMatchObject({ seq: 4, session: { revision: 4, attentionRevision: 4 } })
    const [gone] = feed.update([facts('a', { title: 'Renamed', status: 'needs-answer', pendingQuestions: 1 })])
    expect(gone).toEqual({ version: 1, type: 'remove', epoch: 'e-1', seq: 5, sessionId: 'b' })
    expect(feed.seq).toBe(5)
    const snapshot = feed.snapshot()
    expect(Object.keys(snapshot.sessions)).toEqual(['a'])
    // From the empty start, from a snapshot taken midway, and from the last snapshot: the reader accepts every frame.
    expect(fold([new RelayFeed({ epoch: 'e-1' }).snapshot(), ...first, renamed!, asked!, gone!]).rows).toEqual(snapshot.sessions)
    expect(fold([snapshot]).seq).toBe(5)
  })

  it('keeps the first row of a sessionId, writes names in the reader alphabet, and refuses an epoch outside it', () => {
    const feed = new RelayFeed({ epoch: 'e' })
    expect(feed.update([facts('a', { title: 'live' }), facts('a', { title: 'ended' })]).map(frame => frame.type === 'upsert' && frame.session.title)).toEqual(['live'])
    expect(sessionIdOf('fl-tidy.docs-a1')).toBe('fl-tidy_docs-a1')
    expect(relayText(`two\nlines ${'x'.repeat(300)}`)).toMatch(/^two lines x+…$/)
    expect(relayText(`two\nlines ${'x'.repeat(300)}`)).toHaveLength(200)
    expect(newEpoch()).toMatch(ID)
    expect(() => new RelayFeed({ epoch: 'not an epoch' })).toThrow(RangeError)
  })
})

describe('relay rows', () => {
  const view = (extra: Partial<WorkerView> = {}): WorkerView => ({ worker: 'fl-w-a1', role: 'worker', address: 't1', core: 'c', recipe: 'fake',
    harness: 'fake', cwd: '/', ticket: 'tk', assignment: 'as1', state: 'running', ...extra })
  const terminal = (status: HcTerminal['status'], extra: Partial<HcTerminal> = {}): HcTerminal => ({ address: 't1', argv: [], cwd: '/', state: 'live',
    exit_code: null, signal: null, created_ms: 0, cols: 80, rows: 24, labels: {}, status, status_ms: 0, turn: 0, reported: true, screen: 'exact', ...extra })
  const ticket = (extra: Partial<Ticket> = {}, report?: NonNullable<Ticket['assignments'][number]['report']>, deliveredAt?: string): Ticket => ({
    id: 'tk', title: 'Tidy the docs', assignments: [{ id: 'as1', state: 'running', createdAt: '2026-11-26T00:00:00Z',
      ...report ? { report } : {}, ...deliveredAt ? { deliveredAt } : {} }], inputs: [], ...extra } as unknown as Ticket)
  const binding = (extra: Partial<HcBinding> = {}): HcBinding => ({ executor: 'hc', core: 'c', address: 't1', name: 'fl-w-a1', recipe: 'fake',
    frozen: { argv: [], env: [] }, state: 'running', launchedAt: '2026-11-26T00:00:00Z', inputIds: [], ...extra } as HcBinding)
  const row = (subject: Parameters<typeof relayFacts>[0]) => relayFacts(subject, 2)
  const at = '2026-11-26T01:00:00Z'

  it('asks for a look when a prompt, a question, a blocked report or used-up nudges wait for a person', () => {
    expect(row({ view: view(), terminal: terminal({ state: 'blocked', kind: 'permission' }), ticket: ticket() }))
      .toMatchObject({ status: 'needs-approval', pendingApprovals: 1, pendingQuestions: 0, why: ['permission'], word: 'blocked', title: 'Tidy the docs' })
    expect(row({ view: view(), terminal: terminal({ state: 'blocked', kind: 'question' }), ticket: ticket() }))
      .toMatchObject({ status: 'needs-answer', pendingQuestions: 1, why: ['question'] })
    expect(row({ view: view(), terminal: terminal({ state: 'blocked', kind: 'auth' }) }).why).toEqual(['auth'])
    expect(row({ view: view(), terminal: terminal({ state: 'idle' }), ticket: ticket({ attention: { id: 'q', question: 'Which branch?' } },
      { state: 'blocked', summary: 'stuck', at }) })).toMatchObject({ status: 'needs-answer', pendingQuestions: 2, why: ['attention', 'blocked'], question: 'Which branch?', report: 'blocked' })
    expect(row({ view: view(), terminal: terminal({ state: 'idle' }), ticket: ticket(), binding: binding({ nudges: 2 }) }))
      .toMatchObject({ status: 'needs-answer', why: ['nudgesExhausted'] })
    // A person answered the blocked report: it no longer waits.
    expect(row({ view: view(), terminal: terminal({ state: 'idle' }), ticket: ticket({ inputs: [{ id: 'i', kind: 'trigger', triggerId: 'x', at: '2026-11-26T02:00:00Z', human: true }] },
      { state: 'blocked', summary: 'stuck', at }) }).status).toBe('idle')
    // An earlier Assignment of the Ticket carries none of its questions.
    const later = ticket({ attention: { id: 'q', question: 'Which branch?' } })
    later.assignments.push({ id: 'as2', state: 'running', createdAt: at })
    expect(row({ view: view(), terminal: terminal({ state: 'idle' }), ticket: later })).toMatchObject({ status: 'idle', why: [] })
  })

  it('reads finished and failed from reports and verdicts, and the rest from hc\'s word', () => {
    expect(row({ view: view(), terminal: terminal({ state: 'idle' }), ticket: ticket({}, { state: 'ready', summary: 'done', at }) }).status).toBe('finished')
    expect(row({ view: view(), terminal: terminal({ state: 'idle' }), ticket: ticket({}, { state: 'failed', summary: 'no', at }) }).status).toBe('failed')
    expect(row({ view: view(), terminal: terminal({ state: 'idle' }), ticket: ticket({}, { state: 'waiting', summary: 'on CI', at }) }).status).toBe('idle')
    // An Input after a ready report: the worker is at it again, so hc's word says what it does.
    expect(row({ view: view(), terminal: terminal({ state: 'working' }), ticket: ticket({}, { state: 'ready', summary: 'done', at }, '2026-11-26T02:00:00Z') }).status).toBe('working')
    expect(row({ view: view(), terminal: terminal({ state: 'error' }) }).status).toBe('failed')
    expect(row({ view: view(), terminal: terminal({ state: 'done' }) }).status).toBe('idle')
    expect(row({ view: view(), terminal: terminal(null) }).status).toBe('working')
    expect(row({ view: view({ state: 'launching' }) }).status).toBe('working')
    expect(row({ view: view() }).status).toBe('idle')
    const ended = view({ state: 'ended' })
    expect(row({ view: ended, binding: binding({ state: 'ended', ended: { at, verdict: 'completed' } }) }).status).toBe('finished')
    expect(row({ view: ended, binding: binding({ state: 'ended', ended: { at, verdict: 'stopped' } }) }).status).toBe('finished')
    expect(row({ view: ended, binding: binding({ state: 'ended', ended: { at, verdict: 'lost' } }) }).status).toBe('failed')
    expect(row({ view: ended, ticket: ticket({ ended: { at, by: 'human', outcome: 'stopped' } }) }).status).toBe('finished')
    expect(row({ view: ended, terminal: terminal(null, { state: 'finished', exit_code: 1 }) })).toMatchObject({ status: 'failed', state: 'ended' })
    expect(row({ view: view({ worker: 'fl-a.b-a1', ticket: undefined, assignment: undefined, role: 'worker' }), terminal: terminal({ state: 'working' }) }))
      .toMatchObject({ sessionId: 'fl-a_b-a1', worker: 'fl-a.b-a1', title: 'fl-a.b-a1', role: 'worker', status: 'working' })
  })
})

describe('events.watch with relay frames', () => {
  it('sends a snapshot after the answer, then a frame per change, every seq the next; a later watcher shares the feed', async () => {
    const f = fx = await controlFloor()
    const job = await f.ticket('tidy the docs', 'tidy-docs')
    const w = await f.worker(job)
    const frames: RelayFrame[] = []
    const watcher = await f.connect()
    const stream = await watcher.subscribe('events.watch', { frames: 'relay' }, item => { frames.push(item as RelayFrame) })
    expect(stream.result).toEqual({ frames: 'relay', version: 1, epoch: expect.stringMatching(ID) })
    await expect.poll(() => frames.length).toBe(1)
    expect(frames[0]).toMatchObject({ type: 'snapshot', epoch: (stream.result as { epoch: string }).epoch })
    const rowOf = () => fold(frames).rows[sessionIdOf(w.name)]
    expect(rowOf()).toMatchObject({ worker: w.name, title: 'tidy the docs', status: 'idle', word: 'idle', ticket: job.id, assignment: w.assignment })

    f.fake.reportStatus(w.address, 'blocked', { kind: 'permission' })
    await expect.poll(() => rowOf()?.status).toBe('needs-approval')
    expect(rowOf()).toMatchObject({ pendingApprovals: 1, why: ['permission'] })
    f.fake.reportStatus(w.address, 'working')
    await expect.poll(() => rowOf()?.status).toBe('working')

    // A second watcher starts from a snapshot of the same feed and gets the same frames after it.
    const later: RelayFrame[] = []
    const second = await (await f.connect()).subscribe('events.watch', { frames: 'relay' }, item => { later.push(item as RelayFrame) })
    expect((second.result as { epoch: string }).epoch).toBe((stream.result as { epoch: string }).epoch)
    await expect.poll(() => later.length).toBe(1)
    expect(later[0]).toMatchObject({ type: 'snapshot', seq: fold(frames).seq })

    const person = await f.connect()
    await person.call('ticket.block', { id: job.id, on: 'keys', why: 'no access' })
    await expect.poll(() => rowOf()?.status).toBe('needs-answer')
    expect(rowOf()).toMatchObject({ pendingQuestions: 1, why: ['attention'], question: 'Blocked on keys: no access' })
    await person.call('ticket.resolve', { id: job.id })
    const worker = await f.connect({ terminal: w.address, token: w.token })
    await worker.call('report', { state: 'ready', summary: 'Docs tidied.' })
    await expect.poll(() => rowOf()?.status).toBe('finished')
    expect(rowOf()).toMatchObject({ report: 'ready', pendingQuestions: 0 })
    await expect.poll(() => fold(later).seq).toBe(fold(frames).seq)
    expect(fold(later).rows).toEqual(fold(frames).rows)
    expect(f.errors).toEqual([])
  })

  it('lists a standing helper, keeps an ended worker for the keep time, and removes it after', async () => {
    const f = fx = await controlFloor()
    const helper = await f.helper()
    const done = await f.ticket('old work', 'old-work')
    const old = await f.worker(done, { state: 'ended', ended: { at: new Date(Date.now() - 10 * 60_000).toISOString(), verdict: 'completed' } })
    const gone = await f.ticket('older work', 'older-work')
    const older = await f.worker(gone, { state: 'ended', ended: { at: new Date(Date.now() - RELAY_KEEP_ENDED_MS - 60_000).toISOString(), verdict: 'lost' } })
    const names = relaySubjects({ floor: f.floor, hc: f.hc }, Date.now(), RELAY_KEEP_ENDED_MS).map(subject => subject.view.worker)
    expect(names).toEqual([helper.name, old.name])
    expect(names).not.toContain(older.name)

    const frames: RelayFrame[] = []
    await (await f.connect()).subscribe('events.watch', { frames: 'relay' }, item => { frames.push(item as RelayFrame) })
    await expect.poll(() => frames.length).toBe(1)
    expect(Object.values(fold(frames).rows).map(item => [item.worker, item.role, item.status])).toEqual([[helper.name, 'worker', 'idle'], [old.name, 'worker', 'finished']])
    // The ended worker's time runs out: its row goes.
    const key = KV.hc.binding(old.assignment)
    f.h.store.set(key, { ...f.h.store.get(key)!, ended: { at: new Date(Date.now() - RELAY_KEEP_ENDED_MS - 60_000).toISOString(), verdict: 'completed' } })
    await expect.poll(() => frames.at(-1)).toMatchObject({ type: 'remove', sessionId: sessionIdOf(old.name) })
    expect(Object.keys(fold(frames).rows)).toEqual([sessionIdOf(helper.name)])
  })

  it('refuses since with frames, and stops reading the workers once the last watcher leaves', async () => {
    const f = fx = await controlFloor()
    const client = await f.connect()
    const error = await client.call('events.watch', { frames: 'relay', since: 0 }).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(ControlError)
    expect((error as ControlError).kind).toBe('invalid_params')
    const list = vi.spyOn(f.floor.workers, 'list')
    const watcher = await f.connect()
    await watcher.subscribe('events.watch', { frames: 'relay' }, () => {})
    await expect.poll(() => list.mock.calls.length).toBeGreaterThanOrEqual(3)
    watcher.close()
    await new Promise(resolve => setTimeout(resolve, 150))
    const calls = list.mock.calls.length
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(list.mock.calls.length).toBe(calls)
    expect(f.errors).toEqual([])
  })
})
