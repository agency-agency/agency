// Derived from devswha/ovis@741a7f1d (MIT), server/acp/updates.ts
// Ported: projectUpdates and grok.ts's grokEvent envelope check re-expressed as a journal decoder; chunks are joined into whole messages at boundaries.
import { createHash } from 'node:crypto'
import { asObj, emptyStats, LineDecoder, textKey } from '@factory-floor/chat-model'
import type { BaseState, ContentBlock, JsonValue, SourcePos } from '@factory-floor/chat-model'

/** A prompt being assembled from its `user_message_chunk` lines. */
export interface UserDraft { id: string; text: string; images: ContentBlock[]; src: SourcePos }
/** An answer being assembled from message and thought chunks, closed by a tool call or a boundary. */
export interface AsstDraft { id: string; text: string; thinking: string; tools: { callId: string; name: string; input: JsonValue }[]; src: SourcePos }

/** Decoder state: plain JSON, so `checkpoint()` round-trips through JSON.stringify. */
export interface GrokState extends BaseState {
  sessionId: string | null
  /** set once the log stops being readable (rewind, a broken envelope): the decoder reports nothing more */
  failed: boolean
  turn: number
  open: boolean
  step: number
  prompt: number | null
  user: UserDraft | null
  asst: AsstDraft | null
  calls: Record<string, { step: number; done: boolean }>
}

export function freshGrokState(stream = 'grok:session'): GrokState {
  return {
    v: 1, stream, consumedTo: 0, line: 0, seq: 0, lastTime: 0, held: null, stats: emptyStats(),
    sessionId: null, failed: false, turn: -1, open: false, step: 0, prompt: null, user: null, asst: null, calls: {},
  }
}

const METHODS: ReadonlySet<string> = new Set(['session/update', '_x.ai/session/update'])
const str = (v: unknown): string | undefined => typeof v === 'string' ? v : undefined

export class GrokDecoder extends LineDecoder<GrokState> {
  protected timeOf(r: Record<string, any>): number {
    const ms = asObj(asObj(r['params'])?.['_meta'])?.['agentTimestampMs']
    if (typeof ms === 'number' && Number.isFinite(ms)) return ms
    return typeof r['timestamp'] === 'number' && Number.isFinite(r['timestamp']) ? r['timestamp'] * 1000 : NaN
  }

  protected atEnd(): void {
    if (!this.s.failed) {
      this.flushUser()
      this.flushAssistant()
    }
    this.s.stats.turnsOpenAtEnd = this.s.open ? 1 : 0
  }

  protected record(r: Record<string, any>, src: SourcePos): void {
    if (this.s.failed) { this.kind('failed', 'skipped'); return }
    if (typeof r['method'] !== 'string' || !METHODS.has(r['method'])) { this.kind(`method.${String(r['method'])}`, 'skipped'); return }
    const params = asObj(r['params'])
    const u = asObj(params?.['update'])
    const kindKey = `update.${typeof u?.['sessionUpdate'] === 'string' ? u['sessionUpdate'] : 'invalid'}`
    const session = params?.['sessionId']
    if (typeof session !== 'string' || !u || typeof u['sessionUpdate'] !== 'string') { this.failClosed(kindKey, src); return }
    if (this.s.sessionId === null) {
      this.s.sessionId = session
      if (this.s.seq === 0) this.s.stream = `grok:${session}`
    } else if (session !== this.s.sessionId) { this.failClosed(kindKey, src); return }

    const meta = asObj(u['_meta'])
    const content = asObj(u['content'])
    switch (u['sessionUpdate']) {
      case 'rewind_marker':
        // Ovis cannot reconstruct a rewound history either (UpdateUnavailable).
        this.failClosed(kindKey, src)
        return
      case 'user_message_chunk': {
        const index = meta?.['promptIndex']
        if (typeof index !== 'number' || !Number.isSafeInteger(index)) { this.failClosed(kindKey, src); return }
        if (index !== this.s.prompt) {
          this.flushAssistant()
          this.flushUser()
          this.close(src)
          this.s.prompt = index
          this.s.user = { id: `p${index}:${src.line}`, text: '', images: [], src }
        }
        const user = this.s.user as UserDraft
        if (meta?.['hideFromScrollback'] !== true && content) {
          if (content['type'] === 'text' && typeof content['text'] === 'string') user.text += content['text']
          else if (content['type'] === 'image' && typeof content['data'] === 'string') {
            const ref = `grok-image:${createHash('sha256').update(Buffer.from(content['data'], 'base64')).digest('hex')}`
            const mediaType = str(content['mimeType'])
            user.images.push(mediaType !== undefined ? { kind: 'image', mediaType, ref } : { kind: 'image', ref })
          }
        }
        this.kind(kindKey, 'mapped')
        return
      }
      case 'agent_message_chunk':
      case 'agent_thought_chunk': {
        if (this.s.prompt === null) { this.failClosed(kindKey, src); return }
        this.flushUser()
        const asst = this.draft(src)
        const text = str(content?.['text'])
        if (text !== undefined) {
          if (u['sessionUpdate'] === 'agent_message_chunk') asst.text += text
          else asst.thinking += text
        }
        this.kind(kindKey, 'mapped')
        return
      }
      case 'plan': {
        if (!Array.isArray(u['entries'])) { this.kind(kindKey, 'skipped'); return }
        this.flushUser()
        this.flushAssistant()
        const items = (u['entries'] as unknown[]).map((e) => ({ text: String(asObj(e)?.['content'] ?? ''), status: String(asObj(e)?.['status'] ?? '') }))
        this.emit('plan/update', { turn: Math.max(this.s.turn, 0), items }, `line${src.line}:plan`, src)
        this.kind(kindKey, 'mapped')
        return
      }
      case 'tool_call': {
        const id = u['toolCallId']
        if (typeof id !== 'string' || this.s.prompt === null || this.s.calls[id] !== undefined) { this.failClosed(kindKey, src); return }
        this.flushUser()
        const asst = this.draft(src)
        const input = asObj(u['rawInput']) ?? {}
        const variant = input['variant']
        const name = str(u['name'])
          ?? str(asObj(meta?.['x.ai/tool'])?.['name'])
          ?? (u['kind'] === 'search' && (variant === 'WebSearch' || variant === 'XSearch') ? variant : undefined)
          ?? str(u['kind'])
          ?? id
        asst.tools.push({ callId: id, name, input: (u['rawInput'] ?? null) as JsonValue })
        // The answer text before the call and the call itself form one assistant message.
        const step = this.flushAssistant()
        this.s.calls[id] = { step, done: false }
        if (u['status'] === 'completed' || u['status'] === 'failed') this.result(id, u, src)
        this.kind(kindKey, 'mapped')
        return
      }
      case 'tool_call_update': {
        const id = u['toolCallId']
        if (typeof id !== 'string' || this.s.calls[id] === undefined) { this.failClosed(kindKey, src); return }
        if (this.s.calls[id].done) { this.kind(kindKey, 'skipped'); return }
        if (u['status'] === 'completed' || u['status'] === 'failed') { this.result(id, u, src); this.kind(kindKey, 'mapped'); return }
        this.kind(kindKey, 'skipped') // an in-progress update
        return
      }
      case 'turn_completed':
        this.flushUser()
        this.flushAssistant()
        if (this.s.open) {
          this.emit('turn/end', { turn: this.s.turn, reason: 'completed' }, `line${src.line}:end`, src)
          this.s.open = false
        }
        this.kind(kindKey, 'mapped')
        return
      default:
        this.kind(kindKey, 'unknown')
    }
  }

  private failClosed(kindKey: string, src: SourcePos): void {
    this.kind(kindKey, 'unknown')
    this.emit('notice', { kind: 'grok-unreadable', level: 'error' }, `line${src.line}:failed`, src)
    this.extra('failClosed')
    this.s.failed = true
  }

  private draft(src: SourcePos): AsstDraft {
    if (this.s.asst === null) this.s.asst = { id: `a${src.line}`, text: '', thinking: '', tools: [], src }
    return this.s.asst
  }

  private open(origin: 'human' | 'unknown', id: string, src: SourcePos): void {
    this.s.turn += 1
    this.s.step = 0
    this.s.open = true
    this.emit('turn/start', { turn: this.s.turn, origin }, `${id}:start`, src)
  }

  private close(src: SourcePos): void {
    if (!this.s.open) return
    this.emit('turn/end', { turn: this.s.turn, reason: 'unterminated' }, `line${src.line}:close`, src)
    this.s.open = false
  }

  private flushUser(): void {
    const user = this.s.user
    if (user === null) return
    this.s.user = null
    this.open('human', user.id, user.src)
    const content: ContentBlock[] = [...(user.text.length > 0 ? [{ kind: 'text' as const, text: user.text }] : []), ...user.images]
    if (content.length === 0) return
    this.emit('user/message', {
      turn: this.s.turn, messageId: user.id, placement: 'transcript', origin: 'human',
      correlation: { textKey: textKey(user.text) }, content,
    }, user.id, user.src)
  }

  /** Emit the drafted answer; returns the step it used (or the current step when there was nothing to emit). */
  private flushAssistant(): number {
    const asst = this.s.asst
    this.s.asst = null
    if (asst === null || (asst.text.length === 0 && asst.thinking.length === 0 && asst.tools.length === 0)) return this.s.step
    if (!this.s.open) this.open('unknown', asst.id, asst.src)
    const { turn, step } = this.s
    const content: ContentBlock[] = [
      ...(asst.thinking.length > 0 ? [{ kind: 'reasoning' as const, text: asst.thinking }] : []),
      ...(asst.text.length > 0 ? [{ kind: 'text' as const, text: asst.text }] : []),
      ...asst.tools.map((t) => ({ kind: 'tool-use' as const, callId: t.callId, name: t.name })),
    ]
    this.emit('assistant/message', { turn, step, messageId: asst.id, content }, asst.id, asst.src)
    for (const t of asst.tools) {
      this.emit('tool/call', { turn, step, callId: t.callId, name: t.name, input: t.input }, `${t.callId}:call`, asst.src)
      this.s.stats.toolCalls += 1
    }
    this.s.step += 1
    return step
  }

  private result(id: string, u: Record<string, any>, src: SourcePos): void {
    const call = this.s.calls[id] as { step: number; done: boolean }
    const text = (Array.isArray(u['content']) ? u['content'] as unknown[] : [])
      .map((v) => asObj(v))
      .flatMap((b) => {
        const inner = asObj(b?.['content'])
        return b?.['type'] === 'content' && inner?.['type'] === 'text' && typeof inner['text'] === 'string' ? [inner['text'] as string] : []
      })
      .join('\n')
    this.emit('tool/result', {
      turn: Math.max(this.s.turn, 0), step: call.step, callId: id, isError: u['status'] === 'failed',
      content: text.length > 0 ? [{ kind: 'text', text }] : [],
    }, `${id}:result`, src)
    call.done = true
    this.s.stats.toolResults += 1
  }
}
