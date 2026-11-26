// Contract (Y28): how what a ChatApi throws becomes an HTTP answer (src/errors.ts, through the handler). A mapped code
// gives its status and only its public word; anything else is 500 `internal`, logged, with nothing leaked. An unknown
// send outcome must never read as a refusal, because the page treats a 4xx as refused (the text stays in the box and
// the person may send it again) and a 5xx as uncertain (never retried).
import { describe, expect, it } from 'vitest'
import { CHAT_MESSAGE_MAX } from '@factory-floor/chat-model/api'
import { ChatError, HistoryChangedError, UnknownWorkerError } from '../../src/index.ts'
import { FixtureChatApi } from '../../src/dev/fixture-api.ts'
import { fakeAssets } from '../helpers.ts'
import { GOOD_BODY, hcError, openEvents, pageHeaders, raw, serveContract, throwing } from './support.ts'

const SECRET = 'secret-detail /work/private/keyfile line 7'

/** Every mapped word with its status (the table in src/errors.ts), each thrown three ways. */
const MAPPED: [string, number][] = [
  ['history_changed', 409],
  ['conflict', 409],
  ['unknown_worker', 404],
  ['unknown_approval', 404],
  ['not_found', 404],
  ['bad_request', 400],
  ['unavailable', 503],
]

async function snapshotWith(thrown: unknown) {
  const s = await serveContract(throwing('snapshot', thrown), { assetsDir: fakeAssets() })
  try {
    const r = await raw(s.port, { path: '/chat/api/demo/snapshot', headers: { host: `127.0.0.1:${s.port}` } })
    return { r, logs: s.logs }
  } finally {
    await s.close()
  }
}

async function postWith(method: 'send' | 'answer' | 'interrupt' | 'markSeen', thrown: unknown, path: string) {
  const s = await serveContract(throwing(method, thrown), { assetsDir: fakeAssets() })
  try {
    const r = await raw(s.port, { method: 'POST', path, headers: pageHeaders(s.port), body: GOOD_BODY })
    return { r, logs: s.logs }
  } finally {
    await s.close()
  }
}

describe('mapped errors', () => {
  it.each(MAPPED)('a thrown code %s answers %i with only that word, by ChatError, by hc kind and by a plain code', async (word, status) => {
    const forms = [new ChatError(word, SECRET), hcError(word, false, SECRET), Object.assign(new Error(SECRET), { code: word })]
    for (const thrown of forms) {
      const { r, logs } = await snapshotWith(thrown)
      expect(r.status).toBe(status)
      expect(r.body).toBe(JSON.stringify({ error: word }))
      expect(logs).toEqual([])
    }
  })

  it('maps the two named classes by class and by name alone (an error from another copy of the module)', async () => {
    for (const thrown of [new HistoryChangedError(SECRET), Object.assign(new Error(SECRET), { name: 'HistoryChangedError' })]) {
      const { r } = await snapshotWith(thrown)
      expect(r.status).toBe(409)
      expect(r.json()).toEqual({ error: 'history_changed' })
    }
    for (const thrown of [new UnknownWorkerError('demo'), Object.assign(new Error(SECRET), { name: 'UnknownWorkerError' })]) {
      const { r } = await snapshotWith(thrown)
      expect(r.status).toBe(404)
      expect(r.json()).toEqual({ error: 'unknown_worker' })
    }
  })

  it('maps the same errors the same way on every POST route', async () => {
    const routes = [['send', '/chat/api/demo/send'], ['interrupt', '/chat/api/demo/interrupt'], ['markSeen', '/chat/api/demo/seen'], ['answer', '/chat/api/busy/approvals/ap-1']] as const
    for (const [method, path] of routes) {
      for (const [word, status] of [['unavailable', 503], ['unknown_approval', 404], ['conflict', 409]] as const) {
        const { r } = await postWith(method, new ChatError(word, SECRET), path)
        expect(r.status, `${method} ${word}`).toBe(status)
        expect(r.body).toBe(JSON.stringify({ error: word }))
      }
    }
  })
})

describe('unmapped errors', () => {
  it('anything else is 500 internal: no message, no stack, no code leaks, and the failure is logged', async () => {
    const odd = [new Error(SECRET), new TypeError(SECRET), hcError('blocked', false, SECRET), Object.assign(new Error(SECRET), { code: 'EACCES' }), SECRET, null, undefined, 42, { message: SECRET }]
    for (const thrown of odd) {
      const { r, logs } = await snapshotWith(thrown)
      expect(r.status, String(thrown)).toBe(500)
      expect(r.body).toBe('{"error":"internal"}')
      expect(r.body).not.toContain('secret')
      expect(logs.length, String(thrown)).toBe(1)
      expect(logs[0]).toMatch(/^chat-web: snapshot demo failed: /)
    }
  })

  it('a throwing workers() is 500 internal on the index, the page, the workers list and every worker route', async () => {
    const s = await serveContract(throwing('workers', new Error(SECRET)), { assetsDir: fakeAssets() })
    try {
      const routes: [string, string][] = [['GET', '/chat/'], ['GET', '/chat/demo'], ['GET', '/chat/api/workers'], ['GET', '/chat/api/demo/snapshot'], ['POST', '/chat/api/demo/send']]
      for (const [method, path] of routes) {
        const r = await raw(s.port, { method, path, headers: pageHeaders(s.port), body: method === 'POST' ? GOOD_BODY : undefined })
        expect(r.status, path).toBe(500)
        expect(r.json()).toEqual({ error: 'internal' })
      }
    } finally {
      await s.close()
    }
  })

  it('a follow() that throws opens the stream, then sends event: error follow_failed and ends it', async () => {
    const s = await serveContract(throwing('follow', new Error(SECRET)), { assetsDir: fakeAssets() })
    try {
      const ev = await openEvents(s.port, '/chat/api/demo/events')
      await ev.until((x) => x.ended())
      const named = ev.frames().filter((f) => f.event !== null).map((f) => [f.event, f.data])
      expect(named).toEqual([
        ['ready', JSON.stringify({ worker: 'demo', resync: false, lastEventId: null })],
        ['error', JSON.stringify({ error: 'follow_failed' })],
      ])
      expect(ev.text()).not.toContain('secret')
    } finally {
      await s.close()
    }
  })
})

describe('send outcomes', () => {
  it('a refusal the api returns as a receipt is a 200 carrying that receipt, not an HTTP error', async () => {
    const api = new FixtureChatApi()
    api.setWorker('demo', { status: 'closed' })
    const s = await serveContract(api, { assetsDir: fakeAssets() })
    try {
      const r = await raw(s.port, { method: 'POST', path: '/chat/api/demo/send', headers: pageHeaders(s.port), body: GOOD_BODY })
      expect(r.status).toBe(200)
      expect(r.json()).toEqual({ clientId: 'c-contract', state: 'refused', reason: 'closed' })
    } finally {
      await s.close()
    }
  })

  it('an hc failure after the write (uncertain, kind timeout, closed or aborted) is a 5xx, so the page says uncertain', async () => {
    for (const kind of ['timeout', 'closed', 'aborted', 'no_core']) {
      const { r } = await postWith('send', hcError(kind, true, SECRET), '/chat/api/demo/send')
      expect(r.status, kind).toBeGreaterThanOrEqual(500)
      expect(r.body).not.toContain('secret')
    }
  })

  // GAPS.md 1: errorStatus reads code and kind but never `uncertain`, so an uncertain error whose kind is a mapped
  // 4xx word answers 4xx, which the page shows as refused.
  it.fails('an uncertain send error is a 5xx whatever its kind (never shown as refused)', async () => {
    for (const kind of ['conflict', 'not_found', 'bad_request', 'unknown_worker']) {
      const { r } = await postWith('send', hcError(kind, true), '/chat/api/demo/send')
      expect(r.status, kind).toBeGreaterThanOrEqual(500)
    }
  })

  it('text of exactly CHAT_MESSAGE_MAX characters reaches the api; one more is 400 PROMPT_REFUSED and does not', async () => {
    const api = new FixtureChatApi()
    const s = await serveContract(api, { assetsDir: fakeAssets() })
    try {
      const send = (text: string, clientId: string) =>
        raw(s.port, { method: 'POST', path: '/chat/api/demo/send', headers: pageHeaders(s.port), body: JSON.stringify({ text, clientId }) })
      const ok = await send('m'.repeat(CHAT_MESSAGE_MAX), 'c-max')
      expect(ok.status).toBe(200)
      expect(api.calls.filter((c) => c.method === 'send')).toHaveLength(1)
      const over = await send('m'.repeat(CHAT_MESSAGE_MAX + 1), 'c-over')
      expect(over.status).toBe(400)
      expect(over.json()).toEqual({ clientId: 'c-over', state: 'refused', reason: 'PROMPT_REFUSED' })
      expect(api.calls.filter((c) => c.method === 'send')).toHaveLength(1)
    } finally {
      await s.close()
    }
  })
})

describe('stale paging cursors', () => {
  it('a cursor from before a replace (a new history) is 409 history_changed; the new cursor works', async () => {
    const api = new FixtureChatApi()
    const s = await serveContract(api, { assetsDir: fakeAssets() })
    try {
      const at = (q: string) => raw(s.port, { path: `/chat/api/demo/snapshot${q}`, headers: { host: `127.0.0.1:${s.port}` } })
      const first = (await at('')).json()
      expect(typeof first.conversation.cursor).toBe('string')
      expect((await at(`?before=${encodeURIComponent(first.conversation.cursor)}`)).status).toBe(200)
      const many = Array.from({ length: 30 }, (_, i) => ({ role: 'user' as const, ts: `2026-11-26T03:${String(i).padStart(2, '0')}:00.000Z`, parts: [{ kind: 'text' as const, text: `r${i}` }] }))
      api.pushChange('demo', { verb: 'replace', turns: many })
      const stale = await at(`?before=${encodeURIComponent(first.conversation.cursor)}`)
      expect(stale.status).toBe(409)
      expect(stale.json()).toEqual({ error: 'history_changed' })
      const fresh = (await at('')).json()
      expect(fresh.conversation.history_id).not.toBe(first.conversation.history_id)
      expect((await at(`?before=${encodeURIComponent(fresh.conversation.cursor)}`)).status).toBe(200)
    } finally {
      await s.close()
    }
  })

  it('a cursor that names no history or a place past its end is 409; an empty or oversized one is 400 bad_cursor', async () => {
    const s = await serveContract(new FixtureChatApi(), { assetsDir: fakeAssets() })
    try {
      const at = (q: string) => raw(s.port, { path: `/chat/api/demo/snapshot?${q}`, headers: { host: `127.0.0.1:${s.port}` } })
      for (const before of ['garbage', 'h-t1-1:999', 'h-t9-1:3', ':', 'h-t1-1:']) {
        expect((await at(`before=${encodeURIComponent(before)}`)).status, before).toBe(409)
      }
      expect((await at('before=')).json()).toEqual({ error: 'bad_cursor' })
      expect((await at(`before=${'c'.repeat(1025)}`)).json()).toEqual({ error: 'bad_cursor' })
      for (const limit of ['0', '-1', '1.5', 'abc', '1001', '']) {
        expect((await at(`limit=${limit}`)).status, limit).toBe(400)
      }
    } finally {
      await s.close()
    }
  })
})
