// The /chat/<worker> page (plan P3 C8): 1 Render the snapshot, 2 Follow over SSE, 3 Send with a Send button and the
// pending list, 4 Approval cards. Vanilla DOM; the state lives in the pure reducer (src/client/reducer.ts).
import type { ApprovalCard, ChatEvent, ChatSnapshot, SendReceipt } from '@factory-floor/chat-model/api'
import {
  addLocalSend, applyEarlier, applyEvent, applyReceipt, fromSnapshot, needsSeen, resync, sendUncertain, shownPending,
} from '../src/client/reducer.ts'
import type { ViewState } from '../src/client/reducer.ts'
import { alertLine, emptyLine, headerLine } from '../src/client/view.ts'
import { TurnList, drawApprovals, drawPending, h } from './render.ts'
import { loadWords, wordsFailure } from './words.ts'

const root = document.getElementById('chat')
if (!root) throw new Error('chat: no #chat element')
const base = root.dataset.base ?? '/chat'
const worker = root.dataset.worker ?? ''
const api = `${base}/api/${encodeURIComponent(worker)}`

// The skeleton.
const header = h('p', 'header', `${worker} · loading`)
const link = h('p', 'connection')
const alerts = h('p', 'alerts')
const earlier = h('button', 'earlier', 'Load earlier')
earlier.type = 'button'
earlier.hidden = true
const list = new TurnList()
const empty = h('p', 'empty')
const approvals = h('section', 'approvals')
approvals.hidden = true
const pending = h('ul', 'pending')
pending.hidden = true
const form = h('form', 'composer')
const box = h('textarea')
box.name = 'text'
box.rows = 3
box.placeholder = 'Message (Ctrl+Enter sends)'
const sendButton = h('button', 'send', 'Send')
sendButton.type = 'submit'
const interruptButton = h('button', 'interrupt', 'Interrupt')
interruptButton.type = 'button'
const formNote = h('span', 'note')
const actions = h('div', 'actions')
actions.append(sendButton, interruptButton, formNote)
form.append(box, actions)
root.replaceChildren(header, link, alerts, earlier, list.el, empty, approvals, pending, form)

let state: ViewState | null = null
/** Events that arrived before the snapshot they follow; null once it is applied. */
let buffer: ChatEvent[] | null = []
let sending = false
let seenPosted = -1
let fetching = false

const atBottom = (): boolean => window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 48

async function post(path: string, body: unknown): Promise<{ status: number; json: Record<string, unknown> | null }> {
  const r = await fetch(`${api}/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-ff-chat': '1' },
    body: JSON.stringify(body),
    credentials: 'same-origin',
    cache: 'no-store',
  })
  let json: Record<string, unknown> | null = null
  try {
    json = (await r.json()) as Record<string, unknown>
  } catch {
    json = null
  }
  return { status: r.status, json }
}

function render(): void {
  if (!state) return
  const follow = atBottom()
  header.textContent = headerLine(state)
  header.dataset.status = state.worker.status
  const latest = state.alerts.at(-1)
  alerts.textContent = latest ? alertLine(latest) : ''
  alerts.hidden = latest === undefined
  earlier.hidden = typeof state.conversation.cursor !== 'string'
  list.update(state.turns, state.slots.rows.map((r) => r.key), state.worker.status, state.worker.status === 'working')
  const none = emptyLine(state)
  empty.textContent = none ?? ''
  empty.hidden = none === null
  drawApprovals(approvals, state.approvals, answer)
  drawPending(pending, shownPending(state))
  sendButton.disabled = sending || state.gone || state.worker.status === 'closed'
  interruptButton.disabled = state.gone || state.worker.status === 'closed'
  if (follow) window.scrollTo(0, document.documentElement.scrollHeight)
  maybeMarkSeen()
}

function dispatch(ev: ChatEvent): void {
  if (!state) return
  state = applyEvent(state, ev)
  if (ev.type === 'gone') {
    events.close()
    link.textContent = 'The worker is gone.'
  }
  render()
  if (state.stale) void refetch('events were lost')
}

async function refetch(why: string): Promise<void> {
  if (fetching) return
  fetching = true
  buffer = []
  link.textContent = why === 'start' ? '' : `refreshing (${why})`
  try {
    const r = await fetch(`${api}/snapshot`, { credentials: 'same-origin', cache: 'no-store' })
    if (r.status === 404) {
      link.textContent = 'No such worker (it may have ended).'
      return
    }
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    const snap = (await r.json()) as ChatSnapshot
    state = state ? resync(state, snap) : fromSnapshot(snap)
    const queued = buffer ?? []
    buffer = null
    for (const ev of queued) state = applyEvent(state, ev)
    link.textContent = wordsFailure() ? `Words did not load (${wordsFailure()}); prose is plain text.` : ''
    render()
    if (why === 'start') window.scrollTo(0, document.documentElement.scrollHeight)
  } catch (err) {
    link.textContent = `Could not load the conversation (${err instanceof Error ? err.message : String(err)}); retrying.`
    setTimeout(() => void refetch(why), 3000)
  } finally {
    fetching = false
  }
}

// Phase 2: follow. A `ready` after the first one is a reconnect: refetch, since events may have been missed.
const events = new EventSource(`${api}/events`)
let readies = 0
events.addEventListener('ready', () => {
  readies++
  link.textContent = ''
  if (readies > 1) void refetch('reconnected')
})
events.addEventListener('message', (m: MessageEvent<string>) => {
  let ev: ChatEvent
  try {
    ev = JSON.parse(m.data) as ChatEvent
  } catch {
    return
  }
  if (buffer !== null) buffer.push(ev)
  else dispatch(ev)
})
events.addEventListener('error', () => {
  link.textContent = events.readyState === EventSource.CLOSED ? 'Disconnected. Reload the page to follow again.' : 'Reconnecting…'
})

earlier.addEventListener('click', async () => {
  if (!state || typeof state.conversation.cursor !== 'string') return
  earlier.disabled = true
  try {
    const r = await fetch(`${api}/snapshot?before=${encodeURIComponent(state.conversation.cursor)}`, { credentials: 'same-origin', cache: 'no-store' })
    if (r.status === 409) return void refetch('history changed')
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    const page = (await r.json()) as ChatSnapshot
    const before = document.documentElement.scrollHeight
    state = applyEarlier(state, page)
    render()
    window.scrollBy(0, document.documentElement.scrollHeight - before)
    if (state.stale) void refetch('history changed')
  } catch (err) {
    link.textContent = `Could not load earlier turns (${err instanceof Error ? err.message : String(err)}).`
  } finally {
    earlier.disabled = false
  }
})

// Phase 3: send. The box is cleared only once the server took the message; an unknown outcome is never retried.
async function send(): Promise<void> {
  if (!state || sending) return
  const text = box.value
  if (text.trim() === '') return
  const clientId = crypto.randomUUID()
  sending = true
  state = addLocalSend(state, clientId, text, Date.now())
  formNote.textContent = ''
  render()
  try {
    const { status, json } = await post('send', { text, clientId })
    if (json && typeof json.state === 'string') {
      const receipt = json as unknown as SendReceipt
      state = applyReceipt(state, { ...receipt, clientId })
      if (receipt.state !== 'refused' && box.value === text) box.value = ''
      if (receipt.state === 'refused') formNote.textContent = `Refused${receipt.reason ? `: ${receipt.reason}` : ''}. The text is still in the box.`
    } else if (status >= 500) {
      state = sendUncertain(state, clientId, `HTTP ${status}`)
    } else {
      state = applyReceipt(state, { clientId, state: 'refused', reason: String(json?.error ?? `HTTP ${status}`) })
      formNote.textContent = `Refused (${String(json?.error ?? status)}).`
    }
  } catch {
    state = sendUncertain(state, clientId, 'the connection dropped')
  } finally {
    sending = false
    render()
  }
}
form.addEventListener('submit', (e) => {
  e.preventDefault()
  void send()
})
box.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault()
    void send()
  }
})
interruptButton.addEventListener('click', async () => {
  formNote.textContent = 'interrupting…'
  try {
    const { status, json } = await post('interrupt', {})
    formNote.textContent = status === 200 ? 'Interrupt sent.' : `Interrupt failed (${String(json?.error ?? status)}).`
  } catch {
    formNote.textContent = 'Interrupt: the connection dropped; it may have been sent.'
  }
})

// Phase 4: approvals. An explicit press only; the card stays until the server's approvals list drops it.
function answer(card: ApprovalCard, decision: 'allow' | 'deny', note: HTMLElement, buttons: HTMLButtonElement[]): void {
  for (const b of buttons) b.disabled = true
  note.textContent = decision === 'allow' ? 'allowing…' : 'denying…'
  post(`approvals/${encodeURIComponent(card.id)}`, { decision }).then(
    ({ status, json }) => {
      if (status === 200) note.textContent = decision === 'allow' ? 'allowed' : 'denied'
      else {
        note.textContent = `failed (${String(json?.error ?? status)})`
        for (const b of buttons) b.disabled = false
      }
    },
    () => {
      note.textContent = 'the connection dropped; the answer may have reached the worker'
    },
  )
}

// Seen: when the page is visible and scrolled to the end.
function maybeMarkSeen(): void {
  if (!state || document.visibilityState !== 'visible' || !atBottom() || !needsSeen(state)) return
  if (seenPosted === state.worker.turn) return
  seenPosted = state.worker.turn
  post('seen', {}).catch(() => {
    seenPosted = -1
  })
}
window.addEventListener('scroll', maybeMarkSeen, { passive: true })
document.addEventListener('visibilitychange', maybeMarkSeen)

void loadWords().then(() => refetch('start'))
