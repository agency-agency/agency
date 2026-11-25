// FixtureChatApi: paging, the stale cursor, the scripted exchange the dev server plays, and the refused send.
import { afterEach, describe, expect, it } from 'vitest'
import type { ChatEvent } from '@factory-floor/chat-model/api'
import { FixtureChatApi } from '../src/dev/fixture-api.ts'
import { HistoryChangedError } from '../src/errors.ts'
import { applyEvent, fromSnapshot } from '../src/client/reducer.ts'
import { waitFor } from './helpers.ts'

let api: FixtureChatApi | undefined
afterEach(() => api?.close())

describe('FixtureChatApi', () => {
  it('pages back through the demo conversation to a null cursor', async () => {
    api = new FixtureChatApi({ pageSize: 20 })
    let snap = await api.snapshot('demo')
    let seen = snap.conversation.turns.length
    while (typeof snap.conversation.cursor === 'string') {
      snap = await api.snapshot('demo', { before: snap.conversation.cursor })
      seen += snap.conversation.turns.length
    }
    expect(seen).toBe(52)
    expect(snap.conversation.cursor).toBeNull()
  })

  it('throws HistoryChangedError for a cursor of an older history, UnknownWorkerError for a missing worker', async () => {
    api = new FixtureChatApi()
    const { conversation } = await api.snapshot('demo')
    api.pushChange('demo', { verb: 'replace', turns: [] })
    await expect(api.snapshot('demo', { before: conversation.cursor! })).rejects.toBeInstanceOf(HistoryChangedError)
    await expect(api.snapshot('nobody')).rejects.toMatchObject({ code: 'unknown_worker' })
  })

  it('autoplay: a send walks to delivered, appends the prompt and the answer, and ends done with an alert', async () => {
    api = new FixtureChatApi({ autoplay: true, stepMs: 1 })
    let state = fromSnapshot(await api.snapshot('demo'))
    const seen: ChatEvent[] = []
    api.follow('demo', (ev) => {
      seen.push(ev)
      state = applyEvent(state, ev)
    })
    const receipt = await api.send('demo', { text: 'say hello', clientId: 'c-1' })
    expect(receipt).toEqual({ clientId: 'c-1', state: 'accepted' })
    await waitFor(() => seen.some((e) => e.type === 'alert'))
    expect(seen.some((e) => e.type === 'pending' && e.pending.some((p) => p.state === 'delivered'))).toBe(true)
    expect(state.stale).toBe(false)
    const last = state.turns.at(-1)!
    expect(last.role).toBe('assistant')
    expect(JSON.stringify(last.parts)).toContain('Hello! This answer came from the **fixture**')
    expect(state.turns.at(-2)!.parts).toEqual([{ kind: 'text', text: 'say hello' }])
    expect(state.worker.status).toBe('done')
    expect(state.pending).toEqual([])
  })

  it('autoplay: "run echo hi" raises an approval; allow runs it and the tool result arrives', async () => {
    api = new FixtureChatApi({ autoplay: true, stepMs: 1 })
    let state = fromSnapshot(await api.snapshot('demo'))
    api.follow('demo', (ev) => {
      state = applyEvent(state, ev)
    })
    await api.send('demo', { text: 'run echo hi', clientId: 'c-2' })
    await waitFor(() => state.approvals.length === 1)
    expect(state.worker.status).toBe('blocked')
    expect(state.approvals[0]).toMatchObject({ tool: 'Bash', body: '$ echo hi' })
    await api.answer('demo', state.approvals[0]!.id, 'allow')
    await waitFor(() => state.worker.status === 'done')
    expect(state.approvals).toEqual([])
    const parts = state.turns.at(-1)!.parts
    expect(parts[0]).toMatchObject({ kind: 'tool', name: 'Bash', output: 'hi', state: 'ok' })
  })

  it('refuses a send to a closed worker and records every call', async () => {
    api = new FixtureChatApi()
    api.setWorker('demo', { status: 'closed' })
    expect(await api.send('demo', { text: 'x', clientId: 'c-3' })).toEqual({ clientId: 'c-3', state: 'refused', reason: 'closed' })
    await api.markSeen('demo')
    expect(api.calls.map((c) => c.method)).toEqual(['send', 'seen'])
  })
})
