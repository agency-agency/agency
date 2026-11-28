// ChatService over a scripted hc (FakeHc): cards from the status model, lazy binding, the follower's conversation
// events and their revs, send with transcript evidence, lost connections, seen, interrupt, alerts, removal, rebinding,
// and the launch hook. The approval hub is a recording double here; approvals.spec.ts runs the real hub and relay.
import { chmodSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import type { ChatEvent } from '@factory-floor/chat-model/api'
import { isHistoryChanged } from '@factory-floor/chat-model/paging'
import type { HarnessReader, LaunchPlan, TranscriptRef } from '@factory-floor/chat-model/reader'
import { createClaudeReader } from '@factory-floor/chat-reader-claude'

import { ChatService, type ApprovalHooks, type ApprovalsPort, type ChatServiceOptions } from '../src/service.ts'
import { FakeHc, SID, SID2, claudeHome, cleanup, sleep, term, turnLines, userLine, assistantLine, turnEndLine, waitFor, watchRejections } from './helpers.ts'

const FAST = { pollMs: 15, watch: false, lingerMs: 60, relocateMs: 40 }

function setup(opts: Partial<ChatServiceOptions> & { home?: ReturnType<typeof claudeHome> } = {}) {
  const hc = new FakeHc()
  const home = opts.home ?? claudeHome()
  const reader = createClaudeReader({ home: home.root, procRoot: home.procRoot, env: {} })
  const logs: string[] = []
  const service = new ChatService({ hc, readers: [reader as HarnessReader], follow: FAST, log: (l) => logs.push(l), ...opts })
  cleanup(() => service.close())
  return { hc, home, reader, service, logs }
}

function recorder(service: ChatService, worker = 'w1') {
  const events: ChatEvent[] = []
  const off = service.follow(worker, (e) => events.push(e))
  cleanup(off)
  return { events, off, conversation: () => events.filter((e) => e.type === 'conversation') }
}

const texts = (turns: { parts: { kind: string; text?: string }[] }[]) =>
  turns.flatMap((t) => t.parts.filter((p) => p.kind === 'text').map((p) => p.text))

class RecordingApprovals implements ApprovalsPort {
  calls: string[] = []
  held: { id: string; worker: string; tool: string; title: string; body: string; at: number }[] = []
  hooks!: ApprovalHooks
  throws = false
  async decorateLaunch(plan: LaunchPlan, opts: { worker: string; harness?: string; argStart?: number; version?: string | null }): Promise<LaunchPlan> {
    this.calls.push(`decorate ${opts.worker} ${opts.harness} ${opts.argStart} ${opts.version ?? '-'}`)
    if (this.throws) throw new Error('boom')
    const at = opts.argStart ?? 1
    return { ...plan, argv: [...plan.argv.slice(0, at), '--settings', '/state/approvals/x.json', ...plan.argv.slice(at)] }
  }
  cards(worker: string) { return this.held.filter((h) => h.worker === worker) }
  answer(worker: string, id: string, decision: 'allow' | 'deny'): boolean {
    this.calls.push(`answer ${worker} ${id} ${decision}`)
    const at = this.held.findIndex((h) => h.worker === worker && h.id === id)
    if (at < 0) return false
    this.held.splice(at, 1)
    return true
  }
  release(worker: string, reason: string): number { this.calls.push(`release ${worker} ${reason}`); return 0 }
  forget(worker: string): void { this.calls.push(`forget ${worker}`) }
  stop(): void { this.calls.push('stop') }
}

function withApprovals(extra: Partial<ChatServiceOptions> = {}) {
  const approvals = new RecordingApprovals()
  const s = setup({ approvals: (hooks) => { approvals.hooks = hooks; return approvals }, stateDir: '/state', ...extra })
  return { ...s, approvals }
}

describe('cards', () => {
  it('lists the snapshot\'s workers as cards, unbound until a transcript is found', () => {
    const { hc, service } = setup()
    expect(service.workers()).toEqual([])
    hc.snapshot([term(), term({ address: 't2', name: null, status: null, reported: false })])
    const cards = service.workers()
    expect(cards.map((c) => [c.worker, c.id, c.status, c.bound])).toEqual([['w1', 't1', 'idle', false], ['t2', 't2', 'unknown', false]])
    expect(cards[0]?.harness).toBe('claude')
  })

  it('answers an unknown worker with UnknownWorkerError (404 on the page)', async () => {
    const { hc, service } = setup()
    hc.snapshot([term()])
    await expect(service.snapshot('nobody')).rejects.toMatchObject({ code: 'unknown_worker' })
    expect(() => service.follow('nobody', () => {})).toThrow(/no worker/)
  })

  it('resolves a worker by its name or its address', async () => {
    const { hc, home, service } = setup()
    home.write(turnLines('Hi.', 'Hello.'))
    hc.snapshot([term({ labels: home.labels() })])
    const byName = await service.snapshot('w1')
    const byAddress = await service.snapshot('t1')
    expect(byName.worker.worker).toBe('w1')
    expect(texts(byAddress.conversation.turns)).toEqual(['Hi.', 'Hello.'])
  })
})

describe('binding and following', () => {
  it('binds lazily by the floor.chat labels on the first snapshot and shows the transcript', async () => {
    const { hc, home, service } = setup()
    home.write(turnLines('List the files.', 'Two files.'))
    hc.snapshot([term({ labels: home.labels() })])
    expect(service.info('w1')?.binding).toBeNull()
    const snap = await service.snapshot('w1')
    expect(snap.worker).toMatchObject({ worker: 'w1', bound: true, source: 'claude-jsonl', harness: 'claude' })
    expect(snap.conversation.source).toBe('claude-jsonl')
    expect(texts(snap.conversation.turns)).toEqual(['List the files.', 'Two files.'])
    expect(service.info('w1')?.binding).toMatchObject({ sessionId: SID, path: home.path() })
  })

  it('binds a hand-started Claude by its pid\'s session file (detect, then locate)', async () => {
    const { hc, home, service } = setup()
    home.process(4242, SID)
    home.write(turnLines('By pid.', 'Found.'))
    hc.snapshot([term()])
    const snap = await service.snapshot('w1')
    expect(snap.worker.bound).toBe(true)
    expect(texts(snap.conversation.turns)).toEqual(['By pid.', 'Found.'])
  })

  it('keeps a card, an empty conversation and a working send for a worker with no transcript', async () => {
    const { hc, service } = setup()
    hc.snapshot([term({ argv: ['bash'], foreground: { pid: 1, name: 'bash', argv: ['bash'], cwd: '/' }, status: null, reported: false })])
    const snap = await service.snapshot('w1')
    expect(snap.worker.bound).toBe(false)
    expect(snap.conversation.turns).toEqual([])
    await expect(service.snapshot('w1', { before: 'h1.x' })).rejects.toSatisfy(isHistoryChanged)
    const receipt = await service.send('w1', { text: 'echo hi', clientId: 'c-nobind' })
    expect(['sending', 'accepted']).toContain(receipt.state)
    expect(hc.of('terminal.send')).toHaveLength(1)
  })

  it('follows appended bytes as conversation events with contiguous revs after the snapshot\'s', async () => {
    const { hc, home, service } = setup()
    home.write(turnLines('One.', 'A.'))
    hc.snapshot([term({ labels: home.labels() })])
    const r = recorder(service)
    const snap = await service.snapshot('w1')
    home.append(userLine('Two.'))
    await waitFor(() => r.conversation().some((e) => e.type === 'conversation' && e.rev > snap.rev))
    const count = r.conversation().length
    home.append(assistantLine('B.') + turnEndLine())
    await waitFor(() => r.conversation().length > count || undefined)
    const after = r.conversation().filter((e) => e.type === 'conversation' && e.rev > snap.rev) as Extract<ChatEvent, { type: 'conversation' }>[]
    expect(after.length).toBeGreaterThanOrEqual(2)
    expect(after.map((e) => e.rev)).toEqual(after.map((_, i) => snap.rev + 1 + i))
    const next = await service.snapshot('w1')
    expect(next.rev).toBe(after.at(-1)!.rev)
    expect(texts(next.conversation.turns)).toEqual(['One.', 'A.', 'Two.', 'B.'])
  })

  it('shares one follower between pages and stops it a linger after the last page left', async () => {
    const { hc, home, service } = setup()
    home.write(turnLines('One.', 'A.'))
    hc.snapshot([term({ labels: home.labels() })])
    const a = recorder(service)
    const b = recorder(service)
    await waitFor(() => service.info('w1')?.follower?.state === 'open')
    expect(service.info('w1')).toMatchObject({ listeners: 2, follower: { opens: 1 } })
    a.off()
    await sleep(FAST.lingerMs + 30)
    expect(service.info('w1')?.follower?.state).toBe('open')
    b.off()
    b.off()
    await waitFor(() => service.info('w1')?.follower === null, 1_000, 'the follower to stop')
    expect(service.info('w1')?.listeners).toBe(0)
  })

  it('a snapshot with nobody following starts a follower that stops after the linger', async () => {
    const { hc, home, service } = setup()
    home.write(turnLines('One.', 'A.'))
    hc.snapshot([term({ labels: home.labels() })])
    await service.snapshot('w1')
    expect(service.info('w1')?.follower?.state).toBe('open')
    await waitFor(() => service.info('w1')?.follower === null, 1_000, 'the follower to stop')
  })

  it('a transcript that appears after the first look (a labelled session before its first prompt) is picked up', async () => {
    const { hc, home, service } = setup()
    hc.snapshot([term({ labels: home.labels() })])
    const r = recorder(service)
    const snap = await service.snapshot('w1')
    expect(snap.worker.bound).toBe(true)
    expect(snap.conversation.turns).toEqual([])
    home.write(turnLines('Late.', 'Here.'))
    const ev = await waitFor(() => r.conversation().find((e) => e.type === 'conversation' && e.change.verb === 'replace' && e.change.turns.length > 0))
    expect(ev.type === 'conversation' && texts(ev.change.verb === 'replace' ? ev.change.turns : [])).toEqual(['Late.', 'Here.'])
  })

  it('a rotated transcript is a replace with a new history id; the old cursor answers 409', async () => {
    const { hc, home, service } = setup()
    home.write(turnLines('One.', 'A.') + turnLines('Two.', 'B.'))
    hc.snapshot([term({ labels: home.labels() })])
    const r = recorder(service)
    const first = await service.snapshot('w1', { limit: 1 })
    expect(first.conversation.cursor).toBeTruthy()
    home.write(turnLines('Rotated.', 'R.'))
    await waitFor(() => service.info('w1')?.follower?.opens === 2 || undefined)
    const replace = await waitFor(() => r.conversation().find((e) => e.type === 'conversation' && e.rev > first.rev && e.change.verb === 'replace'))
    expect(replace).toBeTruthy()
    const second = await service.snapshot('w1')
    expect(second.conversation.history_id).not.toBe(first.conversation.history_id)
    expect(texts(second.conversation.turns)).toEqual(['Rotated.', 'R.'])
    await expect(service.snapshot('w1', { before: first.conversation.cursor! })).rejects.toSatisfy(isHistoryChanged)
  })

  it.skipIf(process.getuid?.() === 0)('a transcript it may not open answers an empty page, and the read failure is logged, not left unhandled', async () => {
    const rejections = watchRejections()
    const { hc, home, service, logs } = setup()
    const path = home.write(turnLines('Secret.', 'Kept.'))
    chmodSync(path, 0o000)
    cleanup(() => chmodSync(path, 0o600))
    hc.snapshot([term({ labels: home.labels() })])
    const snap = await service.snapshot('w1')
    expect(snap.worker.bound).toBe(true)
    expect(snap.conversation.turns).toEqual([])
    await sleep(20)
    expect(rejections).toEqual([])
    expect(logs.some((line) => line.includes('EACCES'))).toBe(true)
    expect(service.workers().map((card) => card.worker)).toEqual(['w1'])
  })

  it('a worker served from a file has a card and a conversation but refuses sends as unavailable', async () => {
    const home = claudeHome()
    const path = home.write(turnLines('From a file.', 'Read only.'))
    const { service, hc } = setup({ home, hc: null, files: [{ worker: 'file', ref: { harness: 'claude', path, sessionId: SID } }] })
    expect(hc.handlers).toHaveLength(0)
    expect(service.workers()).toEqual([expect.objectContaining({ worker: 'file', id: 'file:file', bound: true, source: 'claude-jsonl', status: 'unknown' })])
    const snap = await service.snapshot('file')
    expect(texts(snap.conversation.turns)).toEqual(['From a file.', 'Read only.'])
    expect(await service.send('file', { text: 'hi', clientId: 'c1' })).toEqual({ clientId: 'c1', state: 'refused', reason: 'unavailable' })
    await expect(service.interrupt('file')).rejects.toMatchObject({ code: 'unavailable' })
    await expect(service.markSeen('file')).resolves.toBeUndefined()
  })
})

describe('status, send and seen', () => {
  it('sends with terminal.send (caller floor:chat, wait false, if idle) and marks the send delivered from the transcript', async () => {
    const { hc, home, service } = setup()
    home.write(turnLines('Earlier.', 'Yes.'))
    hc.snapshot([term({ labels: home.labels() })])
    const r = recorder(service)
    await service.snapshot('w1')
    const receipt = await service.send('w1', { text: 'Reply with PONG.', clientId: 'c-pong' })
    expect(['sending', 'accepted']).toContain(receipt.state)
    // FXB: a Claude worker's screen is read once before the send
    const sent = await waitFor(() => hc.of('terminal.send')[0])
    expect(hc.of('terminal.read')).toHaveLength(1)
    expect(sent.params).toEqual({ terminal: 't1', text: 'Reply with PONG.', caller: 'floor:chat', wait: false, if: 'idle' })
    await waitFor(() => r.events.some((e) => e.type === 'pending' && e.pending[0]?.state === 'accepted'))
    home.append(userLine('Reply with PONG.') + assistantLine('PONG') + turnEndLine())
    const delivered = await waitFor(() => r.events.find((e) => e.type === 'pending' && e.pending[0]?.state === 'delivered'))
    expect(delivered).toMatchObject({ type: 'pending', pending: [{ clientId: 'c-pong', state: 'delivered' }] })
    expect(hc.of('terminal.send')).toHaveLength(1)
  })

  it('a prompt queued while working is delivered by its enqueue once, not twice by the enqueue and the prompt', async () => {
    const { hc, home, service } = setup()
    home.write(turnLines('Earlier.', 'Yes.'))
    hc.snapshot([term({ labels: home.labels() })])
    await service.snapshot('w1')
    await service.send('w1', { text: 'same', clientId: 'c-a', mode: 'steer' })
    await service.send('w1', { text: 'same', clientId: 'c-b', mode: 'steer' })
    await waitFor(() => hc.of('terminal.send').length === 2 || undefined)
    await sleep(20)
    const now = new Date().toISOString()
    // Claude's queue-operation enqueue, then the queued prompt it becomes (reader-claude's queued.jsonl shapes)
    const enqueue = JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: now, sessionId: SID, content: 'same' }) + '\n'
    const removed = JSON.stringify({ type: 'queue-operation', operation: 'remove', timestamp: now, sessionId: SID, content: 'same', reason: 'absorbed_mid_turn' }) + '\n'
    const prompt = JSON.stringify({ type: 'attachment', uuid: 'q1', timestamp: now, sessionId: SID, attachment: { type: 'queued_command', commandMode: 'prompt', origin: { kind: 'human' }, prompt: 'same', delivery_id: 'd-1', timestamp: now } }) + '\n'
    home.append(enqueue + removed + prompt)
    await sleep(80)
    const snap = await service.snapshot('w1')
    const byId = Object.fromEntries(snap.pending.map((p) => [p.clientId, p.state]))
    expect(byId['c-a']).toBe('delivered')
    expect(byId['c-b']).not.toBe('delivered')
  })

  it('a follower that reads the file again (after its linger) gives no evidence twice', async () => {
    const { hc, home, service } = setup()
    home.write(turnLines('Earlier.', 'Yes.'))
    hc.snapshot([term({ labels: home.labels() })])
    const r = recorder(service)
    await service.snapshot('w1')
    await service.send('w1', { text: 'dup', clientId: 'c-1', mode: 'steer' })
    await service.send('w1', { text: 'dup', clientId: 'c-2', mode: 'steer' })
    await waitFor(() => hc.of('terminal.send').length === 2 || undefined)
    home.append(userLine('dup'))
    // the first follower reads the prompt: the older send is delivered
    await waitFor(() => r.events.some((e) => e.type === 'pending' && e.pending.some((p) => p.clientId === 'c-1' && p.state === 'delivered')) || undefined)
    r.off()
    await waitFor(() => service.info('w1')?.follower === null || undefined, 2_000, 'the linger to stop the follower')
    // the next snapshot opens the file again and decodes the same prompt again
    const snap = await service.snapshot('w1')
    expect(service.info('w1')?.follower?.state).toBe('open')
    expect(Object.fromEntries(snap.pending.map((p) => [p.clientId, p.state]))).toEqual({ 'c-1': 'delivered', 'c-2': 'accepted' })
    await new Promise((res) => setTimeout(res, 50))
    expect(Object.fromEntries((await service.snapshot('w1')).pending.map((p) => [p.clientId, p.state]))).toEqual({ 'c-1': 'delivered', 'c-2': 'accepted' })
  })

  it('emits worker events as the status changes, and holds a working → done report until the turn event', async () => {
    const { hc, service } = setup()
    hc.snapshot([term()])
    const r = recorder(service)
    hc.status('t1', 'working')
    hc.status('t1', 'done')
    const shown = () => r.events.filter((e) => e.type === 'worker').map((e) => e.type === 'worker' ? e.worker.status : '')
    await waitFor(() => shown().includes('working') || undefined)
    expect(shown().at(-1)).toBe('working')
    hc.emit('turn', 't1', { turn: 1, state: 'done' })
    expect(shown().at(-1)).toBe('done')
    expect(service.workers()[0]).toMatchObject({ status: 'done', turn: 1, unseen: true })
  })

  it('holds sends while hc is lost, shows every worker unknown, and sends nothing on its own when hc is back', async () => {
    const { hc, service } = setup()
    hc.snapshot([term()])
    const r = recorder(service)
    hc.lost('socket closed')
    expect(service.connected).toBe(false)
    expect(service.workers()[0]?.status).toBe('unknown')
    expect(r.events.at(-1)).toMatchObject({ type: 'worker', worker: { status: 'unknown' } })
    const receipt = await service.send('w1', { text: 'while down', clientId: 'c-down' })
    expect(receipt.state).toBe('held')
    hc.snapshot([term()])
    expect(service.connected).toBe(true)
    expect(service.workers()[0]?.status).toBe('idle')
    await sleep(30)
    expect(hc.of('terminal.send')).toHaveLength(0)
    // a new press of the same clientId sends it, once
    await service.send('w1', { text: 'while down', clientId: 'c-down' })
    await waitFor(() => hc.of('terminal.send').length === 1 || undefined)
  })

  it('an uncertain send (timeout after the write) is never sent again', async () => {
    const { hc, service } = setup()
    hc.snapshot([term()])
    hc.answer = (method) => {
      if (method === 'terminal.send') throw Object.assign(new Error('timed out'), { uncertain: true, kind: 'timeout' })
      return {}
    }
    const r = recorder(service)
    await service.send('w1', { text: 'maybe', clientId: 'c-maybe' })
    await waitFor(() => r.events.find((e) => e.type === 'pending' && e.pending[0]?.state === 'uncertain'))
    await service.send('w1', { text: 'maybe', clientId: 'c-maybe' })
    hc.status('t1', 'working')
    hc.status('t1', 'idle')
    hc.emit('turn', 't1', { turn: 1, state: 'idle' })
    await sleep(30)
    expect(hc.of('terminal.send')).toHaveLength(1)
  })

  it('markSeen writes herdr.seen = turn through terminal.label, and nothing when already seen', async () => {
    const { hc, service } = setup()
    hc.snapshot([term({ turn: 3 })])
    await service.markSeen('w1')
    expect(hc.of('terminal.label')).toEqual([{ method: 'terminal.label', params: { terminal: 't1', labels: { 'herdr.seen': '3' } } }])
    hc.emit('labels', 't1', { labels: { 'herdr.seen': '3' } })
    await service.markSeen('w1')
    expect(hc.of('terminal.label')).toHaveLength(1)
  })

  it('interrupt calls terminal.interrupt for the worker\'s terminal', async () => {
    const { hc, service } = setup()
    hc.snapshot([term()])
    await service.interrupt('w1')
    expect(hc.of('terminal.interrupt')[0]?.params).toEqual({ terminal: 't1' })
  })

  it('turns a status into a timed alert event, and a removed worker into gone', async () => {
    const alerts: string[] = []
    const { hc, service } = setup({ alerts: { timing: { short: 10, long: 10, longTurn: 0 } }, onAlert: (a) => alerts.push(`${a.worker} ${a.kind}`) })
    hc.snapshot([term()])
    const r = recorder(service)
    hc.status('t1', 'working')
    hc.status('t1', 'blocked', { kind: 'permission' })
    const alert = await waitFor(() => r.events.find((e) => e.type === 'alert'))
    expect(alert).toMatchObject({ type: 'alert', alert: { worker: 'w1', kind: 'blocked', blockedKind: 'permission' } })
    expect(alerts).toEqual(['w1 blocked'])
    hc.emit('removed', 't1', {})
    expect(r.events.at(-1)).toEqual({ type: 'gone' })
    expect(service.workers()).toEqual([])
  })
})

describe('approvals', () => {
  it('shows held cards in the snapshot, answers by id, and maps an unknown id to unknown_approval', async () => {
    const { hc, service, approvals } = withApprovals()
    hc.snapshot([term()])
    approvals.held.push({ id: 'a1', worker: 'w1', tool: 'Bash', title: 'Bash command', body: 'echo hi', at: 1 })
    const r = recorder(service)
    approvals.hooks.onChange('w1')
    expect(r.events.at(-1)).toEqual({ type: 'approvals', approvals: [expect.objectContaining({ id: 'a1', tool: 'Bash' })] })
    expect((await service.snapshot('w1')).approvals).toHaveLength(1)
    await service.answer('w1', 'a1', 'allow')
    await expect(service.answer('w1', 'a1', 'deny')).rejects.toMatchObject({ code: 'unknown_approval' })
    expect(approvals.calls).toContain('answer w1 a1 allow')
  })

  it('releases held requests when the status leaves blocked, and forgets the worker when it finishes', () => {
    const { hc, approvals } = withApprovals()
    hc.snapshot([term()])
    hc.status('t1', 'blocked', { kind: 'permission' })
    hc.status('t1', 'working')
    expect(approvals.calls).toContain('release w1 status left blocked')
    hc.emit('finished', 't1', { reason: 'exited', exit_code: 0, signal: null, finished_ms: 1 })
    expect(approvals.calls).toContain('forget w1')
  })

  it('a /clear told by the hook rebinds the worker to the session its process names now', async () => {
    const { hc, home, service, approvals } = withApprovals()
    home.write(turnLines('Before clear.', 'Old.'), SID)
    home.process(4242, SID)
    hc.snapshot([term({ labels: home.labels(SID) })])
    const r = recorder(service)
    const first = await service.snapshot('w1')
    expect(texts(first.conversation.turns)).toEqual(['Before clear.', 'Old.'])
    // Claude starts a new session in the same process; its session file names it
    home.write(turnLines('After clear.', 'New.'), SID2)
    home.process(4242, SID2)
    approvals.hooks.onCommand('w1', { name: 'clear', builtin: true })
    await waitFor(() => service.info('w1')?.binding?.sessionId === SID2 || undefined)
    await waitFor(() => r.conversation().some((e) => e.type === 'conversation' && e.change.verb === 'replace' && texts(e.change.turns).includes('After clear.')))
    const label = hc.of('terminal.label').at(-1)
    expect(label?.params).toMatchObject({ terminal: 't1', labels: { 'floor.chat.session': SID2, 'floor.chat.harness': 'claude' } })
    expect(texts((await service.snapshot('w1')).conversation.turns)).toEqual(['After clear.', 'New.'])
  })

  it('stops the hub when the service closes', async () => {
    const { service, approvals } = withApprovals()
    await service.close()
    expect(approvals.calls).toContain('stop')
    await expect(service.snapshot('w1')).rejects.toMatchObject({ code: 'unavailable' })
  })
})

describe('prepareLaunch and bind', () => {
  it('adds --session-id for claude and the private --settings, and returns the transcript ref', async () => {
    const { service, approvals, home } = withApprovals()
    const env = { CLAUDE_CONFIG_DIR: home.configDir, PATH: '/bin' }
    const out = await service.prepareLaunch({ argv: ['claude', '--model', 'haiku'], cwd: home.cwd, env, worker: 'w9' })
    expect(out.argv[0]).toBe('claude')
    expect(out.argv[1]).toBe('--settings')
    expect(out.argv.slice(3, 5)[0]).toBe('--session-id')
    expect(out.argv.slice(-2)).toEqual(['--model', 'haiku'])
    expect(out.binding).toMatchObject({ harness: 'claude', configDir: home.configDir, sessionId: out.argv[4] })
    expect(out.binding?.path).toBe(home.path(out.argv[4]))
    expect(out.env).toEqual(env)
    expect(approvals.calls).toEqual(['decorate w9 claude 1 -'])
  })

  it('decorates a wrapper (node fake-claude.mjs) where the caller says the agent\'s arguments start', async () => {
    const { service, approvals, home } = withApprovals()
    const out = await service.prepareLaunch({ harness: 'claude', argv: ['node', '/opt/fake-claude.mjs', '--x'], cwd: home.cwd, env: { CLAUDE_CONFIG_DIR: home.configDir }, worker: 'w9', argStart: 2, version: '2.1.331' })
    expect(out.argv.slice(0, 3)).toEqual(['node', '/opt/fake-claude.mjs', '--settings'])
    expect(out.argv[4]).toBe('--session-id')
    expect(out.argv.at(-1)).toBe('--x')
    expect(out.binding?.sessionId).toBe(out.argv[5])
    expect(approvals.calls).toEqual(['decorate w9 claude 2 2.1.331'])
  })

  it('leaves another harness\'s argv alone and never throws into a launch', async () => {
    const { service, approvals } = withApprovals()
    const plain = await service.prepareLaunch({ argv: ['bash', '-l'], cwd: '/tmp', env: {}, worker: 'w8' })
    // no reader takes bash; the approvals double still sees it (the real hub leaves a harness it has no adapter for)
    expect(plain.binding).toBeUndefined()
    expect(plain.argv.filter((a) => a === '--session-id')).toEqual([])
    approvals.throws = true
    const given = { argv: ['claude'], cwd: '/tmp', env: { A: '1' }, worker: 'w7' }
    const out = await service.prepareLaunch(given)
    expect(out).toEqual({ argv: ['claude'], env: { A: '1' } })
    expect(await service.prepareLaunch({ ...given, argStart: 5 })).toEqual({ argv: ['claude'], env: { A: '1' } })
  })

  it('bind writes the floor.chat labels and the worker is bound to that ref when it shows up', async () => {
    const { hc, home, service } = setup()
    const out = await service.prepareLaunch({ argv: ['claude'], cwd: home.cwd, env: { CLAUDE_CONFIG_DIR: home.configDir }, worker: 'w1' })
    const ref = out.binding as TranscriptRef
    await service.bind('w1', ref)
    expect(hc.of('terminal.label')[0]?.params).toEqual({ terminal: 'w1', labels: { 'floor.chat.harness': 'claude', 'floor.chat.session': ref.sessionId, 'floor.chat.config': home.configDir } })
    home.write(turnLines('Launched.', 'Bound.'), ref.sessionId)
    hc.snapshot([term()])
    const snap = await service.snapshot('w1')
    expect(snap.worker.bound).toBe(true)
    expect(texts(snap.conversation.turns)).toEqual(['Launched.', 'Bound.'])
  })

  it('bind never throws, even when hc refuses the label write', async () => {
    const { hc, service, logs } = setup()
    hc.answer = () => { throw Object.assign(new Error('nope'), { kind: 'not_found', uncertain: false }) }
    await expect(service.bind('w1', { harness: 'claude', path: '/x.jsonl', sessionId: SID })).resolves.toBeUndefined()
    expect(logs.some((l) => l.includes('bind of w1 failed'))).toBe(true)
  })
})
