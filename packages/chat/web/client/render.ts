// Draws the row model (src/client/rows.ts) into the DOM. Only assistant prose goes through Words; tool input and
// output, thinking, notices, prompts and approval bodies are textContent. A row is redrawn only when its turn object,
// its place (last or not) or the worker's status changed; its prose blocks are reused, so Words patches in place.
import { TOOL_OUTPUT_CHARS } from '@factory-floor/chat-model/api'
import type { ApprovalCard, PendingSend, ShownStatus } from '@factory-floor/chat-model/api'
import type { ConversationTurn } from '@factory-floor/chat-model/protocol'
import { ACTION_LABELS } from '../src/client/controls.ts'
import type { PendingAction } from '../src/client/controls.ts'
import { buildRow, toolLine } from '../src/client/rows.ts'
import type { RowItem, WorkItem } from '../src/client/rows.ts'
import { clip, pendingLabel, prettyInput } from '../src/client/view.ts'
import { createProse } from './words.ts'
import type { ProseView } from './words.ts'

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  if (cls) el.className = cls
  if (text !== undefined) el.textContent = text
  return el
}

function pre(cls: string, text: string): HTMLPreElement {
  return h('pre', cls, clip(text, TOOL_OUTPUT_CHARS))
}

interface RowView {
  el: HTMLElement
  turn: ConversationTurn
  sig: string
  proses: ProseView[]
  /** Work blocks the person opened or closed, by work key. */
  toggled: Map<string, boolean>
}

export class TurnList {
  readonly el: HTMLElement
  private readonly views = new Map<string, RowView>()

  constructor() {
    this.el = h('section', 'turns')
  }

  update(turns: readonly ConversationTurn[], keys: readonly string[], status: ShownStatus, streaming: boolean): void {
    const desired: HTMLElement[] = []
    const keep = new Set<string>()
    turns.forEach((turn, index) => {
      const key = keys[index] ?? `turn:${index}`
      const last = index === turns.length - 1
      const sig = `${last}|${last ? status : ''}`
      let view = this.views.get(key)
      if (!view) {
        view = { el: h('article'), turn, sig: '', proses: [], toggled: new Map() }
        this.views.set(key, view)
        this.draw(view, turn, key, last, status, streaming && last)
      } else if (view.turn !== turn || view.sig !== sig) {
        this.draw(view, turn, key, last, status, streaming && last)
      }
      view.turn = turn
      view.sig = sig
      keep.add(key)
      desired.push(view.el)
    })
    for (const key of [...this.views.keys()]) if (!keep.has(key)) this.views.delete(key)
    // Move only what moved: appends and prepends insert new nodes and leave the rest (and any selection) alone.
    let cursor = this.el.firstChild
    for (const el of desired) {
      if (el === cursor) cursor = cursor.nextSibling
      else this.el.insertBefore(el, cursor)
    }
    while (cursor) {
      const next = cursor.nextSibling
      this.el.removeChild(cursor)
      cursor = next
    }
  }

  private draw(view: RowView, turn: ConversationTurn, key: string, last: boolean, status: ShownStatus, incomplete: boolean): void {
    const row = buildRow(turn, key, last, status)
    view.el.className = `turn ${row.role}${row.live ? ' live' : ''}`
    view.el.dataset.key = key
    let prose = 0
    const proseFor = (text: string, cls: string): HTMLElement => {
      let p = view.proses[prose]
      if (!p) {
        p = createProse()
        view.proses[prose] = p
      }
      prose++
      p.el.className = `prose ${cls}`.trim()
      p.update(text, incomplete)
      return p.el
    }
    const children: HTMLElement[] = [h('div', 'role', `${row.role}${row.ts ? ` · ${row.ts}` : ''}`)]
    for (const item of row.items) children.push(this.item(item, view, proseFor))
    view.proses.length = prose
    view.el.replaceChildren(...children)
  }

  private item(item: RowItem, view: RowView, proseFor: (text: string, cls: string) => HTMLElement): HTMLElement {
    switch (item.kind) {
      case 'markdown':
        return proseFor(item.text, item.failed ? 'answer failed' : 'answer')
      case 'plain':
        return h('div', 'plain', item.text)
      case 'work': {
        const d = h('details', `work${item.failed > 0 ? ' failed' : ''}`)
        d.open = view.toggled.get(item.key) ?? item.open
        const bits = [item.summary]
        if (item.failed > 0) bits.push(`${item.failed} failed`)
        if (item.duration) bits.push(item.duration)
        if (item.waiting) bits.push('waiting for an answer')
        d.append(h('summary', undefined, bits.join(' · ')))
        d.addEventListener('toggle', () => view.toggled.set(item.key, d.open))
        for (const w of item.items) d.append(this.workItem(w, proseFor))
        return d
      }
      case 'compact': {
        const box = h('div', 'compact')
        const tokens = item.tokensBefore !== undefined && item.tokensAfter !== undefined ? ` (${item.tokensBefore} → ${item.tokensAfter} tokens)` : ''
        box.append(h('div', 'marker', `context compacted${tokens}`))
        const d = h('details')
        d.append(h('summary', undefined, 'what it kept'), pre('compact-text', item.text))
        box.append(d)
        return box
      }
      case 'notice':
        return h('p', 'notice', `${item.source ? `${item.source}: ` : ''}${item.text}`)
      case 'shell':
        return pre('shell', [`$ ${item.command}`, item.stdout ?? '', item.stderr ?? ''].filter((s) => s !== '').join('\n'))
      case 'image':
        return h('p', 'image', `[image: ${item.mediaType}]`)
      case 'skill':
        return h('p', 'skill', `skill: ${item.label}`)
    }
  }

  private workItem(w: WorkItem, proseFor: (text: string, cls: string) => HTMLElement): HTMLElement {
    switch (w.kind) {
      case 'tool': {
        const d = h('details', `tool${w.error ? ' failed' : ''}${w.state === 'pending' ? ' running' : ''}`)
        d.append(h('summary', undefined, toolLine(w)))
        d.append(h('div', 'label', 'input'), pre('input', prettyInput(w.input)))
        d.append(h('div', 'label', 'output'), pre('output', w.output === '' && w.state === 'pending' ? '(no output yet)' : w.output))
        if (w.cut !== null) d.append(h('p', 'cut', `output cut: ${w.cut} characters in all`))
        return d
      }
      case 'thinking': {
        const d = h('details', 'thinking')
        d.append(h('summary', undefined, 'thinking'), pre('thinking-text', w.text))
        return d
      }
      case 'commentary':
        return proseFor(w.text, 'commentary')
      case 'image':
        return h('p', 'image', `[image: ${w.mediaType}]`)
      case 'shell':
        return pre('shell', [`$ ${w.command}`, w.stdout ?? '', w.stderr ?? ''].filter((s) => s !== '').join('\n'))
    }
  }
}

/** The pending list: every send with its state in words. */
/** The pending list; `actions` names each item's buttons (C14: Send again, Cancel), `onAction` runs a press. */
export function drawPending(
  list: HTMLElement,
  pending: readonly PendingSend[],
  actions: (p: PendingSend) => readonly PendingAction[] = () => [],
  onAction?: (p: PendingSend, action: PendingAction, button: HTMLButtonElement) => void,
): void {
  list.replaceChildren(...pending.map((p) => {
    const li = h('li', `send ${p.state}`)
    if (p.mode) li.dataset.mode = p.mode
    li.append(h('span', 'state', pendingLabel(p)), h('span', 'text', clip(p.text, 300)))
    const acts = onAction ? actions(p) : []
    if (acts.length > 0) {
      const box = h('span', 'item-actions')
      for (const action of acts) {
        const b = h('button', `act ${action}`, ACTION_LABELS[action])
        b.type = 'button'
        b.addEventListener('click', () => onAction?.(p, action, b))
        box.append(b)
      }
      li.append(box)
    }
    return li
  }))
  list.hidden = pending.length === 0
}

/** Approval cards, by id: a card stays (with its disabled buttons) until the approvals list drops it. */
export function drawApprovals(
  box: HTMLElement,
  approvals: readonly ApprovalCard[],
  answer: (card: ApprovalCard, decision: 'allow' | 'deny', note: HTMLElement, buttons: HTMLButtonElement[]) => void,
): void {
  const have = new Map<string, HTMLElement>()
  for (const el of Array.from(box.children) as HTMLElement[]) if (el.dataset.id) have.set(el.dataset.id, el)
  const els = approvals.map((a) => {
    const old = have.get(a.id)
    if (old) return old
    const card = h('article', 'approval')
    card.dataset.id = a.id
    const allow = h('button', 'allow', 'Allow')
    const deny = h('button', 'deny', 'Deny')
    allow.type = 'button'
    deny.type = 'button'
    const note = h('span', 'note')
    allow.addEventListener('click', () => answer(a, 'allow', note, [allow, deny]))
    deny.addEventListener('click', () => answer(a, 'deny', note, [allow, deny]))
    const actions = h('div', 'actions')
    actions.append(allow, deny, note)
    card.append(h('h3', undefined, a.title), h('p', 'tool', `tool: ${a.tool}`), h('pre', 'body', a.body), actions)
    return card
  })
  box.replaceChildren(...els)
  box.hidden = approvals.length === 0
}
