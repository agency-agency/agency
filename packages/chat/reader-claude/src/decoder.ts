// From the M4b journal spike (2026-11-20), agent-journal/0-proposal.2
/**
 * Claude Code JSONL -> normalised journal (chat-model journal-contract.ts). The skeleton is the M4a/M4b spike's
 * ClaudeJsonlDecoder (claude-decoder.ts, 554 lines): feed, finish, checkpoint, stats, Turn and Step bounds, the open
 * response held as transient live rows until it settles, byte-offset resume. C2 (26 Nov 2026) ported Ovis's record
 * rules into it (resolution 11), each in its own place below and in claude-rules.ts, peer-rules.ts, metadata-rules.ts:
 *
 *  - isMeta rows are model context, never prompts (context/inject); a scheduled prompt keeps its Turn (spike);
 *  - the /clear envelope starts a fresh history: a `replace` with no entries, then seq and turns count from 0; the
 *    result of a call made before it is dropped (X4, Ovis conversation-history), not drawn as a call of the new one;
 *  - isCompactSummary is compaction/summary (spike);
 *  - an inline image block whose bytes Claude did not record is no image (X4, Ovis drops it);
 *  - a prompt typed while working (attachment queued_command, commandMode prompt, origin human or none) is a
 *    user/message with placement 'queued'; its queue-operation enqueue is inbox/op (the prompt shows once);
 *  - system local_command and informational rows are notices with their text; the same words from the other kind
 *    written within 1 s are one notice;
 *  - bash mode (<bash-input>, <bash-stdout>, <bash-stderr>, only on Claude's own rows) is command/run and
 *    command/done with the command and its streams; a typed prompt holding such tags stays a prompt;
 *  - the stop mark /^\[Request interrupted by user( for tool use)?\]$/ ends the Turn as interrupted (a notice
 *    'Stopped' when no Turn is open);
 *  - the turn end stands failed, answered or running (claudeTurnEnd), and an API error ends its Turn as 'error';
 *  - another session's message is a notice sourced peer:<name>, once per delivery; a task notification is a notice;
 *  - model, effort and permission mode are settings/change events (Ovis conversation-metadata).
 *
 * Format facts the spike measured on Claude Code 2.1.322 / 2.1.325 (M4a-journal-claude.md):
 *  - one `assistant` record per content block; records of one API response share `message.id` and `requestId`;
 *  - the only records that interleave inside one response's records are `user` tool_result records;
 *  - `api-request` precedes its response; `assistant.requestRef` equals that `api-request.id`;
 *  - `system` `turn_duration` closes a Turn; `user.turnPosition.turnIndex` numbers prompts;
 *  - subagents live in `<session>/subagents/agent-<agentId>.jsonl` with `isSidechain: true` on every row.
 */
import { asObj, emptyStats, inlineRef, numbersOf, textKey } from '@factory-floor/chat-model/decoder-base'
import type {
  ContentBlock, Correlation, DecoderStats, JournalChange, JournalDecoder, JournalEntry, JournalEvent,
  JournalEventMap, JournalEventType, JsonValue, LiveChunkEvent, SourcePos, StreamId, TurnOrigin,
} from '@factory-floor/chat-model/journal-contract'
import {
  bashInput, bashStreams, capNotice, isClaudeStopEntry, localCommandOutput, localCommandStreams, ownRecord,
  stripTerminalControls, taskNotification, taskNoticeText, turnEndStep, unwrapPastes, type ClaudeTurnEnd,
} from './claude-rules.ts'
import { claudeSettings } from './metadata-rules.ts'
import { claudePeerId, claudePeerNotice, isContextClear } from './peer-rules.ts'

/** Bookkeeping record types: state the harness keeps for itself, not conversation. */
export const SKIPPED_TYPES: ReadonlySet<string> = new Set([
  'mode', 'session-owner', 'atis-latch', 'file-history-snapshot', 'file-history-delta', 'api-request-shape',
  'api-request-blob', 'tools-used', 'cost-state', 'last-prompt',
  // C2: seen in the 2.1.33x corpus (counts in the receipt); fork-context-ref ties a forked subagent to its parent
  'data-flow-records', 'pr-link', 'derived-from', 'fork-context-ref',
  // C2: older 2.1.3xx sessions (remote bridge, artifact frames and their monitors)
  'bridge-session', 'frame-link', 'artifact-autoreact-ledger', 'artifact-comment-monitor',
])
const KNOWN_SYSTEM_SUBTYPES: ReadonlySet<string> = new Set([
  'turn_duration', 'compact_boundary', 'away_summary', 'scheduled_task_fire', 'informational', 'local_command',
  // C2: seen in the 2.1.33x corpus
  'agents_killed', 'model_refusal_no_fallback', 'model_refusal_fallback',
])
/** Words for a system notice that records none of its own. */
const SYSTEM_NOTICE_TEXT: { readonly [subtype: string]: string } = { agents_killed: 'Background agents were stopped' }
const META_KEYS = ['agentId', 'status', 'isAsync', 'runId', 'workflowName', 'taskId', 'taskType', 'interrupted',
  'type', 'totalToolUseCount', 'totalDurationMs', 'retrieval_status']
/** Ovis: lines of one notice Claude Code writes as separate records, a moment apart. */
const NOTICE_JOIN_MS = 1000
/** How many peer deliveries and task notices the checkpoint remembers for dedupe. */
const REMEMBER = 256

interface ToolUse { callId: string; name: string; input: JsonValue }
interface BufferedResult { data: JournalEventMap['tool/result']; time: number; id: string; src: SourcePos; link?: JournalEventMap['subagent/link'] }
interface OpenGroup {
  messageId: string
  requestKey?: string
  model?: string
  time: number
  src: SourcePos
  content: ContentBlock[]
  toolUses: ToolUse[]
  results: BufferedResult[]
  stopReason?: string
  usage?: { [key: string]: number }
}

export interface ClaudeSettingsState { model?: string; reasoning_effort?: string | null; permission_mode?: string }

export interface ClaudeDecoderState {
  v: 1
  stream: StreamId
  consumedTo: number
  line: number
  seq: number
  turn: number
  turnOpen: boolean
  step: number
  stepOpen: boolean
  group: OpenGroup | null
  calls: { [callId: string]: [turn: number, step: number] }
  pendingRequests: string[]
  lastTitle: string | null
  lastTime: number
  // ---- C2 ----
  /** /clear resets seen so far: each one began a fresh history. */
  clears: number
  /** The calls the last /clear left without a result: a result after it belongs to the history it ended (absent in older checkpoints). */
  cleared?: string[]
  /** claudeTurnEnd over the records so far. */
  turnEnd: ClaudeTurnEnd
  /** The API error text the open Turn last ended a step on, until an answer replaces it. */
  failed: string | null
  /** Settings last stated (emitted as settings/change on change). */
  settings: ClaudeSettingsState
  /** The last notice, for the 'same words from the other kind' rule. */
  lastNotice: { source: string; text: string; time: number; seq: number } | null
  /** Peer deliveries (from|msg_id) and task notices (task id|status) already shown. */
  peers: string[]
  tasks: string[]
  stats: DecoderStats & { extra: { [key: string]: number } }
}

function blocksOf(content: unknown): any[] {
  if (typeof content === 'string') return content.length > 0 ? [{ type: 'text', text: content }] : []
  return Array.isArray(content) ? content : []
}

/** Claude content block -> journal block (images become references, as DSH image refs do). */
function toBlock(b: any, thinkingAsText = false): ContentBlock {
  switch (b?.type) {
    case 'text': return { kind: 'text', text: String(b.text ?? '') }
    case 'thinking': {
      const text = String(b.thinking ?? b.text ?? '')
      // Ovis: Claude Code prints an "updates" record's thinking as narration between the tools
      return thinkingAsText && text.trim().length > 0 ? { kind: 'text', text } : { kind: 'reasoning', text }
    }
    case 'redacted_thinking': return { kind: 'reasoning', text: '', redacted: true }
    case 'tool_use': return { kind: 'tool-use', callId: String(b.id), name: String(b.name) }
    case 'image': {
      const s = asObj(b.source)
      // Ovis: an inline picture whose bytes Claude did not record is nothing to show
      if (s?.type === 'base64' && typeof s.data !== 'string') return { kind: 'other', sourceType: 'image' }
      return { kind: 'image', ...(s?.media_type ? { mediaType: String(s.media_type) } : {}), ref: s?.type === 'base64' ? inlineRef(s.data) : String(s?.url ?? s?.path ?? '?') }
    }
    case 'document': {
      const s = asObj(b.source)
      return { kind: 'document', ...(s?.media_type ? { mediaType: String(s.media_type) } : {}), ref: s?.type === 'base64' ? inlineRef(s.data) : String(s?.url ?? '?') }
    }
    default: return { kind: 'other', sourceType: String(b?.type ?? typeof b) }
  }
}

/** A prompt's blocks with Claude's paste wrappers taken off, as its own TUI shows them. */
function promptBlock(b: any): ContentBlock {
  if (b?.type === 'text') return { kind: 'text', text: unwrapPastes(String(b.text ?? '')) }
  return toBlock(b)
}

function plainText(blocks: any[]): string | null {
  if (blocks.length !== 1 || blocks[0]?.type !== 'text') return null
  return String(blocks[0].text ?? '')
}

function slashKind(text: string): 'run' | 'done' | null {
  const t = text.trimStart()
  if (t.startsWith('<command-name>') || t.startsWith('<command-message>')) return 'run'
  if (t.startsWith('<local-command-stdout>') || t.startsWith('<local-command-stderr>') || t.startsWith('<local-command-caveat>')) return 'done'
  return null
}

/** `/name args` from a slash command's echo (`<command-name>/name</command-name>…<command-args>args</command-args>`). */
function slashCommand(text: string): string | undefined {
  const name = /<command-name>\s*([^<]*?)\s*<\/command-name>/.exec(text)?.[1]
  if (!name) return undefined
  const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1]?.trim()
  return args ? `${name} ${args}` : name
}

function originOf(r: Record<string, any>, sidechain: boolean): TurnOrigin {
  const kind = asObj(r.origin)?.kind
  if (kind === 'human') return 'human'
  if (kind === 'task-notification' || r.turnOrigin === 'task_notification') return 'task-notification'
  if (r.turnOrigin === 'scheduled') return 'scheduled'
  if (r.turnOrigin === 'human') return 'human'
  if (sidechain || r.isSidechain === true) return 'subagent-task'
  return 'unknown'
}

function remember(list: string[], key: string): void {
  list.push(key)
  if (list.length > REMEMBER) list.splice(0, list.length - REMEMBER)
}

export class ClaudeJsonlDecoder implements JournalDecoder<ClaudeDecoderState> {
  private s: ClaudeDecoderState
  private buf: Buffer = Buffer.alloc(0)
  private out: JournalChange[] = []
  private sidechain: boolean

  constructor(stream: StreamId, state?: ClaudeDecoderState) {
    this.s = state ? structuredClone(state) : {
      v: 1, stream, consumedTo: 0, line: 0, seq: 0, turn: 0, turnOpen: false, step: 0, stepOpen: false, group: null,
      calls: {}, pendingRequests: [], lastTitle: null, lastTime: 0,
      clears: 0, turnEnd: null, failed: null, settings: {}, lastNotice: null, peers: [], tasks: [],
      stats: emptyStats(),
    }
    this.sidechain = this.s.stream.includes('/agent-')
  }

  /** Resume from a JSON checkpoint; the caller reads the file again from `state.consumedTo`. */
  static resume(state: ClaudeDecoderState): ClaudeJsonlDecoder {
    return new ClaudeJsonlDecoder(state.stream, state)
  }

  checkpoint(): ClaudeDecoderState { return structuredClone(this.s) }
  stats(): ClaudeDecoderState['stats'] { return this.s.stats }
  /** How the last turn stands (Ovis claudeTurnEnd): 'failed', 'answered', 'running', or null before any. */
  turnState(): ClaudeTurnEnd { return this.s.turnEnd }
  /** The model, effort and permission mode the records stated last. */
  settings(): ClaudeSettingsState { return { ...this.s.settings } }
  /** How many /clear resets the file holds so far (each began a fresh history). */
  clears(): number { return this.s.clears }

  feed(bytes: Uint8Array): JournalChange[] {
    this.buf = this.buf.length > 0 ? Buffer.concat([this.buf, bytes]) : Buffer.from(bytes)
    let start = 0
    for (;;) {
      const nl = this.buf.indexOf(0x0a, start)
      if (nl < 0) break
      this.line(this.buf.subarray(start, nl))
      start = nl + 1
    }
    this.buf = Buffer.from(this.buf.subarray(start))
    return this.drain()
  }

  /** End of a closed file: decode a final unterminated line, then settle the open response. Turns stay as they are. */
  finish(): JournalChange[] {
    if (this.buf.length > 0) {
      const rest = this.buf
      this.buf = Buffer.alloc(0)
      this.line(rest, false)
    }
    this.closeGroup('finish')
    const st = this.s.stats
    st.turnsOpenAtEnd = this.s.turnOpen ? 1 : 0
    st.pendingAttemptsAtEnd = this.s.pendingRequests.length
    st.extra.unansweredCalls = Object.keys(this.s.calls).length
    return this.drain()
  }

  // ---- record dispatch -------------------------------------------------------------------------------------------

  private line(raw: Buffer, terminated = true): void {
    const src: SourcePos = { offset: this.s.consumedTo, length: raw.length, line: this.s.line }
    this.s.consumedTo += raw.length + (terminated ? 1 : 0)
    this.s.line += 1
    const st = this.s.stats
    st.bytes += raw.length + (terminated ? 1 : 0)
    if (raw.length === 0) return
    st.records += 1
    if (raw.length > st.maxRecordBytes) st.maxRecordBytes = raw.length
    let r: Record<string, any> | null
    try { r = asObj(JSON.parse(raw.toString('utf8'))) } catch { r = null }
    if (!r) { st.malformed += 1; return }
    const t = Date.parse(r.timestamp)
    if (Number.isFinite(t)) this.s.lastTime = t
    this.record(r, src)
  }

  private kind(key: string, cls: 'mapped' | 'skipped' | 'unknown'): void {
    const k = (this.s.stats.byKind[key] ??= { seen: 0, mapped: 0, skipped: 0, unknown: 0 })
    k.seen += 1
    k[cls] += 1
  }

  private extra(key: string, n = 1): void { this.s.stats.extra[key] = (this.s.stats.extra[key] ?? 0) + n }

  private record(r: Record<string, any>, src: SourcePos): void {
    const type = typeof r.type === 'string' ? r.type : '<none>'
    // Older Claude Code wrote sidechain rows into the main file; they belong to a child stream.
    if (!this.sidechain && r.isSidechain === true) return this.kind(`sidechain-row.${type}`, 'skipped')
    const step = turnEndStep(this.sidechain && r.isSidechain === true ? { ...r, isSidechain: false } : r)
    if (step !== undefined) this.s.turnEnd = step
    this.dispatch(r, src, type)
    // After the record's own events, so seq order stays file order (a prompt's mode follows the prompt).
    this.noteSettings(r, src)
  }

  private dispatch(r: Record<string, any>, src: SourcePos, type: string): void {
    // Ovis order: another session's message first (it can be a meta row), then the /clear reset, then the rest.
    const peer = claudePeerNotice(r)
    if (peer !== null) return this.peer(r, peer, src, type)
    if (isContextClear(r)) return this.clear(r, src)
    switch (type) {
      case 'assistant': return this.assistant(r, src)
      case 'user': return this.user(r, src)
      case 'system': return this.system(r, src)
      case 'attachment': return this.attachment(r, src)
      case 'queue-operation': return this.queueOp(r, src)
      case 'permission-mode': return this.kind(type, 'mapped') // its value went to noteSettings
      case 'api-request': {
        // Tracked only inside a Turn: an unanswered request becomes `assistant/attempt` at Turn end.
        if (this.s.turnOpen && typeof r.id === 'string') this.s.pendingRequests.push(r.id)
        this.extra(`api-request.querySource.${String(r.querySource)}`)
        return this.kind(type, 'mapped')
      }
      case 'ai-title': {
        const title = typeof r.aiTitle === 'string' ? r.aiTitle : null
        if (title !== null && title !== this.s.lastTitle) {
          this.s.lastTitle = title
          this.emit('session/title', { title }, this.anchor(r, src), src, true)
          return this.kind(type, 'mapped')
        }
        return this.kind(type, 'skipped')
      }
      default:
        return this.kind(type, SKIPPED_TYPES.has(type) ? 'skipped' : 'unknown')
    }
  }

  private anchor(r: Record<string, any>, src: SourcePos): string {
    return typeof r.uuid === 'string' ? r.uuid : `@${src.offset}`
  }

  // ---- Ovis: settings, peers, /clear ---------------------------------------------------------------------------------

  /** Ovis conversation-metadata: model, effort and permission mode, as settings/change events when they change. */
  private noteSettings(r: Record<string, any>, src: SourcePos): void {
    const set = claudeSettings(r)
    const keys = ['model', 'reasoning_effort', 'permission_mode'] as const
    for (const key of keys) {
      if (!(key in set)) continue
      const value = set[key] ?? null
      if ((this.s.settings[key] ?? null) === value && key in this.s.settings) continue
      ;(this.s.settings as Record<string, unknown>)[key] = value
      this.emit('settings/change', { key, value }, `${this.anchor(r, src)}:settings/${key}`, src, true)
    }
  }

  private peer(r: Record<string, any>, peer: { text: string; source: string }, src: SourcePos, type: string): void {
    const key = type === 'attachment' ? 'attachment.queued_command.peer' : 'user.peer'
    const id = claudePeerId(r)
    if (id !== null && this.s.peers.includes(id)) return this.kind(`${key}-repeat`, 'skipped')
    if (id !== null) remember(this.s.peers, id)
    this.closeGroup('peer')
    this.notice(r, src, { kind: 'peer', text: peer.text, source: peer.source })
    this.kind(key, 'mapped')
  }

  /** The /clear envelope: everything before it is gone; a fresh history starts at seq 0, Turn 0. */
  private clear(r: Record<string, any>, src: SourcePos): void {
    const s = this.s
    s.clears += 1
    s.cleared = [...Object.keys(s.calls), ...(s.group?.toolUses.map(u => u.callId) ?? [])]
    s.seq = 0; s.turn = 0; s.turnOpen = false; s.step = 0; s.stepOpen = false; s.group = null
    s.calls = {}; s.pendingRequests = []; s.lastTitle = null; s.turnEnd = null; s.failed = null; s.lastNotice = null
    this.out = [{ kind: 'replace', entries: [] }]
    // The settings still hold after a clear: restate them so the fresh history carries them.
    const anchor = this.anchor(r, src)
    for (const [key, value] of Object.entries(s.settings)) {
      this.emit('settings/change', { key, value: (value ?? null) as JsonValue }, `${anchor}:clear/settings/${key}`, src, true)
    }
    this.kind('user.context-clear', 'mapped')
  }

  /** A notice; the same words from the other of local-command/informational, written together, are one notice. */
  private notice(r: Record<string, any>, src: SourcePos, data: JournalEventMap['notice']): void {
    const last = this.s.lastNotice
    const text = data.text ?? ''
    const pair = (a: string, b: string) => (a === 'local-command' && b === 'informational') || (a === 'informational' && b === 'local-command')
    if (last && data.source && pair(last.source, data.source) && last.seq === this.s.seq - 1
      && Math.abs(this.s.lastTime - last.time) <= NOTICE_JOIN_MS && (last.text === text || last.text.split('\n').includes(text))) {
      this.extra('notice.said-by-other-kind')
      return
    }
    this.emit('notice', data, `${this.anchor(r, src)}:notice`, src, true)
    this.s.lastNotice = data.source && text ? { source: data.source, text, time: this.s.lastTime, seq: this.s.seq - 1 } : null
  }

  /** A task notification as a notice, once per task id and status. False when it is no task notification. */
  private taskNotice(r: Record<string, any>, src: SourcePos, text: unknown): boolean {
    if (typeof text !== 'string') return false
    const n = taskNotification(text)
    if (n === null) return false
    const key = `${n.taskId ?? textKey(text)}|${n.status ?? ''}`
    if (this.s.tasks.includes(key)) { this.extra('task-notice.repeat'); return true }
    remember(this.s.tasks, key)
    this.notice(r, src, { kind: 'task-notification', text: taskNoticeText(n), source: 'task', ...(n.status ? { level: n.status } : {}) })
    return true
  }

  // ---- assistant ---------------------------------------------------------------------------------------------------

  private assistant(r: Record<string, any>, src: SourcePos): void {
    const m = asObj(r.message) ?? {}
    const content = blocksOf(m.content)
    const requestKey = typeof r.requestRef === 'string' ? r.requestRef : typeof r.requestId === 'string' ? r.requestId : undefined
    if (requestKey !== undefined) this.s.pendingRequests = this.s.pendingRequests.filter(x => x !== requestKey)
    if (r.isApiErrorMessage === true) {
      // Ovis: the answer Claude Code wrote for a request the API refused; its text is the error.
      this.closeGroup('api-error')
      this.ensureTurn(r, src)
      const detail = capNotice(content.filter(b => b?.type === 'text').map(b => String(b.text ?? '')).join('\n').trim())
      this.s.failed = detail
      this.emit('assistant/attempt', { turn: this.s.turn, step: this.s.step, ...(requestKey ? { requestKey } : {}), outcome: 'api-error', ...(detail ? { detail } : {}) }, `${this.anchor(r, src)}:attempt`, src)
      return this.kind('assistant.api-error', 'mapped')
    }
    if (m.model === '<synthetic>' && plainText(content) === 'No response requested.') return this.kind('assistant.synthetic-placeholder', 'skipped')
    if (r.isVirtual === true) this.extra('assistant.virtual')
    this.s.failed = null
    const messageId = typeof m.id === 'string' ? m.id : `@${src.offset}`
    if (this.s.group && this.s.group.messageId !== messageId) this.closeGroup('next-step')
    if (!this.s.group) {
      this.ensureTurn(r, src)
      if (this.s.stepOpen) this.emit('step/end', { turn: this.s.turn, step: this.s.step }, `${messageId}:step/end-prev`, src)
      this.s.step += 1
      this.s.stepOpen = true
      this.emit('step/start', { turn: this.s.turn, step: this.s.step, ...(requestKey ? { requestKey } : {}) }, `${messageId}:step/start`, src)
      this.s.group = { messageId, ...(requestKey ? { requestKey } : {}), time: this.s.lastTime, src, content: [], toolUses: [], results: [] }
    }
    const g = this.s.group as OpenGroup
    if (typeof m.model === 'string') g.model = m.model
    if (typeof m.stop_reason === 'string') g.stopReason = m.stop_reason
    const usage = numbersOf(m.usage)
    if (usage) g.usage = usage
    const updates = r.thinkingDisplay === 'updates'
    for (const b of content) {
      const block = toBlock(b, updates)
      g.content.push(block)
      if (b?.type === 'tool_use') g.toolUses.push({ callId: String(b.id), name: String(b.name), input: (b.input ?? null) as JsonValue })
      this.transient(g.messageId, block)
    }
    this.kind('assistant', 'mapped')
  }

  /** Settle the open response: transient rows give way to one durable assistant/message, then its tool calls. */
  private closeGroup(trigger = 'other'): void {
    const g = this.s.group
    if (!g) return
    this.s.group = null
    this.extra(`overlay.closedBy.${trigger}`)
    const event = this.make('assistant/message', {
      turn: this.s.turn, step: this.s.step, messageId: g.messageId, ...(g.model ? { model: g.model } : {}),
      content: g.content, ...(g.stopReason ? { stopReason: g.stopReason } : {}), ...(g.usage ? { usage: g.usage } : {}),
    }, `${g.messageId}:assistant/message`, g.src, g.time)
    this.out.push({ kind: 'settle-assistant', attemptId: g.messageId, entry: { type: 'event', event } })
    this.s.stats.settles += 1
    for (const u of g.toolUses) {
      this.emit('tool/call', { turn: this.s.turn, step: this.s.step, callId: u.callId, name: u.name, input: u.input }, `${g.messageId}:tool/call:${u.callId}`, g.src, false, g.time)
      this.s.calls[u.callId] = [this.s.turn, this.s.step]
      this.s.stats.toolCalls += 1
    }
    for (const b of g.results) this.emitResult(b)
  }

  private transient(attemptId: string, chunk: ContentBlock): void {
    const event: LiveChunkEvent = {
      type: 'assistant/live-chunk', seq: this.s.seq - 1, time: this.s.lastTime,
      data: { attemptId, turn: this.s.turn, step: this.s.step, chunk },
    }
    this.push({ type: 'transient', event })
    this.s.stats.transientChunks += 1
  }

  // ---- user --------------------------------------------------------------------------------------------------------

  private user(r: Record<string, any>, src: SourcePos): void {
    const raw = asObj(r.message)?.content
    const blocks = blocksOf(raw)
    const results = blocks.filter(b => b?.type === 'tool_result')
    const anchor = this.anchor(r, src)
    if (results.length > 0) {
      if (results.length !== blocks.length) this.extra('user.tool_result-with-other-blocks')
      for (const b of results) this.toolResult(r, b, results.length === 1, anchor, src)
      return this.kind('user.tool_result', 'mapped')
    }
    this.closeGroup(typeof r.interruptedMessageId === 'string' ? 'turn-end-interrupted' : 'user-record')
    if (blocks.length === 0 && typeof r.interruptedMessageId !== 'string') return this.kind('user.empty', 'skipped')
    const text = plainText(blocks)
    // Ovis stop mark: Claude's own row, one text block, the exact mark (never a typed prompt).
    if (typeof r.interruptedMessageId === 'string' || isClaudeStopEntry(r, raw)) {
      if (this.s.turnOpen) this.endTurn('interrupted', anchor, src)
      else this.notice(r, src, { kind: 'stopped', text: 'Stopped', source: 'stopped' })
      return this.kind('user.interrupt', 'mapped')
    }
    if (r.isCompactSummary === true) {
      this.emit('compaction/summary', { turn: this.s.turn, messageId: anchor, content: blocks.map(b => toBlock(b)) }, `${anchor}:compaction/summary`, src)
      return this.kind('user.compact-summary', 'mapped')
    }
    // Ovis: a meta row is what Claude told the model, never anyone's prompt. A scheduled prompt (spike) keeps its Turn.
    if (r.isMeta === true && r.turnOrigin !== 'scheduled') {
      this.emit('context/inject', { turn: this.s.turn, kind: 'meta-user', messageId: anchor }, `${anchor}:context/inject`, src, true)
      return this.kind('user.meta', 'mapped')
    }
    const own = ownRecord(r)
    if (text !== null) {
      // Ovis bash mode: only Claude's own rows; a typed prompt that holds the tags is a prompt.
      const command = own ? bashInput(text) : null
      if (command !== null) {
        this.emit('command/run', { kind: 'bash', messageId: anchor, content: blocks.map(b => toBlock(b)), command }, `${anchor}:command`, src)
        return this.kind('user.bash-input', 'mapped')
      }
      const printed = own && text.trimStart().startsWith('<bash-std') ? bashStreams(text) : null
      if (printed !== null) {
        this.emit('command/done', { kind: 'bash', messageId: anchor, content: blocks.map(b => toBlock(b)), stdout: capNotice(printed.stdout), stderr: capNotice(printed.stderr) }, `${anchor}:command`, src)
        return this.kind('user.bash-output', 'mapped')
      }
      const slash = slashKind(text)
      if (slash === 'run') {
        const name = slashCommand(text)
        this.emit('command/run', { kind: 'slash', messageId: anchor, content: blocks.map(b => toBlock(b)), ...(name ? { command: name } : {}) }, `${anchor}:command`, src)
        return this.kind('user.command-run', 'mapped')
      }
      if (slash === 'done') {
        const s = localCommandStreams(text)
        this.emit('command/done', { kind: 'slash', messageId: anchor, content: blocks.map(b => toBlock(b)), ...(s ? { stdout: capNotice(s.stdout.trim()), stderr: capNotice(s.stderr.trim()) } : {}) }, `${anchor}:command`, src)
        return this.kind('user.command-done', 'mapped')
      }
    }
    const origin = originOf(r, this.sidechain)
    const turnIndex = asObj(r.turnPosition)?.turnIndex
    // Ovis: a task notification is no one's typing. It opens its Turn (the model answers it) as a notice.
    if (origin === 'task-notification' || (own && text !== null && taskNotification(text) !== null)) {
      this.openTurn('task-notification', typeof turnIndex === 'number' ? turnIndex : undefined, anchor, src)
      if (!this.taskNotice(r, src, text ?? this.joinText(blocks))) {
        this.notice(r, src, { kind: 'task-notification', text: 'Background task update', source: 'task' })
      }
      return this.kind('user.task-notification', 'mapped')
    }
    this.openTurn(origin, typeof turnIndex === 'number' ? turnIndex : undefined, anchor, src)
    const content = blocks.map(promptBlock)
    this.emit('user/message', {
      turn: this.s.turn, messageId: anchor, placement: 'transcript', origin,
      correlation: this.correlation(r, this.joinText(content)), content,
    }, `${anchor}:user/message`, src)
    this.kind(r.isMeta === true ? 'user.scheduled-prompt' : 'user.prompt', 'mapped')
  }

  private joinText(blocks: any[]): string {
    return blocks.filter(b => b?.type === 'text' || b?.kind === 'text').map(b => String(b.text ?? '')).join('\n')
  }

  private correlation(r: Record<string, any>, text: string): Correlation {
    return {
      ...(typeof r.promptId === 'string' ? { promptId: r.promptId } : {}),
      ...(text.length > 0 ? { textKey: textKey(text) } : {}),
    }
  }

  private toolResult(r: Record<string, any>, b: any, single: boolean, anchor: string, src: SourcePos): void {
    const callId = String(b.tool_use_id)
    const g = this.s.group
    const inGroup = g !== null && g.toolUses.some(u => u.callId === callId)
    if (!inGroup && this.s.calls[callId] === undefined && this.s.cleared?.includes(callId)) {
      this.extra('tool-result.before-clear')
      return
    }
    if (!inGroup) this.closeGroup('foreign-tool-result')
    const known = inGroup ? [this.s.turn, this.s.step] : this.s.calls[callId]
    if (!known) this.s.stats.orphanResults += 1
    const [turn, step] = known ?? [this.s.turn, this.s.step]
    const tur = asObj(r.toolUseResult)
    const meta: { [key: string]: JsonValue } = {}
    if (single && tur) {
      for (const k of META_KEYS) { const v = tur[k]; if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') meta[k] = v }
      if (Array.isArray(tur.structuredPatch)) meta.hasPatch = true
    }
    const data: JournalEventMap['tool/result'] = {
      turn: turn as number, step: step as number, callId, isError: b.is_error === true,
      content: blocksOf(b.content).map(x => toBlock(x)), ...(Object.keys(meta).length > 0 ? { meta } : {}),
    }
    let link: JournalEventMap['subagent/link'] | undefined
    if (single && tur && typeof tur.agentId === 'string') {
      link = { turn: turn as number, callId, kind: 'agent', agentId: tur.agentId, child: `${this.s.stream.split('/')[0]}/agent-${tur.agentId}`, ...(typeof tur.isAsync === 'boolean' ? { async: tur.isAsync } : {}) }
    } else if (single && tur && typeof tur.runId === 'string') {
      link = { turn: turn as number, callId, kind: 'workflow', runId: tur.runId }
    }
    // Ovis: a TaskStop that succeeded (its result names the background shell it stopped) is that command's `cancelled` end.
    if (single && tur && tur.task_type === 'shell' && typeof tur.task_id === 'string' && b.is_error !== true) {
      const key = `${tur.task_id}|cancelled`
      if (!this.s.tasks.includes(key)) {
        remember(this.s.tasks, key)
        this.notice(r, src, { kind: 'task-notification', text: `Background command ${tur.task_id} stopped`, source: 'task', level: 'cancelled' })
      }
    }
    const item: BufferedResult = { data, time: this.s.lastTime, id: `${anchor}:tool/result:${callId}`, src, ...(link ? { link } : {}) }
    if (inGroup) {
      (g as OpenGroup).results.push(item)
      this.transient((g as OpenGroup).messageId, { kind: 'tool-result', callId })
    } else {
      this.emitResult(item)
    }
  }

  private emitResult(b: BufferedResult): void {
    this.emit('tool/result', b.data, b.id, b.src, false, b.time)
    delete this.s.calls[b.data.callId]
    this.s.stats.toolResults += 1
    if (b.link) this.emit('subagent/link', b.link, `${b.id}:link`, b.src, false, b.time)
  }

  // ---- system, attachment, queue -------------------------------------------------------------------------------------

  private system(r: Record<string, any>, src: SourcePos): void {
    const subtype = String(r.subtype ?? '<none>')
    const key = `system.${subtype}`
    const anchor = this.anchor(r, src)
    this.closeGroup(subtype === 'turn_duration' ? 'turn-end-completed' : `system-${subtype}`)
    const level = typeof r.level === 'string' ? { level: r.level } : {}
    switch (subtype) {
      case 'turn_duration':
        if (this.s.turnOpen) this.endTurn('completed', anchor, src, typeof r.durationMs === 'number' ? r.durationMs : undefined)
        else this.extra('turn_duration-without-open-turn')
        return this.kind(key, 'mapped')
      case 'compact_boundary': {
        const cm = asObj(r.compactMetadata) ?? {}
        this.emit('compaction/end', {
          ...(typeof cm.trigger === 'string' ? { trigger: cm.trigger } : {}),
          ...(typeof cm.preTokens === 'number' ? { preTokens: cm.preTokens } : {}),
          ...(typeof cm.postTokens === 'number' ? { postTokens: cm.postTokens } : {}),
        }, `${anchor}:compaction/end`, src)
        return this.kind(key, 'mapped')
      }
      case 'scheduled_task_fire':
        this.emit('schedule/fire', { turn: this.s.turn }, `${anchor}:schedule/fire`, src, true)
        return this.kind(key, 'mapped')
      case 'local_command': {
        // Ovis: a slash command answers in the terminal, not through the model; its words read as a notice.
        const text = localCommandOutput(r.content)
        if (text.length === 0) return this.kind(`${key}.empty`, 'skipped')
        this.notice(r, src, { kind: subtype, ...level, text, source: 'local-command' })
        return this.kind(key, 'mapped')
      }
      case 'informational': {
        // Ovis: Claude Code's own notices (an unknown command, a usage limit, a message another session held).
        const text = typeof r.content === 'string' ? capNotice(stripTerminalControls(r.content).trim()) : ''
        if (text.length === 0) return this.kind(`${key}.empty`, 'skipped')
        this.notice(r, src, { kind: subtype, ...level, text, source: 'informational' })
        return this.kind(key, 'mapped')
      }
      case 'stop_hook_summary': {
        // C12 (measured on 2.1.331): Claude writes one after every Stop hook run, and the approval hub's private
        // --settings gives every floor-launched Claude a Stop hook. A clean one (no error, nothing prevented) is
        // bookkeeping; a failed or blocking hook still reads as a notice.
        const errors = Array.isArray(r.hookErrors) ? r.hookErrors.length : 0
        if (errors === 0 && r.preventedContinuation !== true) return this.kind(key, 'skipped')
        const reason = typeof r.stopReason === 'string' ? capNotice(stripTerminalControls(r.stopReason).trim()) : ''
        const text = r.preventedContinuation === true && reason ? reason : `A Stop hook failed (${errors} error${errors === 1 ? '' : 's'})`
        this.notice(r, src, { kind: subtype, ...level, text, source: 'stop-hook' })
        return this.kind(key, 'mapped')
      }
      default: {
        const text = typeof r.content === 'string' ? capNotice(stripTerminalControls(r.content).trim()) : SYSTEM_NOTICE_TEXT[subtype] ?? ''
        this.notice(r, src, { kind: subtype, ...level, ...(text ? { text, source: subtype.replace(/_/g, '-') } : {}) })
        return this.kind(key, KNOWN_SYSTEM_SUBTYPES.has(subtype) ? 'mapped' : 'unknown')
      }
    }
  }

  private attachment(r: Record<string, any>, src: SourcePos): void {
    const a = asObj(r.attachment) ?? {}
    const at = String(a.type ?? '<none>')
    const anchor = this.anchor(r, src)
    this.closeGroup(`attachment-${at}`)
    if (at === 'queued_command') {
      const mode = typeof a.commandMode === 'string' ? a.commandMode : 'prompt'
      const kind = asObj(a.origin)?.kind
      if (mode === 'task-notification' || kind === 'task-notification') {
        if (!this.taskNotice(r, src, a.prompt)) this.notice(r, src, { kind: 'task-notification', text: 'Background task update', source: 'task' })
        return this.kind('attachment.queued_command.task-notification', 'mapped')
      }
      if (mode === 'prompt' && (kind === 'human' || kind === undefined) && a.isMeta !== true && r.isMeta !== true) {
        // Ovis: a prompt typed while the agent worked, taken in by the running Turn. Measured on 2.1.331: origin
        // human, or no origin with hostsOwnTurn; always absorbed mid-turn, with no user row repeating it.
        const content = blocksOf(a.prompt).map(promptBlock)
        const text = this.joinText(content)
        if (text.trim().length === 0 && content.every(b => b.kind === 'text')) return this.kind('attachment.queued_command.empty', 'skipped')
        if (!this.s.turnOpen) this.openTurn('queued', undefined, anchor, src)
        this.emit('user/message', {
          turn: this.s.turn, messageId: anchor, placement: 'queued', origin: kind === 'human' ? 'human' : 'unknown',
          correlation: { ...this.correlation(r, text), ...(typeof a.delivery_id === 'string' ? { deliveryId: a.delivery_id } : {}) },
          content,
        }, `${anchor}:user/message`, src)
        return this.kind('attachment.queued_command', 'mapped')
      }
      this.emit('context/inject', { turn: this.s.turn, kind: `queued_command.${mode}`, messageId: anchor }, `${anchor}:context/inject`, src, true)
      return this.kind(`attachment.queued_command.${mode}`, 'mapped')
    }
    this.emit('context/inject', { turn: this.s.turn, kind: at, ...(typeof r.renderedRole === 'string' ? { role: r.renderedRole } : {}), messageId: anchor }, `${anchor}:context/inject`, src, true)
    this.kind(`attachment.${at}`, 'mapped')
  }

  /** Whether a row names a session other than the one this stream follows; an unbound stream or a row with no session is not foreign. */
  private foreign(r: Record<string, any>): boolean {
    const own = this.s.stream.replace(/^claude:/, '').split('/')[0]
    return typeof r.sessionId === 'string' && r.sessionId !== '' && own !== undefined && own !== '' && own !== 'unbound' && r.sessionId !== own
  }

  private queueOp(r: Record<string, any>, src: SourcePos): void {
    const map: { [k: string]: JournalEventMap['inbox/op']['op'] } = { enqueue: 'enqueue', dequeue: 'dequeue', remove: 'remove', popAll: 'clear' }
    const op = map[String(r.operation)]
    if (!op) return this.kind(`queue-operation.${String(r.operation)}`, 'unknown')
    this.emit('inbox/op', {
      op, ...(typeof r.deliveryId === 'string' ? { deliveryId: r.deliveryId } : {}),
      ...(typeof r.content === 'string' && r.content.length > 0 ? { textKey: textKey(unwrapPastes(r.content)) } : {}),
    }, `@${src.offset}:inbox/op`, src)
    // Ovis: a background task's completion can arrive only in its enqueue. A row that names another session than this
    // stream's (a fork or a resume copies them in) is not this session's end (Ovis claude-command-history).
    if (op === 'enqueue' && !this.foreign(r)) this.taskNotice(r, src, r.content)
    this.kind(`queue-operation.${String(r.operation)}`, 'mapped')
  }

  // ---- Turn and Step bounds ------------------------------------------------------------------------------------------

  private openTurn(origin: TurnOrigin, sourceTurnIndex: number | undefined, anchor: string, src: SourcePos): void {
    if (this.s.turnOpen) this.endTurn('unterminated', `${anchor}:pre`, src)
    this.s.turn += 1
    this.s.turnOpen = true
    this.s.step = 0
    this.s.stepOpen = false
    this.s.pendingRequests = []
    this.s.failed = null
    this.emit('turn/start', { turn: this.s.turn, origin, ...(sourceTurnIndex !== undefined ? { sourceTurnIndex } : {}) }, `${anchor}:turn/start`, src)
  }

  private ensureTurn(r: Record<string, any>, src: SourcePos): void {
    if (this.s.turnOpen) return
    this.extra('turn-opened-by-non-prompt')
    this.openTurn(this.sidechain ? 'subagent-task' : 'unknown', undefined, `${this.anchor(r, src)}:implicit`, src)
  }

  private endTurn(reason: JournalEventMap['turn/end']['reason'], anchor: string, src: SourcePos, durationMs?: number): void {
    this.closeGroup(`turn-end-${reason}`)
    for (const requestKey of this.s.pendingRequests) {
      this.emit('assistant/attempt', { turn: this.s.turn, step: this.s.step, requestKey, outcome: 'no-response' }, `${requestKey}:attempt`, src)
    }
    this.s.pendingRequests = []
    if (this.s.stepOpen) this.emit('step/end', { turn: this.s.turn, step: this.s.step }, `${anchor}:step/end`, src)
    this.s.stepOpen = false
    // Ovis claudeTurnEnd 'failed': the Turn's last word was an API error, so it ended in that error.
    const failed = this.s.failed
    const end = failed !== null && reason !== 'interrupted' ? { reason: 'error' as const, detail: failed } : { reason }
    this.emit('turn/end', { turn: this.s.turn, ...end, ...(durationMs !== undefined ? { durationMs } : {}) }, `${anchor}:turn/end`, src)
    this.s.turnOpen = false
    this.s.failed = null
  }

  // ---- emission ----------------------------------------------------------------------------------------------------

  private make<K extends JournalEventType>(type: K, data: JournalEventMap[K], id: string, src: SourcePos, time: number, ignorable = false): JournalEvent<K> {
    const event = { type, seq: this.s.seq, time, id, stream: this.s.stream, src, ...(ignorable ? { ignorable: true as const } : {}), data } as unknown as JournalEvent<K>
    this.s.seq += 1
    this.s.stats.events[type] = (this.s.stats.events[type] ?? 0) + 1
    return event
  }

  private emit<K extends JournalEventType>(type: K, data: JournalEventMap[K], id: string, src: SourcePos, ignorable = false, time?: number): void {
    this.push({ type: 'event', event: this.make(type, data, id, src, time ?? this.s.lastTime, ignorable) as JournalEvent })
  }

  /** Coalesce consecutive appends into one `append` change. */
  private push(entry: JournalEntry): void {
    const last = this.out[this.out.length - 1]
    if (last && last.kind === 'append') (last.entries as JournalEntry[]).push(entry)
    else this.out.push({ kind: 'append', entries: [entry] })
  }

  private drain(): JournalChange[] {
    const out = this.out
    this.out = []
    return out
  }
}

/** Durable events, in seq order, out of a list of changes (a `replace` starts the list over). */
export function durableEvents(changes: readonly JournalChange[]): JournalEvent[] {
  let out: JournalEvent[] = []
  for (const c of changes) {
    if (c.kind === 'replace') out = c.entries.flatMap(e => e.type === 'event' ? [e.event] : [])
    else if (c.kind === 'append' || c.kind === 'prepend') {
      for (const e of c.entries) if (e.type === 'event') out.push(e.event)
    } else if (c.entry) out.push(c.entry.event)
  }
  return out
}
