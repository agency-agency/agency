// The page's row model: one Row per conversation turn, keyed by Ovis's row slots (chat-rows.ts) and split into work
// blocks and answers by Ovis's rules (work-blocks.ts). Pure and DOM-free, so Node specs cover it; the DOM layer
// (client/render.ts) draws a Row mechanically. Markdown items go through Words; every other text goes in as textContent.
import type { ShownStatus } from '@factory-floor/chat-model/api'
import type { ConversationPart, ConversationTurn } from '@factory-floor/chat-model/protocol'
import type { ChatRowSlots } from './chat-rows.ts'
import {
  answerItems, formatWorkDuration, isLiveWorkTurn, isWaitingWorkTurn, turnSegments, visibleWorkParts, workBlockStartsOpen,
  workFailed, workSummary,
} from './work-blocks.ts'

export type WorkItem =
  | { kind: 'tool'; name: string; summary: string; input: string; output: string; error: boolean; state?: 'pending' | 'ok' | 'error'; cut: number | null }
  | { kind: 'thinking'; text: string }
  | { kind: 'commentary'; text: string }
  | { kind: 'image'; mediaType: string }
  | { kind: 'shell'; command: string; stdout?: string; stderr?: string }

export type RowItem =
  /** Assistant prose: the Words formatted path. `failed` marks a request the agent recorded as failed. */
  | { kind: 'markdown'; text: string; failed: boolean }
  /** A person's prompt: textContent, whitespace kept. */
  | { kind: 'plain'; text: string }
  | { kind: 'work'; key: string; summary: string; failed: number; open: boolean; waiting: boolean; duration: string | null; items: WorkItem[] }
  /** The compaction marker, with the summary it left. */
  | { kind: 'compact'; text: string; tokensBefore?: number; tokensAfter?: number }
  | { kind: 'notice'; text: string; source?: string }
  | { kind: 'shell'; command: string; stdout?: string; stderr?: string }
  | { kind: 'image'; mediaType: string }
  | { kind: 'skill'; label: string }

export interface Row {
  key: string
  role: 'user' | 'assistant'
  ts: string | null
  live: boolean
  items: RowItem[]
}

function workItem(part: ConversationPart): WorkItem | null {
  switch (part.kind) {
    case 'tool': {
      const cut = part.output_size !== undefined && part.output_size > part.output.length ? part.output_size : null
      return {
        kind: 'tool', name: part.name, summary: part.summary, input: part.input, output: part.output,
        error: part.error === true || part.state === 'error', ...(part.state ? { state: part.state } : {}), cut,
      }
    }
    case 'thinking':
      return { kind: 'thinking', text: part.text }
    case 'text':
      return part.text.trim() === '' ? null : { kind: 'commentary', text: part.text }
    case 'image':
      return { kind: 'image', mediaType: part.media_type }
    case 'shell':
      return { kind: 'shell', command: part.command, ...(part.stdout !== undefined ? { stdout: part.stdout } : {}), ...(part.stderr !== undefined ? { stderr: part.stderr } : {}) }
    default:
      return null
  }
}

/** A part that stands on its own line even inside a work run: the compaction marker and a runtime notice. */
function standalone(part: ConversationPart): RowItem | null {
  if (part.kind === 'compact') {
    return {
      kind: 'compact', text: part.text,
      ...(part.tokens_before !== undefined ? { tokensBefore: part.tokens_before } : {}),
      ...(part.tokens_after !== undefined ? { tokensAfter: part.tokens_after } : {}),
    }
  }
  if (part.kind === 'notice') return { kind: 'notice', text: part.text, ...(part.source !== undefined ? { source: part.source } : {}) }
  return null
}

function userItems(turn: ConversationTurn): RowItem[] {
  const items: RowItem[] = []
  for (const part of turn.parts) {
    if (part.kind === 'text') items.push({ kind: 'plain', text: part.text })
    else if (part.kind === 'image') items.push({ kind: 'image', mediaType: part.media_type })
    else if (part.kind === 'shell') items.push(workItem(part) as RowItem)
    else if (part.kind === 'skill') items.push({ kind: 'skill', label: `${part.skill.name} (${part.skill.status})` })
    else {
      const own = standalone(part)
      if (own) items.push(own)
      else {
        const w = workItem(part)
        if (w && w.kind === 'tool') items.push({ kind: 'work', key: 'user-tool', summary: w.name, failed: w.error ? 1 : 0, open: false, waiting: false, duration: null, items: [w] })
      }
    }
  }
  return items
}

function assistantItems(turn: ConversationTurn, rowKey: string, live: boolean, status: ShownStatus | undefined, last: boolean): RowItem[] {
  const items: RowItem[] = []
  const waiting = isWaitingWorkTurn(live, status)
  const segments = turnSegments(turn.parts)
  segments.forEach((segment, segmentIndex) => {
    if (segment.kind === 'answer') {
      for (const a of answerItems(segment.parts, true)) {
        if (a.kind === 'text') items.push({ kind: 'markdown', text: a.part.text, failed: a.part.failed === true })
        else items.push({ kind: 'markdown', text: a.parts.map((p) => p.text).join('\n\n'), failed: true })
      }
      return
    }
    // A work run, cut where a compaction marker or a notice stands on its own.
    let run: ConversationPart[] = []
    let runStart = segment.start
    const flush = (): void => {
      const shown = visibleWorkParts(run, true)
      if (shown.length > 0) {
        const isLastRun = last && segmentIndex === segments.length - 1
        items.push({
          kind: 'work',
          key: `${rowKey}|work:${runStart}`,
          summary: workSummary(run) || `${shown.length} step${shown.length === 1 ? '' : 's'}`,
          failed: workFailed(run),
          open: workBlockStartsOpen({ live, waiting, last: isLastRun }, turn.parts, false),
          waiting,
          duration: null,
          items: shown.map(workItem).filter((w): w is WorkItem => w !== null),
        })
      }
      run = []
    }
    segment.parts.forEach((part, offset) => {
      const own = standalone(part)
      if (own) {
        flush()
        items.push(own)
        runStart = segment.start + offset + 1
      } else {
        if (run.length === 0) runStart = segment.start + offset
        run.push(part)
      }
    })
    flush()
  })
  const duration = formatWorkDuration(turn.ts, turn.end_ts ?? null)
  const lastWork = items.findLast((i) => i.kind === 'work')
  if (lastWork && lastWork.kind === 'work') lastWork.duration = duration
  return items
}

/**
 * Rows for `turns`, keyed by `slots` (same length as turns when the reducer built them). `status` is the worker's
 * shown status: the last assistant turn is live while the worker is working or blocked (Ovis isLiveWorkTurn).
 */
export function buildRows(turns: readonly ConversationTurn[], slots: ChatRowSlots | null, status?: ShownStatus): Row[] {
  return turns.map((turn, index) => buildRow(turn, slots?.rows[index]?.key ?? `turn:${index}`, index === turns.length - 1, status))
}

export function buildRow(turn: ConversationTurn, key: string, last: boolean, status?: ShownStatus): Row {
  const live = isLiveWorkTurn(turn, last, status)
  return {
    key,
    role: turn.role,
    ts: turn.ts,
    live,
    items: turn.role === 'user' ? userItems(turn) : assistantItems(turn, key, live, status, last),
  }
}

/** The one-line text of a tool inside a work block: `Bash: ls -la` (Ovis's summary, else the name alone). */
export function toolLine(item: Extract<WorkItem, { kind: 'tool' }>): string {
  const state = item.state === 'pending' ? ' (running)' : item.error ? ' (failed)' : ''
  return `${item.name}${item.summary ? `: ${item.summary}` : ''}${state}`
}
