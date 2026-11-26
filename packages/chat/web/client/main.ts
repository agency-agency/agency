// The /chat/<worker> page (plan P3 C8): 1 Render the snapshot, 2 Follow over SSE, 3 Send with a Send button and the
// pending list, 4 Approval cards. Vanilla DOM; the state lives in the pure reducer (src/client/reducer.ts).
// C14: Steer beside Send (Send reads Queue while the worker works), Cancel and Send again on the pending list, and an
// Interrupt that asks first and reads Stopped once the transcript's stop mark shows (src/client/controls.ts).
import type { ApprovalCard, ChatEvent, ChatSnapshot, PendingSend, SendReceipt } from '@factory-floor/chat-model/api'
import {
  CONFIRM_MS, IDLE_INTERRUPT, afterSend, cancelNote, composerButtons, confirmInterrupt, dismissInterrupt,
  expireInterrupt, interruptAnswered, interruptLine, interruptOutcome, keySend, observeInterrupt, pendingActions,
  pressInterrupt, sendBody,
} from '../src/client/controls.ts'
import type { InterruptState, PendingAction, SendMode } from '../src/client/controls.ts'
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
// N3: the live preview of the answer being written, under the running turn. Read-only plain text (textContent), never
// an input, never sent; it goes when the transcript's turn lands.
const live = h('section', 'live-preview')
live.hidden = true
live.setAttribute('aria-live', 'off')
const liveLabel = h('p', 'live-label', 'live · from the terminal screen, not yet in the transcript')
const liveText = h('pre', 'live-text')
live.append(liveLabel, liveText)
const empty = h('p', 'empty')
const approvals = h('section', 'approvals')
approvals.hidden = true
const pending = h('ul', 'pending')
pending.hidden = true
const form = h('form', 'composer')
const box = h('textarea')
box.name = 'text'
box.rows = 3
box.placeholder = 'Message (Ctrl+Enter sends, Ctrl+Shift+Enter steers)'
const sendButton = h('button', 'send', 'Send')
sendButton.type = 'submit'
const steerButton = h('button', 'steer', 'Steer')
steerButton.type = 'button'
const interruptButton = h('button', 'interrupt', 'Interrupt')
interruptButton.type = 'button'
const confirmBox = h('span', 'confirm')
const confirmButton = h('button', 'interrupt-confirm', 'Stop it')
confirmButton.type = 'button'
const keepButton = h('button', 'interrupt-keep', 'Keep going')
keepButton.type = 'button'
confirmBox.append(h('span', 'ask', 'Stop the running turn?'), confirmButton, keepButton)
confirmBox.hidden = true
const stopNote = h('span', 'stop-note')
const formNote = h('span', 'note')
const actions = h('div', 'actions')
actions.append(sendButton, steerButton, interruptButton, confirmBox, stopNote, formNote)
form.append(box, actions)
root.replaceChildren(header, link, alerts, earlier, list.el, live, empty, approvals, pending, form)

let state: ViewState | null = null
/** Events that arrived before the snapshot they follow; null once it is applied. */
let buffer: ChatEvent[] | null = []
let sending = false
let seenPosted = -1
let fetching = false
let interrupt: InterruptState = IDLE_INTERRUPT
let confirmTimer: ReturnType<typeof setTimeout> | undefined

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
  const preview = state.live
  live.hidden = preview === null
  liveText.textContent = preview?.text ?? ''
  live.dataset.at = preview ? String(preview.at) : ''
  const none = emptyLine(state)
  empty.textContent = none ?? ''
  empty.hidden = none === null
  drawApprovals(approvals, state.approvals, answer)
  // only items the server lists get buttons; this page's own, still unanswered sends do not
  const listed = new Set(state.pending.map((p) => p.clientId))
  drawPending(pending, shownPending(state), (p) => (listed.has(p.clientId) ? pendingActions(p) : []), onPendingAction)
  const buttons = composerButtons(state.worker, { gone: state.gone, posting: sending })
  sendButton.textContent = buttons.send.label
  sendButton.disabled = buttons.send.disabled
  sendButton.title = buttons.send.title
  steerButton.disabled = buttons.steer.disabled
  steerButton.title = buttons.steer.title
  interrupt = observeInterrupt(interrupt, state.turns, state.worker.status)
  interruptButton.disabled = buttons.interrupt.disabled || interrupt.phase === 'sending'
  interruptButton.title = buttons.interrupt.title
  interruptButton.hidden = interrupt.phase === 'confirming'
  confirmBox.hidden = interrupt.phase !== 'confirming'
  stopNote.textContent = interrupt.phase === 'confirming' ? '' : interruptLine(interrupt)
  stopNote.dataset.phase = interrupt.phase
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
  if (state.stale) void refetch(ev.type === 'conversation' && ev.change.verb === 'replace' ? 'history changed' : 'events were lost')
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
// C14: mode steer sends at once into a running turn; mode auto (no mode in the body) waits for the turn to end.
async function send(mode: SendMode = 'auto'): Promise<void> {
  if (!state || sending) return
  const text = box.value
  if (text.trim() === '') return
  const clientId = crypto.randomUUID()
  sending = true
  interrupt = afterSend(interrupt)
  state = addLocalSend(state, clientId, text, Date.now())
  formNote.textContent = ''
  render()
  try {
    const { status, json } = await post('send', sendBody(text, clientId, mode))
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
  const mode = keySend(e)
  if (mode === null) return
  e.preventDefault()
  void send(mode)
})
steerButton.addEventListener('click', () => void send('steer'))

// C14: Interrupt asks first; Stop it POSTs interrupt (hc terminal.interrupt); the line reads Stopped on the stop mark.
interruptButton.addEventListener('click', () => {
  if (!state) return
  interrupt = pressInterrupt(interrupt, Date.now())
  clearTimeout(confirmTimer)
  confirmTimer = setTimeout(() => {
    interrupt = expireInterrupt(interrupt, Date.now())
    render()
  }, CONFIRM_MS)
  render()
  confirmButton.focus()
})
keepButton.addEventListener('click', () => {
  clearTimeout(confirmTimer)
  interrupt = dismissInterrupt(interrupt)
  render()
  interruptButton.focus()
})
confirmButton.addEventListener('click', async () => {
  if (!state || interrupt.phase !== 'confirming') return
  clearTimeout(confirmTimer)
  interrupt = confirmInterrupt(interrupt, state.turns)
  render()
  let outcome: ReturnType<typeof interruptOutcome>
  try {
    const { status, json } = await post('interrupt', {})
    outcome = interruptOutcome({ status, ...(typeof json?.error === 'string' ? { error: json.error } : {}) })
  } catch {
    outcome = interruptOutcome('dropped')
  }
  interrupt = interruptAnswered(interrupt, outcome)
  render()
})

// C14: Cancel takes back an item never typed (the text comes back to an empty box); Send again presses a held item
// once more with its own clientId, so the server can never send it twice.
async function onPendingAction(p: PendingSend, action: PendingAction, button: HTMLButtonElement): Promise<void> {
  button.disabled = true
  if (action === 'cancel') {
    try {
      const { status, json } = await post('cancel', { clientId: p.clientId })
      let note = cancelNote({ status, ...(typeof json?.error === 'string' ? { error: json.error } : {}) })
      if (status === 200 && box.value.trim() === '') {
        box.value = p.text
        note += ' The text is back in the box.'
      }
      formNote.textContent = note
    } catch {
      formNote.textContent = cancelNote('dropped')
    }
  } else {
    try {
      const { status, json } = await post('send', sendBody(p.text, p.clientId, p.mode))
      if (json?.state === 'refused') formNote.textContent = `Refused${typeof json.reason === 'string' ? `: ${json.reason}` : ''}.`
      else if (status !== 200) formNote.textContent = `Send again failed (${String(json?.error ?? status)}).`
      else formNote.textContent = ''
    } catch {
      formNote.textContent = 'Send again: the connection dropped; the list shows what happened.'
    }
  }
  render()
}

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
