// The index page /chat/ (plan P3 C13): the server paints the list once; this keeps it live over the one SSE stream
// GET /chat/api/events. Rows are kept per worker and moved only when the order changes. Vanilla DOM; the order, the
// words and the reducer are the pure src/client/index-page.ts.
import type { WorkerCard } from '@factory-floor/chat-model/api'
import { applyIndexEvent, attentionCount, emptyIndex, indexLine, indexSummary, orderWorkers, parseIndexEvent } from '../src/client/index-page.ts'
import type { IndexState } from '../src/client/index-page.ts'
import { h } from './render.ts'

const root = document.getElementById('chat-index')
if (!root) throw new Error('chat: no #chat-index element')
const base = root.dataset.base ?? '/chat'

const list = root.querySelector('ul.workers') ?? root.appendChild(h('ul', 'workers'))
const link = root.querySelector<HTMLElement>('p.connection') ?? root.insertBefore(h('p', 'connection'), list)
const summary = h('p', 'summary')
root.insertBefore(summary, list)

let state: IndexState = emptyIndex()
const rows = new Map<string, { li: HTMLLIElement; line: HTMLSpanElement; key: string }>()

function rowOf(card: WorkerCard): HTMLLIElement {
  const key = JSON.stringify(card)
  let row = rows.get(card.worker)
  if (!row) {
    const li = h('li')
    const a = h('a', undefined, card.worker)
    a.href = `${base}/${encodeURIComponent(card.worker)}`
    const line = h('span', 'line')
    li.append(a, ' ', line)
    row = { li, line, key: '' }
    rows.set(card.worker, row)
  }
  if (row.key !== key) {
    row.key = key
    row.li.dataset.status = card.status
    if (card.unseen) row.li.dataset.unseen = 'true'
    else delete row.li.dataset.unseen
    row.line.textContent = indexLine(card)
  }
  return row.li
}

function render(): void {
  const ordered = orderWorkers(state.workers.values())
  for (const [name, row] of rows) {
    if (!state.workers.has(name)) {
      row.li.remove()
      rows.delete(name)
    }
  }
  if (ordered.length === 0) {
    list.replaceChildren(h('li', 'none', 'No workers.'))
  } else {
    list.querySelector(':scope > li.none')?.remove()
    // server-painted rows (no entry in `rows`) give way to live ones
    for (const li of [...list.children]) if (![...rows.values()].some((r) => r.li === li)) li.remove()
    // walk the list once: a row already in its place stays, any other is moved there
    let at: Element | null = list.firstElementChild
    for (const card of ordered) {
      const li = rowOf(card)
      if (li === at) at = at.nextElementSibling
      else list.insertBefore(li, at)
    }
  }
  summary.textContent = indexSummary(ordered)
  const count = attentionCount(ordered)
  document.title = `${count > 0 ? `(${count}) ` : ''}chat · workers`
}

const events = new EventSource(`${base}/api/events`)
events.addEventListener('ready', () => {
  link.textContent = ''
})
events.onmessage = (message: MessageEvent<string>) => {
  const event = parseIndexEvent(message.data)
  if (!event) return
  state = applyIndexEvent(state, event)
  render()
}
events.onerror = () => {
  link.textContent = 'Connection lost; reconnecting. The list may be out of date.'
}
