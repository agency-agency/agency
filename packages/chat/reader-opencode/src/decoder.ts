// Derived from devswha/ovis@741a7f1d (MIT), server/opencode.ts
// Ported: opencodeRecord and opencodeTurns re-expressed as a journal decoder over an exported row stream; no SQLite, paging or HTTP.
/**
 * opencode session rows -> the agent journal (packages/chat/model/src/journal-contract.ts).
 *
 * opencode 2 keeps a session as `session_message` rows (id, seq, type, data JSON) in its SQLite store. This decoder
 * never opens that store. Its input is a ROW STREAM: NDJSON, one row snapshot per line, in seq order,
 * `{"id": string, "seq": number, "type": string, "data": object}`. A later binding task exports the rows in this
 * shape. Rows are snapshots: opencode rewrites an assistant row while its step streams, so an id can come again.
 *
 * Rules (Ovis's opencodeRecord and opencodeTurns, restated as journal events):
 *  - user: closes the open turn (unterminated) and opens a human turn; the prompt as typed (displayText, else
 *    text) after its inline images. A prompt with neither is skipped.
 *  - assistant: one row per model step. It is decided once, when SETTLED (time.completed, finish or error). An
 *    unsettled snapshot is kept (latest per id) and counted. Consecutive steps share one turn: the turn ends at a
 *    `stop` finish, an `idle` row, an error (api-error attempt) or an abort (interrupted). A later snapshot of a
 *    decided row only adds the tool/result of a call that has since completed or failed.
 *  - shell: a command the user ran (`!`), with its printed output. synthetic: what opencode put in the user's seat
 *    to wake its model (a background job's or subagent's result), as a task-notification turn; the `!` echo with
 *    no job is skipped (its shell row shows it). compaction: a completed summary.
 * Every other row type is counted (byKind) and dropped. State is plain JSON: checkpoint() is serialised.
 */
import { LineDecoder, asObj, emptyStats, numbersOf, textKey } from '@factory-floor/chat-model/decoder-base'
import type { BaseState } from '@factory-floor/chat-model/decoder-base'
import type { ContentBlock, JsonValue, SourcePos, StreamId, TurnEndReason, TurnOrigin } from '@factory-floor/chat-model/journal-contract'

/** What the decoder remembers of one row id between its snapshots. */
export interface OpencodeRowMark {
  type: string
  /** The row was decided: emitted, or skipped for good, at a first (or, for assistant, settled) snapshot. */
  done: boolean
  /** Assistant, not yet settled: its latest snapshot's data. */
  latest?: Record<string, any>
  /** Assistant, decided: where its message landed, for a result a later snapshot completes. */
  turn?: number
  step?: number
  /** Assistant, decided: call id -> whether its tool/result was emitted. */
  calls?: Record<string, boolean>
  /** Shell: command/done was emitted. Compaction: its summary was emitted. */
  finished?: boolean
}

export interface OpencodeState extends BaseState {
  /** The current turn number; -1 before the first. */
  turn: number
  open: boolean
  /** Assistant steps in the open turn. */
  step: number
  /** The highest seq of a new row id, to count an export that is not in seq order. */
  lastSeq: number
  rows: Record<string, OpencodeRowMark>
}

export function freshOpencodeState(stream: StreamId): OpencodeState {
  return {
    v: 1, stream, consumedTo: 0, line: 0, seq: 0, lastTime: 0, held: null, stats: emptyStats(),
    turn: -1, open: false, step: 0, lastSeq: -1, rows: {},
  }
}

/** Row types opencode.ts reads and drops on purpose (instructions notices, agent and model switches). */
const DROPPED = new Set(['system', 'agent-switched', 'model-switched'])
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

/** A string with something in it, as opencode.ts's `text` reads one. */
function str(v: unknown): string | null { return typeof v === 'string' && v.trim().length > 0 ? v : null }
const obj = (v: unknown): Record<string, any> => asObj(v) ?? {}
const list = (v: unknown): Record<string, any>[] => (Array.isArray(v) ? v.map(obj) : [])

/** opencode.ts rowImages, inline entries only: a `data:` URI, or inline data with an image mime. Paths are never followed. */
function inlineImage(file: Record<string, any>): string | null {
  const uri = typeof file['uri'] === 'string' ? /^data:([\w.+/-]+);base64,(.*)$/s.exec(file['uri']) : null
  const mediaType: unknown = uri?.[1] ?? file['mime']
  const base64: unknown = uri?.[2] ?? (obj(file['source'])['type'] === 'inline' ? file['data'] : undefined)
  return typeof mediaType === 'string' && IMAGE_TYPES.has(mediaType) && typeof base64 === 'string' && base64.length > 0 ? mediaType : null
}

/** `<shell …>…</shell>` and `<subagent …>…</subagent>` wrap what opencode hands back to its model. */
function unwrap(body: string): string {
  const match = /^<(shell|subagent)\b[^>]*>\n?([\s\S]*?)\n*<\/\1>\s*$/.exec(body.trim())
  return (match?.[2] ?? body).trim()
}

/** A call's printed result: the error message, else its text items (a subagent's answer without its tag). */
function toolText(state: Record<string, any>, name: string): string {
  if (state['status'] === 'error') return str(obj(state['error'])['message']) ?? ''
  const output = list(state['content']).filter(i => i['type'] === 'text' && typeof i['text'] === 'string').map(i => i['text'] as string).join('\n')
  return name === 'subagent' ? unwrap(output) : output
}

interface ToolBlock { callId: string; name: string; state: Record<string, any>; images: ContentBlock[] }

/** An assistant row's content blocks and its tool calls. Image refs count the message's tool images in order. */
function assistantContent(id: string, data: Record<string, any>): { content: ContentBlock[]; tools: ToolBlock[] } {
  const content: ContentBlock[] = []
  const tools: ToolBlock[] = []
  const seen = new Set<string>()
  let image = 0
  list(data['content']).forEach((block, index) => {
    if (block['type'] === 'text' && str(block['text']) !== null) content.push({ kind: 'text', text: block['text'] })
    else if (block['type'] === 'reasoning' && str(block['text']) !== null) content.push({ kind: 'reasoning', text: block['text'] })
    else if (block['type'] === 'tool' && typeof block['name'] === 'string') {
      let callId = str(block['id']) ?? `${id}:${index}`
      if (seen.has(callId)) callId = `${id}:${index}` // a repeated id inside one row would repeat event ids
      seen.add(callId)
      const state = obj(block['state'])
      const images: ContentBlock[] = []
      for (const item of list(state['content'])) {
        const mediaType = item['type'] === 'file' ? inlineImage(item) : null
        if (mediaType !== null) images.push({ kind: 'image', mediaType, ref: `opencode:${id}:${image++}` })
      }
      content.push({ kind: 'tool-use', callId, name: block['name'] })
      tools.push({ callId, name: block['name'], state, images })
    }
  })
  return { content, tools }
}

function settled(data: Record<string, any>): boolean {
  return typeof obj(data['time'])['completed'] === 'number' || typeof data['finish'] === 'string' || asObj(data['error']) !== null
}

type Outcome = 'mapped' | 'skipped'

export class OpencodeDecoder extends LineDecoder<OpencodeState> {
  constructor(state: OpencodeState) { super(state) }

  protected timeOf(r: Record<string, any>): number {
    const created: unknown = obj(obj(r['data'])['time'])['created']
    return typeof created === 'number' ? created : NaN
  }

  protected atEnd(): void {
    this.s.stats.turnsOpenAtEnd = this.s.open ? 1 : 0
    let pending = 0
    for (const mark of Object.values(this.s.rows)) if (!mark.done) pending += 1
    this.s.stats.pendingAttemptsAtEnd = pending
  }

  protected record(r: Record<string, any>, src: SourcePos): void {
    const type = typeof r['type'] === 'string' ? r['type'] : '?'
    const known = type === 'user' || type === 'assistant' || type === 'idle' || type === 'shell' || type === 'synthetic' || type === 'compaction'
    if (!known) { this.kind(type, DROPPED.has(type) ? 'skipped' : 'unknown'); return }
    const id = str(r['id'])
    if (id === null) { this.extra('rowsWithoutId'); this.kind(type, 'skipped'); return }
    const data = obj(r['data'])
    const mark = Object.hasOwn(this.s.rows, id) ? this.s.rows[id] : undefined
    if (mark === undefined && typeof r['seq'] === 'number') {
      if (r['seq'] <= this.s.lastSeq) this.extra('seqBackwards')
      else this.s.lastSeq = r['seq']
    }
    this.kind(type, this.row(type, id, data, mark, src))
  }

  private row(type: string, id: string, data: Record<string, any>, mark: OpencodeRowMark | undefined, src: SourcePos): Outcome {
    if (type === 'assistant') return this.assistant(id, data, mark, src)
    if (mark?.done) return this.rewrite(type, id, data, mark, src)
    const next: OpencodeRowMark = { type, done: true }
    this.s.rows[id] = next
    switch (type) {
      case 'user': return this.user(id, data, src)
      case 'idle':
        if (!this.s.open) return 'skipped'
        this.close(id, 'completed', src)
        return 'mapped'
      case 'shell': return this.shell(id, data, next, src)
      case 'synthetic': return this.synthetic(id, data, src)
      default: return this.compaction(id, data, next, src)
    }
  }

  // ---- turns

  private openTurn(id: string, origin: TurnOrigin, src: SourcePos): void {
    this.s.turn += 1
    this.s.open = true
    this.s.step = 0
    this.emit('turn/start', { turn: this.s.turn, origin }, `${id}:start`, src)
  }

  private close(id: string, reason: TurnEndReason, src: SourcePos, detail?: string): void {
    this.emit('turn/end', { turn: this.s.turn, reason, ...(detail !== undefined ? { detail } : {}) }, `${id}:end`, src)
    this.s.open = false
  }

  /** A row that puts something in the user's seat: the open turn ends unterminated and a new one opens. */
  private seat(id: string, origin: TurnOrigin, content: ContentBlock[], correlation: { textKey?: string }, src: SourcePos): void {
    if (this.s.open) this.close(id, 'unterminated', src)
    this.openTurn(id, origin, src)
    this.emit('user/message', { turn: this.s.turn, messageId: id, placement: 'transcript', origin, correlation, content }, id, src)
  }

  // ---- rows

  private user(id: string, data: Record<string, any>, src: SourcePos): Outcome {
    const images: ContentBlock[] = []
    for (const file of list(data['files'])) {
      const mediaType = inlineImage(file)
      if (mediaType !== null) images.push({ kind: 'image', mediaType, ref: `opencode:${id}:${images.length}` })
    }
    const prompt = str(obj(data['metadata'])['displayText']) ?? str(data['text'])
    if (prompt === null && images.length === 0) return 'skipped'
    const content: ContentBlock[] = [...images, ...(prompt !== null ? [{ kind: 'text' as const, text: prompt }] : [])]
    this.seat(id, 'human', content, prompt !== null ? { textKey: textKey(prompt) } : {}, src)
    return 'mapped'
  }

  private assistant(id: string, data: Record<string, any>, mark: OpencodeRowMark | undefined, src: SourcePos): Outcome {
    if (mark?.done) return this.rewrite('assistant', id, data, mark, src)
    if (!settled(data)) {
      this.extra('unsettledSnapshots')
      this.s.rows[id] = { type: 'assistant', done: false, latest: data }
      return 'skipped'
    }
    if (!this.s.open) this.openTurn(id, 'unknown', src)
    const { turn, step } = this.s
    const { content, tools } = assistantContent(id, data)
    const error = asObj(data['error'])
    // a step that failed or was stopped before it said anything is its attempt or its turn end, not an empty message
    if (content.length > 0 || error === null) {
      const model = typeof data['modelID'] === 'string' ? data['modelID'] : str(obj(data['model'])['id'])
      const usage = numbersOf(data['tokens'])
      this.emit('assistant/message', {
        turn, step, messageId: id,
        ...(model !== null ? { model } : {}),
        content,
        ...(typeof data['finish'] === 'string' ? { stopReason: data['finish'] } : {}),
        ...(usage !== undefined ? { usage } : {}),
      }, id, src)
    }
    const calls: Record<string, boolean> = {}
    for (const tool of tools) {
      this.emit('tool/call', { turn, step, callId: tool.callId, name: tool.name, input: (tool.state['input'] ?? null) as JsonValue }, `${id}:call:${tool.callId}`, src)
      this.s.stats.toolCalls += 1
      calls[tool.callId] = false
      this.result(id, tool, turn, step, calls, src)
    }
    this.s.rows[id] = { type: 'assistant', done: true, turn, step, calls }
    this.s.step += 1
    if (error !== null) {
      // Esc ends a step as `aborted`: the user stopped it, nothing failed
      if (error['type'] === 'aborted') this.close(id, 'interrupted', src)
      else {
        const detail = str(error['message']) ?? undefined
        this.emit('assistant/attempt', { turn, step, outcome: 'api-error', ...(detail !== undefined ? { detail } : {}) }, `${id}:attempt`, src)
        this.close(id, 'error', src, detail)
      }
    } else if (data['finish'] === 'stop') this.close(id, 'completed', src)
    return 'mapped'
  }

  /** Emits a call's tool/result once, when its state reached completed or error. */
  private result(id: string, tool: ToolBlock, turn: number, step: number, calls: Record<string, boolean>, src: SourcePos): boolean {
    const status: unknown = tool.state['status']
    if (status !== 'completed' && status !== 'error') return false
    if (!Object.hasOwn(calls, tool.callId)) this.s.stats.orphanResults += 1
    const exit: unknown = obj(tool.state['metadata'])['exit']
    const text = toolText(tool.state, tool.name)
    this.emit('tool/result', {
      turn, step, callId: tool.callId,
      isError: status === 'error' || (typeof exit === 'number' && exit !== 0),
      content: [...(text !== '' ? [{ kind: 'text' as const, text }] : []), ...tool.images],
    }, `${id}:result:${tool.callId}`, src)
    this.s.stats.toolResults += 1
    calls[tool.callId] = true
    return true
  }

  /** A later snapshot of a decided row: only what the first could not have said yet. */
  private rewrite(type: string, id: string, data: Record<string, any>, mark: OpencodeRowMark, src: SourcePos): Outcome {
    this.extra('rewrites')
    if (type === 'assistant' && mark.calls !== undefined) {
      let emitted = false
      for (const tool of assistantContent(id, data).tools) {
        if (mark.calls[tool.callId] === true) continue
        if (this.result(id, tool, mark.turn ?? 0, mark.step ?? 0, mark.calls, src)) emitted = true
      }
      return emitted ? 'mapped' : 'skipped'
    }
    if (type === 'shell' && mark.type === 'shell' && !mark.finished) return this.shellDone(id, data, mark, src) ? 'mapped' : 'skipped'
    if (type === 'compaction' && mark.type === 'compaction' && !mark.finished) return this.compaction(id, data, mark, src)
    return 'skipped'
  }

  private shell(id: string, data: Record<string, any>, mark: OpencodeRowMark, src: SourcePos): Outcome {
    const command: unknown = data['command']
    if (typeof command !== 'string') return 'skipped'
    this.emit('command/run', { kind: 'bash', messageId: id, content: [{ kind: 'text', text: command }], command }, id, src)
    this.shellDone(id, data, mark, src)
    return 'mapped'
  }

  private shellDone(id: string, data: Record<string, any>, mark: OpencodeRowMark, src: SourcePos): boolean {
    const output: unknown = obj(data['output'])['output']
    if (typeof output !== 'string') return false
    const printed = output.replace(/[\r\n]+$/, '') // a Windows shell ends its lines with \r\n
    if (printed === '') return false
    this.emit('command/done', { kind: 'bash', messageId: id, content: [{ kind: 'text', text: printed }], stdout: printed }, `${id}:done`, src)
    mark.finished = true
    return true
  }

  private synthetic(id: string, data: Record<string, any>, src: SourcePos): Outcome {
    const metadata = obj(data['metadata'])
    // a `!` command is echoed with no job: its shell row shows it
    if (metadata['source'] === 'shell' && metadata['jobID'] === undefined) return 'skipped'
    const body = typeof data['text'] === 'string' ? unwrap(data['text']) : ''
    const label = str(data['description'])?.trim() ?? null
    const shown = label !== null && body.length > 0 && body !== label ? `${label}\n${body}` : label ?? body
    if (shown.length === 0) return 'skipped'
    this.seat(id, 'task-notification', [{ kind: 'text', text: shown }], {}, src)
    return 'mapped'
  }

  private compaction(id: string, data: Record<string, any>, mark: OpencodeRowMark, src: SourcePos): Outcome {
    const summary = str(data['summary'])
    if (data['status'] !== 'completed' || summary === null) return 'skipped'
    this.emit('compaction/summary', { turn: Math.max(this.s.turn, 0), messageId: id, content: [{ kind: 'text', text: summary }] }, id, src)
    this.emit('compaction/end', { trigger: 'opencode' }, `${id}:end`, src)
    mark.finished = true
    return 'mapped'
  }
}
