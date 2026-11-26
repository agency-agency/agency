// Derived from devswha/ovis@741a7f1d (MIT), server/transcript-records.ts
// Ported: Ovis's pi record rules (piMessage, piResults, piNotice, the pi transcript parser) re-expressed as a journal decoder.
import { asObj, emptyStats, LineDecoder, numbersOf, textKey } from '@factory-floor/chat-model'
import type { BaseState, ContentBlock, JsonValue, SourcePos, TurnEndReason, TurnOrigin } from '@factory-floor/chat-model'

/** Decoder state: plain JSON, so `checkpoint()` round-trips through JSON.stringify. */
export interface PiState extends BaseState {
  turn: number
  open: boolean
  step: number
  /** call ids seen in tool/call and not yet answered */
  calls: Record<string, true>
  /** the id of the last entry read, to spot a /tree branch move */
  lastId: string | null
  sessionId: string | null
}

export function freshPiState(stream = 'pi:session'): PiState {
  return {
    v: 1, stream, consumedTo: 0, line: 0, seq: 0, lastTime: 0, held: null, stats: emptyStats(),
    turn: -1, open: false, step: 0, calls: {}, lastId: null, sessionId: null,
  }
}

/** gjc and omp deliver IRC between panes as custom messages: nobody typed them (transcript-records.ts GJC_IRC_MESSAGES). */
const IRC_MESSAGES: ReadonlySet<string> = new Set(['irc:incoming', 'irc:autoreply', 'irc:relay'])

const str = (...values: unknown[]): string | undefined => values.find((v) => typeof v === 'string') as string | undefined

/** One content block after piMessage's normalisation: pi-family providers spell call and result fields differently. */
interface Block {
  type?: unknown
  text?: unknown
  thinking?: unknown
  data?: unknown
  mimeType?: unknown
  media_type?: unknown
  name?: string
  callId?: string
  args?: unknown
  isError?: unknown
  content?: unknown
}

function normalise(raw: unknown): Block[] {
  const list = typeof raw === 'string' ? [{ type: 'text', text: raw }] : Array.isArray(raw) ? raw : []
  const out: Block[] = []
  for (const value of list) {
    const b = asObj(value)
    if (!b) continue
    if (b['type'] === 'toolCall') {
      const name = str(b['toolName'], b['name'])
      const callId = str(b['toolCallId'], b['id'], b['callId'])
      out.push({ ...b, ...(name !== undefined ? { name } : {}), ...(callId !== undefined ? { callId } : {}), args: b['toolInput'] ?? b['input'] ?? b['arguments'] })
    } else if (b['type'] === 'toolResult') {
      const callId = str(b['toolCallId'], b['callId'], b['id'])
      out.push({ ...b, ...(callId !== undefined ? { callId } : {}), content: b['output'] ?? b['content'] ?? b['result'] })
    } else {
      out.push(b as Block)
    }
  }
  return out
}

function imageBlock(b: Record<string, any>, ref: string): ContentBlock {
  const mediaType = str(b['mimeType'], b['media_type'])
  return mediaType !== undefined ? { kind: 'image', mediaType, ref } : { kind: 'image', ref }
}

function positiveInt(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : undefined
}

const END_BY_STOP: Readonly<Record<string, TurnEndReason>> = { stop: 'completed', aborted: 'interrupted', length: 'max-tokens' }

export class PiDecoder extends LineDecoder<PiState> {
  protected timeOf(r: Record<string, any>): number {
    return typeof r['timestamp'] === 'string' ? Date.parse(r['timestamp']) : NaN
  }

  protected atEnd(): void {
    this.s.stats.turnsOpenAtEnd = this.s.open ? 1 : 0
  }

  protected record(r: Record<string, any>, src: SourcePos): void {
    const id = typeof r['id'] === 'string' ? r['id'] : `line${src.line}`
    const type = r['type']

    if (type === 'session') {
      this.kind('session', 'mapped')
      if (this.s.sessionId === null && typeof r['id'] === 'string') {
        this.s.sessionId = r['id']
        if (this.s.seq === 0) this.s.stream = `pi:${r['id']}`
      }
      if (typeof r['id'] === 'string') this.s.lastId = r['id']
      return
    }

    // pi's /tree moves the leaf and appends beside the path it left (pi-tree.ts). This decoder reads in file order.
    if (typeof r['id'] === 'string' && typeof r['parentId'] === 'string' && this.s.lastId !== null && r['parentId'] !== this.s.lastId) {
      this.extra('branchMoves')
      this.emit('notice', { kind: 'pi-branch-moved', level: 'warning' }, `${id}:branch`, src)
    }
    if (typeof r['id'] === 'string') this.s.lastId = r['id']

    if (type === 'custom') {
      if (r['customType'] === 'context_clear') {
        this.kind('custom.context_clear', 'mapped')
        this.close(id, src)
        this.emit('notice', { kind: 'context-clear' }, `${id}:clear`, src)
        this.s.calls = {}
      } else {
        this.kind(`custom.${String(r['customType'])}`, 'skipped')
      }
      return
    }

    if (type === 'model_change') {
      this.kind('model_change', 'mapped')
      this.emit('settings/change', { key: 'model', value: (r['modelId'] ?? null) as JsonValue }, `${id}:model`, src)
      if (typeof r['provider'] === 'string') this.emit('settings/change', { key: 'provider', value: r['provider'] }, `${id}:provider`, src)
      return
    }

    if (type === 'thinking_level_change') {
      this.kind('thinking_level_change', 'mapped')
      this.emit('settings/change', { key: 'reasoning_effort', value: (r['thinkingLevel'] ?? null) as JsonValue }, `${id}:effort`, src)
      return
    }

    if (type === 'compaction') {
      const summary = r['summary']
      if (typeof summary !== 'string' || summary.trim().length === 0) { this.kind('compaction', 'skipped'); return }
      this.kind('compaction', 'mapped')
      this.emit('compaction/summary', { turn: Math.max(this.s.turn, 0), messageId: id, content: [{ kind: 'text', text: summary }] }, `${id}:summary`, src)
      const pre = positiveInt(r['tokensBefore'])
      const post = positiveInt(r['tokensAfter'])
      this.emit('compaction/end', { trigger: 'pi', ...(pre !== undefined ? { preTokens: pre } : {}), ...(post !== undefined ? { postTokens: post } : {}) }, `${id}:compacted`, src)
      return
    }

    if (type === 'custom_message') { this.customMessage(r, id, src); return }

    if (type === 'message') { this.message(r, id, src); return }

    this.kind(String(type), 'unknown')
  }

  /** piNotice: a message the runtime put in the user's seat (a background job's result). It starts a turn nobody typed. */
  private customMessage(r: Record<string, any>, id: string, src: SourcePos): void {
    const content = r['content']
    const irc = (r['attribution'] === 'agent' || r['attribution'] === undefined) && typeof r['customType'] === 'string' && IRC_MESSAGES.has(r['customType'])
    if (r['display'] === false || typeof content !== 'string' || irc) { this.kind('custom_message', 'skipped'); return }
    const text = content.trim().replace(/^<system-notice>\s*/, '').replace(/\s*<\/system-notice>$/, '').trim()
    if (text.length === 0) { this.kind('custom_message', 'skipped'); return }
    this.kind('custom_message', 'mapped')
    this.close(id, src)
    this.open('task-notification', id, src)
    this.emit('user/message', {
      turn: this.s.turn, messageId: id, placement: 'transcript', origin: 'task-notification',
      correlation: { textKey: textKey(text) }, content: [{ kind: 'text', text }],
    }, id, src)
  }

  private message(r: Record<string, any>, id: string, src: SourcePos): void {
    const m = asObj(r['message'])
    if (!m || m['display'] === false || r['display'] === false) { this.kind('message.hidden', 'skipped'); return }
    const blocks = normalise(m['content'])
    const role = m['role']

    if (role === 'system') { this.kind('message.system', 'skipped'); return }

    if (role === 'user') {
      this.resultsIn(blocks, id, src)
      const text = blocks.filter((b) => b.type === 'text' && typeof b.text === 'string').map((b) => b.text as string).join('\n')
      const images: ContentBlock[] = []
      for (const b of blocks) {
        if (b.type === 'image' && typeof b.data === 'string') images.push(imageBlock(b as Record<string, any>, `pi-prompt:${id}:${images.length}`))
      }
      if (text.length === 0 && images.length === 0) { this.kind('message.user', 'skipped'); return }
      this.kind('message.user', 'mapped')
      this.close(id, src)
      this.open('human', id, src)
      const content: ContentBlock[] = [...(text.length > 0 ? [{ kind: 'text' as const, text }] : []), ...images]
      this.emit('user/message', {
        turn: this.s.turn, messageId: id, placement: 'transcript', origin: 'human',
        correlation: { textKey: textKey(text) }, content,
      }, id, src)
      return
    }

    if (role === 'toolResult') {
      this.kind('message.toolResult', 'mapped')
      this.result(str(m['toolCallId'], m['callId']), m['isError'] === true, m['content'], id, src)
      return
    }

    if (role === 'assistant') {
      this.kind('message.assistant', 'mapped')
      if (!this.s.open) this.open('unknown', id, src)
      const content: ContentBlock[] = []
      const calls: { callId: string; name: string; input: JsonValue }[] = []
      for (const b of blocks) {
        if (b.type === 'text' && typeof b.text === 'string' && b.text.length > 0) content.push({ kind: 'text', text: b.text })
        else if (b.type === 'thinking') {
          const thinking = str(b.thinking, b.text) ?? ''
          if (thinking.length > 0) content.push({ kind: 'reasoning', text: thinking })
        } else if (b.type === 'toolCall' && b.name !== undefined && b.callId !== undefined) {
          content.push({ kind: 'tool-use', callId: b.callId, name: b.name })
          calls.push({ callId: b.callId, name: b.name, input: (b.args ?? null) as JsonValue })
        }
      }
      const { turn, step } = this.s
      const usage = numbersOf(m['usage'])
      this.emit('assistant/message', {
        turn, step, messageId: id,
        ...(typeof m['model'] === 'string' ? { model: m['model'] } : {}),
        content,
        ...(typeof m['stopReason'] === 'string' ? { stopReason: m['stopReason'] } : {}),
        ...(usage !== undefined ? { usage } : {}),
      }, id, src)
      for (const c of calls) {
        this.emit('tool/call', { turn, step, callId: c.callId, name: c.name, input: c.input }, `${id}:call:${c.callId}`, src)
        this.s.calls[c.callId] = true
        this.s.stats.toolCalls += 1
      }
      // A provider can place a result beside its call in the same assistant record.
      this.s.step += 1
      this.resultsIn(blocks, id, src)
      this.s.step -= 1
      const stop = m['stopReason']
      const error = m['errorMessage']
      if (stop === 'error' && typeof error === 'string' && error.length > 0) {
        this.emit('assistant/attempt', { turn, step, outcome: 'api-error', detail: error }, `${id}:attempt`, src)
        this.end('error', id, src, error)
      } else if (typeof stop === 'string' && END_BY_STOP[stop] !== undefined) {
        this.end(END_BY_STOP[stop] as TurnEndReason, id, src)
      }
      this.s.step += 1
      return
    }

    this.kind(`message.${String(role)}`, 'unknown')
  }

  private resultsIn(blocks: Block[], id: string, src: SourcePos): void {
    for (const b of blocks) if (b.type === 'toolResult') this.result(b.callId, b.isError === true, b.content, id, src)
  }

  private result(callId: string | undefined, isError: boolean, raw: unknown, id: string, src: SourcePos): void {
    if (callId === undefined) return
    const content: ContentBlock[] = []
    if (typeof raw === 'string') content.push({ kind: 'text', text: raw })
    else if (Array.isArray(raw)) {
      let images = 0
      for (const v of raw) {
        const b = asObj(v)
        if (!b) continue
        if (typeof b['text'] === 'string') content.push({ kind: 'text', text: b['text'] })
        else if (b['type'] === 'image' && typeof b['data'] === 'string') content.push(imageBlock(b, `pi:${callId}:${images++}`))
      }
    }
    this.emit('tool/result', {
      turn: Math.max(this.s.turn, 0), step: Math.max(this.s.step - 1, 0), callId, isError, content,
    }, `${id}:result:${callId}`, src)
    this.s.stats.toolResults += 1
    if (this.s.calls[callId] === true) delete this.s.calls[callId]
    else this.s.stats.orphanResults += 1
  }

  private open(origin: TurnOrigin, id: string, src: SourcePos): void {
    this.s.turn += 1
    this.s.step = 0
    this.s.open = true
    this.emit('turn/start', { turn: this.s.turn, origin }, `${id}:start`, src)
  }

  private close(id: string, src: SourcePos): void {
    if (this.s.open) this.end('unterminated', id, src, undefined, `${id}:close`)
  }

  private end(reason: TurnEndReason, id: string, src: SourcePos, detail?: string, eventId = `${id}:end`): void {
    this.emit('turn/end', { turn: this.s.turn, reason, ...(detail !== undefined ? { detail } : {}) }, eventId, src)
    this.s.open = false
  }
}
