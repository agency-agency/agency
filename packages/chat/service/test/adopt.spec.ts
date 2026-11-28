// Adopting workers the floor did not launch (plan P3 C13), and the index's stream: adopt() asks hc's foreground first,
// then the job below it (a stand-in for hc-client's /proc walk); the service adopts with and without a page, writes
// the floor.chat.* labels once, leaves a floor-launched worker's labels alone, adopts a new agent that replaces an
// adopted one, and followWorkers carries every card, each change, a seen written anywhere, and gone.
import { describe, expect, it } from 'vitest'

import type { WorkersEvent } from '@factory-floor/chat-model/api'
import type { HarnessReader, TranscriptRef, WorkerProbe } from '@factory-floor/chat-model/reader'
import { createClaudeReader } from '@factory-floor/chat-reader-claude'
import type { JobProcess } from '@factory-floor/hc-client'

import { adopt, labelsToWrite, readersFor } from '../src/adopt.ts'
import { ChatService, type ChatServiceOptions } from '../src/service.ts'
import { FakeHc, SID, SID2, claudeHome, cleanup, sleep, term, turnLines, waitFor } from './helpers.ts'

const FAST = { pollMs: 15, watch: false, lingerMs: 60, relocateMs: 40 }
const SH = ['sh', '-c', 'node /opt/fake-claude.mjs; :']

/** The job below a pid, as hc-client's jobProcessesBelow answers it. */
function jobsOf(table: Record<number, JobProcess[]>) {
  const asked: number[] = []
  const jobs = async (pid: number) => {
    asked.push(pid)
    return table[pid] ?? []
  }
  return { jobs, asked }
}

/** A hand-started terminal: `sh -c` in front (pid 100), the agent below it, reporting 7501 as claude-code. */
function handTerm(over: Parameters<typeof term>[0] = {}) {
  return term({ argv: SH, pid: 100, foreground: { pid: 100, name: 'sh', argv: SH, cwd: '/work/proj' }, ...over })
}

function setup(opts: Partial<ChatServiceOptions> & { jobs?: Record<number, JobProcess[]> } = {}) {
  const hc = new FakeHc()
  const home = claudeHome()
  const reader = createClaudeReader({ home: home.root, procRoot: home.procRoot, env: {} })
  const { jobs, asked } = jobsOf(opts.jobs ?? { 100: [{ pid: 4242, name: 'node', argv: ['node', '/opt/fake-claude.mjs'] }] })
  const logs: string[] = []
  const service = new ChatService({
    hc, readers: [reader as HarnessReader], follow: FAST, log: (l) => logs.push(l), ...opts,
    adopt: { jobs, ...opts.adopt },
  })
  cleanup(() => service.close())
  return { hc, home, reader, service, logs, asked }
}

const chatLabels = (calls: { params: Record<string, unknown> }[]) =>
  calls.map((c) => c.params['labels'] as Record<string, string>).filter((l) => 'floor.chat.session' in l)

describe('adopt()', () => {
  const ref = (sessionId: string): TranscriptRef => ({ harness: 'claude', path: `/c/${sessionId}.jsonl`, sessionId })
  const fake = (harness: string, found: Record<number, TranscriptRef>, opts: { detects?: (p: WorkerProbe) => boolean; throws?: boolean } = {}) => {
    const asked: number[] = []
    const reader: HarnessReader = {
      harness, source: `${harness}-test`, echoesClientId: false,
      detect: opts.detects ?? ((p) => p.argv?.[0] === harness),
      async locate(p) {
        asked.push(p.pid ?? -1)
        if (opts.throws) throw new Error('locate broke')
        return p.pid !== undefined ? found[p.pid] : undefined
      },
      createDecoder: () => { throw new Error('unused') },
    }
    return { reader, asked }
  }

  it('takes the transcript of hc\'s own foreground process first, without reading the job', async () => {
    const claude = fake('claude', { 7: ref(SID) })
    const { jobs, asked } = jobsOf({})
    const found = await adopt({ readers: [claude.reader], probe: { worker: 'w', id: 't1', pid: 7, argv: ['claude'] } }, { jobs })
    expect(found).toMatchObject({ via: 'foreground', pid: 7, ref: { sessionId: SID } })
    expect(asked).toEqual([])
  })

  it('walks the job below a wrapper and asks each process a reader takes, nearest first', async () => {
    const claude = fake('claude', { 30: ref(SID2) }, { detects: (p) => p.argv?.[0] === 'claude' || p.app === 'claude-code' })
    const { jobs } = jobsOf({ 10: [
      { pid: 20, name: 'npx', argv: [] },
      { pid: 30, name: 'node', argv: ['node', '/usr/lib/node_modules/claude/cli.js'] },
    ] })
    const probe = { worker: 'w', id: 't1', pid: 10, argv: ['sh', '-c', 'npx claude'], app: 'claude-code' }
    const found = await adopt({ readers: [claude.reader], probe }, { jobs })
    expect(found).toMatchObject({ via: 'job', pid: 30, ref: { sessionId: SID2 } })
    // the front (sh), then npx (taken by the 7501 app: it is this job's agent), then the agent itself
    expect(claude.asked).toEqual([10, 20, 30])
  })

  it('knows an agent below by its program alone (processAgent sees through node) when nothing reported 7501', async () => {
    const claude = fake('claude', { 31: ref(SID) })
    const { jobs } = jobsOf({ 11: [{ pid: 31, name: 'node', argv: ['node', '/home/u/.local/bin/claude'] }] })
    const found = await adopt({ readers: [claude.reader], probe: { worker: 'w', id: 't1', pid: 11, argv: ['bash', 'run.sh'] } }, { jobs })
    expect(found).toMatchObject({ via: 'job', pid: 31 })
    expect(readersFor([claude.reader], { worker: 'w', id: 't', argv: ['bash'] })).toEqual([])
  })

  it('asks only the labelled harness, counts a throwing locate as not found, and stops after maxProcesses', async () => {
    const claude = fake('claude', {}, { detects: () => true })
    const codex = fake('codex', {}, { detects: () => true, throws: true })
    const many = Array.from({ length: 30 }, (_, i) => ({ pid: 100 + i, name: 'x', argv: ['x'] }))
    const { jobs } = jobsOf({ 5: many })
    const probe = { worker: 'w', id: 't1', pid: 5, argv: ['x'] }
    expect(await adopt({ readers: [claude.reader, codex.reader], probe, harness: 'codex' }, { jobs, maxProcesses: 4 })).toBeUndefined()
    expect(claude.asked).toEqual([])
    expect(codex.asked).toEqual([5, 100, 101, 102, 103])
    expect(await adopt({ readers: [claude.reader], probe: { worker: 'w', id: 't1' } }, { jobs })).toBeUndefined()
  })

  it('names the labels a found transcript calls for, and none when the terminal says them already', () => {
    const r = { harness: 'claude', path: '/c/x.jsonl', sessionId: SID, configDir: '/c' }
    expect(labelsToWrite({}, r)).toEqual({ 'floor.chat.harness': 'claude', 'floor.chat.session': SID, 'floor.chat.config': '/c' })
    expect(labelsToWrite({ 'floor.chat.harness': 'claude', 'floor.chat.session': SID, 'floor.chat.config': '/c', other: 'x' }, r)).toBeNull()
    expect(labelsToWrite({ 'floor.chat.harness': 'claude', 'floor.chat.session': SID2, 'floor.chat.config': '/c' }, r)).not.toBeNull()
  })
})

describe('ChatService adoption', () => {
  it('adopts a hand-started Claude under `sh -c` when its page opens: job walk, transcript, labels written once', async () => {
    const { hc, home, service, asked } = setup({ adopt: { eager: false } })
    home.process(4242, SID)
    home.write(turnLines('Typed by hand.', 'Adopted.'))
    hc.snapshot([handTerm()])
    await sleep(30)
    expect(hc.of('terminal.label')).toHaveLength(0)
    const snap = await service.snapshot('w1')
    expect(snap.worker).toMatchObject({ bound: true, harness: 'claude', source: 'claude-jsonl' })
    expect(snap.conversation.turns.length).toBeGreaterThan(0)
    expect(asked).toEqual([100])
    expect(service.info('w1')?.binding).toMatchObject({ sessionId: SID, configDir: home.configDir })
    await waitFor(() => chatLabels(hc.of('terminal.label')).length === 1, 2_000, 'the label write')
    expect(hc.of('terminal.label')[0]!.params).toEqual({ terminal: 't1', labels: home.labels() })
    // the labels come back as hc's event; a second page finds the binding and writes nothing more
    hc.emit('labels', 't1', { labels: home.labels() })
    await service.snapshot('w1')
    await sleep(30)
    expect(chatLabels(hc.of('terminal.label'))).toHaveLength(1)
  })

  it('adopts without any page when the terminal shows up, and the index card says bound', async () => {
    const { hc, home, service } = setup()
    home.process(4242, SID)
    home.write(turnLines('Hi.', 'Hello.'))
    const seen: WorkersEvent[] = []
    cleanup(service.followWorkers((e) => seen.push(e)))
    hc.snapshot([handTerm()])
    await waitFor(() => service.info('w1')?.binding?.sessionId === SID, 2_000, 'an eager adoption')
    await waitFor(() => chatLabels(hc.of('terminal.label')).length === 1, 2_000, 'the label write')
    await waitFor(() => seen.some((e) => e.type === 'worker' && e.worker.worker === 'w1' && e.worker.bound), 2_000, 'a bound card')
  })

  it('waits for the first record: a fresh hand-started agent is adopted on a later status change', async () => {
    const { hc, home, service } = setup()
    home.process(4242, SID)
    hc.snapshot([handTerm()])
    await sleep(40)
    expect(service.info('w1')?.binding ?? null).toBeNull()
    home.write(turnLines('First prompt.', 'Now there is a transcript.'))
    await sleep(300) // past the locate gap
    hc.status('t1', 'working')
    await waitFor(() => service.info('w1')?.binding?.sessionId === SID, 2_000, 'adoption after the first record')
  })

  it('still tries once after the locate gap when a quick turn changes the terminal inside it', async () => {
    const { hc, home, service, asked } = setup()
    home.process(4242, SID)
    hc.snapshot([handTerm()])
    await waitFor(() => asked.length === 1, 2_000, 'the first try')
    // the prompt, its record and the whole turn, all within the gap: no change comes after it
    home.write(turnLines('Quick.', 'Done already.'))
    hc.status('t1', 'working')
    hc.status('t1', 'done')
    await waitFor(() => service.info('w1')?.binding?.sessionId === SID, 2_000, 'the deferred try')
  })

  it('asks a terminal it cannot bind less and less often, at most every 30 s; another program in front starts over', async () => {
    let t = 1_000_000
    const { hc, home, service, asked } = setup({ now: () => t })
    // a hand-started agent whose session no reader finds (no session file for it): every locate misses
    hc.snapshot([handTerm()])
    await waitFor(() => asked.length === 1, 2_000, 'the first try')
    // a minute of a card that changes every 250 ms (a new turn each time): without the backoff, a locate per change
    for (let i = 1; i <= 240; i++) {
      t += 250
      hc.emit('turn', 't1', { turn: i })
      await sleep(5)
    }
    // the gaps double from 250 ms (500, 1 s, 2 s, ... 30 s): seven tries in that minute
    expect(asked.length).toBeLessThanOrEqual(10)
    expect(service.info('w1')?.binding ?? null).toBeNull()
    // the person quit it and started claude, whose session is found: a new program in front is asked at once
    home.process(5151, SID)
    home.write(turnLines('Typed by hand.', 'Found.'))
    t += 250
    hc.emit('foreground', 't1', { pid: 5151, name: 'claude', argv: ['claude'], cwd: '/work/proj' })
    await waitFor(() => service.info('w1')?.binding?.sessionId === SID, 2_000, 'an adoption at once')
  })

  it('leaves a floor-launched worker\'s labels alone, and adopts nothing that runs no agent', async () => {
    const { hc, home, service, asked } = setup()
    home.write(turnLines('From the floor.', 'Bound by labels.'))
    hc.snapshot([
      term({ labels: home.labels() }),
      term({ address: 't2', name: 'shell', argv: ['bash'], pid: 9, foreground: { pid: 9, name: 'bash', argv: ['bash'], cwd: '/' }, status: null, reported: false }),
    ])
    await waitFor(() => service.info('w1')?.binding?.sessionId === SID, 2_000, 'the labelled binding')
    await sleep(40)
    expect(hc.of('terminal.label')).toHaveLength(0)
    expect(service.info('shell')?.binding ?? null).toBeNull()
    expect(asked).toEqual([])
  })

  it('adopts afresh when a new agent takes the front of an adopted terminal (quit, then claude again)', async () => {
    const { hc, home, service } = setup()
    home.process(4242, SID)
    home.write(turnLines('Old session.', 'Old.'))
    hc.snapshot([handTerm()])
    await waitFor(() => service.info('w1')?.binding?.sessionId === SID, 2_000, 'the first adoption')
    hc.emit('labels', 't1', { labels: home.labels() })
    // the person quit and typed `claude`: a new process in front, with its own session
    home.process(5151, SID2)
    home.write(turnLines('New session.', 'New.'), SID2)
    hc.emit('foreground', 't1', { pid: 5151, name: 'claude', argv: ['claude'], cwd: '/work/proj' })
    await waitFor(() => service.info('w1')?.binding?.sessionId === SID2, 2_000, 'the new session')
    await waitFor(() => chatLabels(hc.of('terminal.label')).some((l) => l['floor.chat.session'] === SID2), 2_000, 'the new labels')
  })
})

describe('followWorkers (the index stream)', () => {
  it('sends every card, then each change; a seen written here or by any client clears unseen; gone at the end', async () => {
    const { hc, service } = setup({ adopt: { eager: false } })
    hc.snapshot([term({ turn: 2, labels: { 'herdr.seen': '2' } }), term({ address: 't2', name: 'w2' })])
    const events: WorkersEvent[] = []
    const off = service.followWorkers((e) => events.push(e))
    cleanup(off)
    expect(events[0]).toMatchObject({ type: 'workers' })
    expect(events[0]!.type === 'workers' && events[0]!.workers.map((w) => w.worker)).toEqual(['w1', 'w2'])

    // a turn ends: done and unseen
    hc.status('t1', 'working')
    hc.status('t1', 'done')
    hc.emit('turn', 't1', { turn: 3 })
    const done = await waitFor(() => events.find((e) => e.type === 'worker' && e.worker.worker === 'w1' && e.worker.status === 'done'), 2_000, 'done')
    expect(done).toMatchObject({ worker: { unseen: true, turn: 3, seenTurn: 2 } })

    // seen from this page: herdr.seen = 3 through terminal.label; hc's labels event then clears unseen everywhere
    hc.answer = () => ({})
    await service.markSeen('w1')
    expect(hc.of('terminal.label').at(-1)!.params).toEqual({ terminal: 't1', labels: { 'herdr.seen': '3' } })
    hc.emit('labels', 't1', { labels: { 'herdr.seen': '3' } })
    await waitFor(() => events.at(-1)?.type === 'worker' && (events.at(-1) as { worker: { unseen: boolean } }).worker.unseen === false, 2_000, 'seen')

    // another client (the Herdr app) reads w2's finish: the index hears it from hc alone
    hc.status('t2', 'working')
    hc.status('t2', 'done')
    hc.emit('turn', 't2', { turn: 1 })
    await waitFor(() => events.some((e) => e.type === 'worker' && e.worker.worker === 'w2' && e.worker.unseen), 2_000, 'w2 done')
    hc.emit('labels', 't2', { labels: { 'herdr.seen': '1' } })
    await waitFor(() => events.at(-1)?.type === 'worker' && (events.at(-1) as { worker: { worker: string; unseen: boolean } }).worker.worker === 'w2' && !(events.at(-1) as { worker: { unseen: boolean } }).worker.unseen, 2_000, 'w2 seen elsewhere')

    // a lost hc is one whole list of unknown cards; the next snapshot one whole list again
    const before = events.length
    hc.lost()
    expect(events.slice(before)).toHaveLength(1)
    expect(events.at(-1)!.type === 'workers' && (events.at(-1) as { workers: { status: string }[] }).workers.every((w) => w.status === 'unknown')).toBe(true)
    hc.snapshot([term({ turn: 3, labels: { 'herdr.seen': '3' } })])
    expect(events.at(-1)).toMatchObject({ type: 'workers' })
    expect((events.at(-1) as { workers: unknown[] }).workers).toHaveLength(1)

    hc.emit('removed', 't1')
    await waitFor(() => events.at(-1)?.type === 'gone', 2_000, 'gone')
    expect(events.at(-1)).toEqual({ type: 'gone', worker: 'w1' })
    off()
    hc.snapshot([term({ address: 't9', name: 'w9' })])
    expect(events.at(-1)).toEqual({ type: 'gone', worker: 'w1' })
  })
})
