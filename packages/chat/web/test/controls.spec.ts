// The page's steer, queue and cancel controls (plan P3 C14): the composer buttons, the pending list's Cancel and Send
// again, the interrupt flow (ask, confirm, POST, Stopped on the reader's stop mark), the fixture's scripted paths and the
// POST cancel route. Pure logic plus node:http on 127.0.0.1 port 0 against FixtureChatApi; the stop-mark cases read the
// projected turns of reader-claude's golden interrupted-tool-use transcript.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { ChatApi, ChatEvent, PendingSend, WorkerCard } from '@factory-floor/chat-model/api'
import type { ConversationTurn } from '@factory-floor/chat-model/protocol'
import {
  ACTION_LABELS, CONFIRM_MS, IDLE_INTERRUPT, STOP_TAIL, afterSend, cancelNote, composerButtons, confirmInterrupt,
  dismissInterrupt, expireInterrupt, interruptAnswered, interruptLine, interruptOutcome, keySend, observeInterrupt,
  pendingActions, pressInterrupt, sendBody, stopMarks, type InterruptState,
} from '../src/client/controls.ts'
import { applyEvent, fromSnapshot } from '../src/client/reducer.ts'
import { isOpenSend, pendingLabel } from '../src/client/view.ts'
import { FixtureChatApi } from '../src/dev/fixture-api.ts'
import { call, fakeAssets, postJson, serve, waitFor } from './helpers.ts'
import type { Running } from './helpers.ts'

const GOLDEN = fileURLToPath(new URL('../../reader-claude/fixtures/golden/', import.meta.url))
/** Run the full suite; [Request interrupted by user for tool use]; a new prompt; its answer (5 turns, Stopped is #2). */
const interrupted: ConversationTurn[] = JSON.parse(readFileSync(GOLDEN + 'interrupted-tool-use.turns.json', 'utf8'))

const card = (patch: Partial<WorkerCard> = {}): WorkerCard =>
  ({ worker: 'w', id: 't1', status: 'idle', turn: 1, seenTurn: 1, unseen: false, bound: true, ...patch })
const pend = (state: PendingSend['state'], patch: Partial<PendingSend> = {}): PendingSend => ({ clientId: 'c', text: 'x', state, at: 1, ...patch })
const stopTurn = (ts: string): ConversationTurn => ({ role: 'user', ts, parts: [{ kind: 'notice', text: 'Stopped', source: 'stopped' }] })
const userTurn = (ts: string, text = 'hi'): ConversationTurn => ({ role: 'user', ts, parts: [{ kind: 'text', text }] })

describe('composer buttons', () => {
  it('reads Send, and Queue while the worker works; Steer is there for both', () => {
    const idle = composerButtons(card({ status: 'idle' }), { gone: false, posting: false })
    expect([idle.send.label, idle.send.disabled, idle.steer.disabled, idle.interrupt.disabled]).toEqual(['Send', false, false, false])
    const working = composerButtons(card({ status: 'working' }), { gone: false, posting: false })
    expect([working.send.label, working.send.disabled, working.steer.disabled]).toEqual(['Queue', false, false])
    expect(working.steer.title).toMatch(/running turn/)
    expect(working.send.title).toMatch(/turn to end/)
  })

  it('disables Steer on a blocked worker (Send is held there), and everything on an ended one', () => {
    const blocked = composerButtons(card({ status: 'blocked' }), { gone: false, posting: false })
    expect([blocked.send.disabled, blocked.steer.disabled, blocked.interrupt.disabled]).toEqual([false, true, false])
    expect(blocked.send.title).toMatch(/Held/)
    for (const b of [composerButtons(card({ status: 'closed' }), { gone: false, posting: false }), composerButtons(card(), { gone: true, posting: false })]) {
      expect([b.send.disabled, b.steer.disabled, b.interrupt.disabled]).toEqual([true, true, true])
    }
  })

  it('disables Send and Steer while a send POST is in flight, not Interrupt', () => {
    const b = composerButtons(card({ status: 'working' }), { gone: false, posting: true })
    expect([b.send.disabled, b.steer.disabled, b.interrupt.disabled]).toEqual([true, true, false])
  })

  it('Ctrl+Enter sends, Ctrl+Shift+Enter steers, plain Enter types', () => {
    const k = (key: string, ctrlKey = false, shiftKey = false, metaKey = false) => keySend({ key, ctrlKey, shiftKey, metaKey })
    expect([k('Enter', true), k('Enter', true, true), k('Enter', false, false, true), k('Enter'), k('Enter', false, true), k('a', true)])
      .toEqual(['auto', 'steer', 'auto', null, null, null])
  })

  it('a send body carries mode only for steer, as the page sent before C14', () => {
    expect(sendBody('x', 'c1', 'auto')).toEqual({ text: 'x', clientId: 'c1' })
    expect(sendBody('x', 'c1', undefined)).toEqual({ text: 'x', clientId: 'c1' })
    expect(sendBody('x', 'c1', 'steer')).toEqual({ text: 'x', clientId: 'c1', mode: 'steer' })
  })
})

describe('the pending list', () => {
  it('offers Cancel on what was never typed, Send again on held items, and nothing on what the terminal took', () => {
    const states: PendingSend['state'][] = ['queued', 'held', 'sending', 'accepted', 'agent-queued', 'delivered', 'refused', 'uncertain']
    expect(Object.fromEntries(states.map((s) => [s, pendingActions(pend(s))]))).toEqual({
      queued: ['cancel'], held: ['resend', 'cancel'], sending: [], accepted: [], 'agent-queued': [], delivered: [], refused: [], uncertain: [],
    })
    expect(ACTION_LABELS).toEqual({ resend: 'Send again', cancel: 'Cancel' })
  })

  it('names the agent-queued state and marks steer items; agent-queued is still open', () => {
    expect(pendingLabel(pend('agent-queued', { mode: 'steer' }))).toBe('steer · queued in the agent: it takes it at its next step')
    expect(pendingLabel(pend('accepted', { reason: 'agent-queue-cleared' }))).toBe('accepted by the terminal (agent-queue-cleared)')
    expect(pendingLabel(pend('queued'))).toBe('queued')
    expect([isOpenSend('agent-queued'), isOpenSend('delivered')]).toEqual([true, false])
  })

  it('words each cancel answer', () => {
    expect(cancelNote({ status: 200 })).toBe('Cancelled before it was sent.')
    expect(cancelNote({ status: 409, error: 'not_cancellable' })).toMatch(/Too late/)
    expect(cancelNote({ status: 503, error: 'unavailable' })).toMatch(/not available/)
    expect(cancelNote({ status: 403, error: 'forbidden' })).toBe('Cancel failed (forbidden).')
    expect(cancelNote('dropped')).toMatch(/connection dropped/)
  })
})

describe('interrupt: ask, confirm, then Stopped on the stop mark', () => {
  const before = interrupted.slice(0, 2) // the prompt and the running tool, before the interrupt
  const run = (s: InterruptState, ...steps: ((s: InterruptState) => InterruptState)[]) => steps.reduce((acc, f) => f(acc), s)

  it('finds the golden transcript\'s stop mark, and only stop notices count', () => {
    expect(stopMarks(interrupted, 10)).toEqual(['2026-11-26T02:00:05.000Z#0'])
    expect(stopMarks(before)).toEqual([])
    expect(stopMarks([userTurn('a', 'Stopped'), { role: 'assistant', ts: 'b', parts: [{ kind: 'notice', text: 'Stopped', source: 'stopped' }] }])).toEqual([])
    expect(stopMarks([stopTurn('t'), stopTurn('t')])).toEqual(['t#0', 't#1'])
  })

  it('a press asks first; Keep going or no answer within CONFIRM_MS sends nothing', () => {
    const asking = pressInterrupt(IDLE_INTERRUPT, 1_000)
    expect(asking).toEqual({ phase: 'confirming', since: 1_000 })
    expect(interruptLine(asking)).toBe('Stop the running turn?')
    expect(pressInterrupt(asking, 2_000)).toBe(asking)
    expect(dismissInterrupt(asking)).toBe(IDLE_INTERRUPT)
    expect(expireInterrupt(asking, 1_000 + CONFIRM_MS - 1)).toBe(asking)
    expect(expireInterrupt(asking, 1_000 + CONFIRM_MS)).toBe(IDLE_INTERRUPT)
    expect(confirmInterrupt(IDLE_INTERRUPT, before)).toBe(IDLE_INTERRUPT) // confirm without asking does nothing
  })

  it('confirm, answer, then the reader\'s stop mark: Interrupting, waiting, Stopped', () => {
    let s = run(IDLE_INTERRUPT, (x) => pressInterrupt(x, 0), (x) => confirmInterrupt(x, before))
    expect(s.phase).toBe('sending')
    expect(interruptLine(s)).toBe('Interrupting…')
    expect(pressInterrupt(s, 5)).toBe(s) // no second request while one is in flight
    s = interruptAnswered(s, interruptOutcome({ status: 200 }))
    expect(interruptLine(s)).toMatch(/waiting for the stop mark/)
    expect(observeInterrupt(s, before, 'working')).toBe(s) // the worker still works and no mark yet
    s = observeInterrupt(s, interrupted.slice(0, 3), 'working')
    expect(s).toEqual({ phase: 'stopped' })
    expect(interruptLine(s)).toBe('Stopped.')
    expect(afterSend(s)).toBe(IDLE_INTERRUPT)
  })

  it('a stop mark that arrives before the POST answers wins; the late answer keeps Stopped', () => {
    let s = run(IDLE_INTERRUPT, (x) => pressInterrupt(x, 0), (x) => confirmInterrupt(x, before))
    s = observeInterrupt(s, interrupted.slice(0, 3), 'idle')
    expect(s.phase).toBe('stopped')
    expect(interruptAnswered(s, interruptOutcome('dropped'))).toEqual({ phase: 'stopped' })
  })

  it('a stop mark already shown when the person confirmed is not this interrupt\'s', () => {
    const shown = interrupted.slice(0, 3)
    const s = run(IDLE_INTERRUPT, (x) => pressInterrupt(x, 0), (x) => confirmInterrupt(x, shown), (x) => interruptAnswered(x, { ok: true }))
    expect(observeInterrupt(s, [...shown, userTurn('2026-11-26T02:00:08.000Z')], 'working').phase).toBe('sent')
    expect(observeInterrupt(s, [...shown, userTurn('2026-11-26T02:00:08.000Z'), stopTurn('2026-11-26T02:00:09.000Z')], 'idle').phase).toBe('stopped')
  })

  it('an older page loaded meanwhile (Load earlier) brings no new stop', () => {
    const recent = [userTurn('2026-11-26T03:00:00.000Z'), { role: 'assistant', ts: '2026-11-26T03:00:01.000Z', parts: [] } as ConversationTurn]
    const s = run(IDLE_INTERRUPT, (x) => pressInterrupt(x, 0), (x) => confirmInterrupt(x, recent), (x) => interruptAnswered(x, { ok: true }))
    const withOlder = [userTurn('2026-11-26T02:59:00.000Z'), stopTurn('2026-11-26T02:59:30.000Z'), ...recent]
    expect(withOlder.length).toBeLessThanOrEqual(STOP_TAIL)
    expect(observeInterrupt(s, withOlder, 'working').phase).toBe('sent')
  })

  it('two stops in a row show as one notice: Stopped once the worker is idle and the newest turn is the stop', () => {
    const shown = interrupted.slice(0, 3) // ends with a stop mark already
    const s = run(IDLE_INTERRUPT, (x) => pressInterrupt(x, 0), (x) => confirmInterrupt(x, shown), (x) => interruptAnswered(x, { ok: true }))
    expect(observeInterrupt(s, shown, 'working').phase).toBe('sent')
    expect(observeInterrupt(s, shown, 'idle').phase).toBe('stopped')
  })

  it('no stop mark, and the worker settles on a newer answer: the line says nothing was running to stop (I2 run 1)', () => {
    // I2 measured it with haiku: the model put its sleep in the background, the turn ended, OSC 7501 kept saying working
    // ("1 shell still running"), the person interrupted, and the next answer came 90 s later with no stop mark.
    const shown = [userTurn('2026-11-26T03:06:58.436Z'), { role: 'assistant', ts: '2026-11-26T03:06:59.539Z', end_ts: '2026-11-26T03:07:01.000Z', parts: [] } as ConversationTurn]
    let s = run(IDLE_INTERRUPT, (x) => pressInterrupt(x, 0), (x) => confirmInterrupt(x, shown), (x) => interruptAnswered(x, { ok: true }))
    expect(s.phase).toBe('sent')
    expect(observeInterrupt(s, shown, 'idle').phase).toBe('sent') // the turn that ran when the person confirmed is not an answer
    const later = [...shown, userTurn('2026-11-26T03:08:29.000Z'), { role: 'assistant', ts: '2026-11-26T03:08:30.000Z', parts: [] } as ConversationTurn]
    expect(observeInterrupt(s, later, 'working').phase).toBe('sent')
    s = observeInterrupt(s, later, 'done')
    expect(s.phase).toBe('ended')
    expect(interruptLine(s)).toBe('The turn ended with no stop mark: nothing was running to stop.')
    expect(observeInterrupt(s, [...later, stopTurn('2026-11-26T03:08:31.000Z')], 'idle')).toEqual({ phase: 'stopped' })
    expect(afterSend(s)).toBe(IDLE_INTERRUPT)
  })

  it('a new send clears a wait for a stop mark, as it clears Stopped', () => {
    const s = run(IDLE_INTERRUPT, (x) => pressInterrupt(x, 0), (x) => confirmInterrupt(x, interrupted.slice(0, 2)), (x) => interruptAnswered(x, { ok: true }))
    expect(s.phase).toBe('sent')
    expect(afterSend(s)).toBe(IDLE_INTERRUPT)
    expect(afterSend(pressInterrupt(IDLE_INTERRUPT, 0)).phase).toBe('confirming') // a question still open stays
  })

  it('a refusal (4xx, 503) did not reach the worker and ignores marks; a drop or a 5xx may have, and a mark settles it', () => {
    expect(interruptOutcome({ status: 404, error: 'unknown_worker' })).toEqual({ ok: false, reason: 'unknown_worker', maybeSent: false })
    expect(interruptOutcome({ status: 503, error: 'unavailable' })).toEqual({ ok: false, reason: 'unavailable', maybeSent: false })
    expect(interruptOutcome({ status: 500, error: 'internal' })).toEqual({ ok: false, reason: 'internal', maybeSent: true })
    const start = run(IDLE_INTERRUPT, (x) => pressInterrupt(x, 0), (x) => confirmInterrupt(x, before))
    const refused = interruptAnswered(start, interruptOutcome({ status: 503, error: 'unavailable' }))
    expect(interruptLine(refused)).toBe('Interrupt failed (unavailable).')
    expect(observeInterrupt(refused, interrupted, 'idle')).toBe(refused)
    const dropped = interruptAnswered(start, interruptOutcome('dropped'))
    expect(interruptLine(dropped)).toBe('Interrupt: the connection dropped; it may have reached the worker.')
    expect(observeInterrupt(dropped, interrupted.slice(0, 3), 'idle').phase).toBe('stopped')
    expect(pressInterrupt(dropped, 9).phase).toBe('confirming') // a person may press again; nothing presses for them
  })
})

describe('the fixture plays the controls', () => {
  let api: FixtureChatApi
  beforeEach(() => {
    api?.close()
  })

  it('a steer send walks accepted, agent-queued, delivered (autoplay)', async () => {
    api = new FixtureChatApi({ autoplay: true, stepMs: 1 })
    const seen: string[] = []
    api.follow('demo', (ev: ChatEvent) => {
      if (ev.type === 'pending') for (const p of ev.pending) if (p.clientId === 's1' && seen.at(-1) !== p.state) seen.push(p.state)
    })
    expect(await api.send('demo', { text: 'say hello', clientId: 's1', mode: 'steer' })).toEqual({ clientId: 's1', state: 'accepted' })
    await waitFor(() => seen.includes('delivered'))
    expect(seen).toEqual(['accepted', 'agent-queued', 'delivered'])
  })

  it('a send to a blocked worker is held; Send again while blocked stays held; Cancel takes it back', async () => {
    api = new FixtureChatApi()
    expect(await api.send('busy', { text: 'next', clientId: 'h1', mode: 'steer' })).toEqual({ clientId: 'h1', state: 'held', reason: 'blocked' })
    expect(await api.send('busy', { text: 'next', clientId: 'h1' })).toEqual({ clientId: 'h1', state: 'held', reason: 'blocked' })
    expect((await api.snapshot('busy')).pending).toEqual([expect.objectContaining({ clientId: 'h1', state: 'held', mode: 'steer' })])
    expect(await api.cancel('busy', 'h1')).toBe(true)
    expect((await api.snapshot('busy')).pending).toEqual([])
    expect(await api.cancel('busy', 'h1')).toBe(false)
  })

  it('a held item pressed again once the worker is free is taken; a typed one cannot be cancelled', async () => {
    api = new FixtureChatApi()
    await api.send('busy', { text: 'next', clientId: 'h2' })
    api.setWorker('busy', { status: 'working', blockedKind: undefined })
    expect(await api.send('busy', { text: 'next', clientId: 'h2' })).toEqual({ clientId: 'h2', state: 'accepted' })
    expect(await api.send('busy', { text: 'next', clientId: 'h2' })).toEqual({ clientId: 'h2', state: 'accepted' }) // a replay
    expect(await api.cancel('busy', 'h2')).toBe(false)
  })

  it('interrupt of a working worker adds the Stopped notice, which the page reads as Stopped', async () => {
    api = new FixtureChatApi()
    api.setWorker('demo', { status: 'working' })
    let state = fromSnapshot(await api.snapshot('demo'))
    api.follow('demo', (ev) => {
      state = applyEvent(state, ev)
    })
    let s = run2(IDLE_INTERRUPT, state.turns)
    await api.interrupt('demo')
    s = interruptAnswered(s, { ok: true })
    s = observeInterrupt(s, state.turns, state.worker.status)
    expect(s).toEqual({ phase: 'stopped' })
    expect(state.turns.at(-1)?.parts).toEqual([{ kind: 'notice', text: 'Stopped', source: 'stopped' }])
    expect(state.worker.status).toBe('idle')
  })

  function run2(s: InterruptState, turns: readonly ConversationTurn[]): InterruptState {
    return confirmInterrupt(pressInterrupt(s, 0), turns)
  }
})

describe('POST /chat/api/<worker>/cancel', () => {
  let api: FixtureChatApi
  let srv: Running
  beforeAll(async () => {
    api = new FixtureChatApi()
    srv = await serve(api, { assetsDir: fakeAssets() })
  })
  afterAll(async () => {
    await srv.close()
  })

  it('takes back a held send (200), then answers 409 for it and for a typed send', async () => {
    await api.send('busy', { text: 'later', clientId: 'p1' })
    const ok = await postJson(srv.port, '/chat/api/busy/cancel', { clientId: 'p1' })
    expect([ok.status, ok.json()]).toEqual([200, { ok: true }])
    expect(api.calls.at(-1)).toEqual({ method: 'cancel', worker: 'busy', args: { clientId: 'p1' } })
    const again = await postJson(srv.port, '/chat/api/busy/cancel', { clientId: 'p1' })
    expect([again.status, again.json()]).toEqual([409, { error: 'not_cancellable' }])
    await api.send('demo', { text: 'typed', clientId: 'p2' })
    expect((await postJson(srv.port, '/chat/api/demo/cancel', { clientId: 'p2' })).status).toBe(409)
  })

  it('checks the clientId, the worker and the POST guard', async () => {
    expect((await postJson(srv.port, '/chat/api/demo/cancel', {})).json()).toEqual({ error: 'bad_client_id' })
    expect((await postJson(srv.port, '/chat/api/demo/cancel', { clientId: 'has space' })).status).toBe(400)
    expect((await postJson(srv.port, '/chat/api/nobody/cancel', { clientId: 'p3' })).status).toBe(404)
    const unguarded = await call(srv.port, { method: 'POST', path: '/chat/api/demo/cancel', headers: { 'content-type': 'application/json' }, body: '{"clientId":"p3"}' })
    expect(unguarded.status).toBe(403)
    expect((await call(srv.port, { path: '/chat/api/demo/cancel' })).status).toBe(405)
  })

  it('answers 503 for a ChatApi without cancel', async () => {
    const bare = new FixtureChatApi()
    const noCancel: ChatApi = {
      workers: () => bare.workers(),
      snapshot: (w, o) => bare.snapshot(w, o),
      follow: (w, f) => bare.follow(w, f),
      send: (w, r) => bare.send(w, r),
      interrupt: (w) => bare.interrupt(w),
      answer: (w, a, d) => bare.answer(w, a, d),
      markSeen: (w) => bare.markSeen(w),
    }
    const s2 = await serve(noCancel, { assetsDir: fakeAssets() })
    try {
      const r = await postJson(s2.port, '/chat/api/busy/cancel', { clientId: 'p4' })
      expect([r.status, r.json()]).toEqual([503, { error: 'unavailable' }])
    } finally {
      await s2.close()
    }
  })
})
