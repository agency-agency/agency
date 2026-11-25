// From the M4b journal spike (2026-11-20), agent-journal/0-proposal.2
// Derived from devswha/ovis@741a7f1d (MIT), server/dsh.ts
// Changed: the spike's DshLogDecoder (dsh-decoder.ts) is the skeleton; Ovis's projectDsh rules are ported into it as
// fail-closed checks (header, version, delegation, seq, surface, content, tool pairing), request/header metadata,
// compact checkpoints and the recorded error of a failed turn. Output stays Tom's journal, not Ovis cards.
/**
 * DSH session log v4 (`~/.dsh/sessions/--<project>--/<session>/session.v4.jsonl`) -> normalised journal
 * (journal-contract.ts). PROPOSAL code from the M4b spike, 20 Nov 2026, hardened for factory-floor (C3, 26 Nov).
 *
 * Format facts it relies on were measured on 44 closed DSH 0.2.x logs (counts in M4b-journal-dsh-codex.md):
 *  - line 1 is the header `{type:'session', version:4, id, createdAt, cwd, ...}`; every later line is a SessionEvent
 *    `{type, seq, time, data, surfaceOp?, sourceEventSeqs?, ignorable?}` with seq contiguous from 0;
 *  - turn/start precedes the step and the user/message that opened the Turn, so the Turn's origin is known only
 *    at its first prompt-like user/message; the decoder holds the few events in between;
 *  - assistant/message is written once per step, after the model finished, with the timed stream embedded; it
 *    precedes that step's tool/call events (1,876 of 1,876);
 *  - pending input is the inbox, written as list splices (`agent/inbox/spliced`: target, start, removedCount,
 *    inserted, outcome); an inserted item is a UserMessage whose id becomes the durable user/message's id when the
 *    loop claims it, and whose source carries the client's `rpcId` for prompts sent through `session/prompt`.
 *
 * Fail closed (Ovis projectDsh): a log that is not version 4, belongs to a delegated (subagent) session, is not the
 * expected session, breaks the seq run, carries a surface event this decoder does not know, or holds malformed rows or
 * content is UNAVAILABLE. The decoder then emits one `replace` with no entries (the page falls back to the terminal),
 * stops decoding, and `unavailable()` names the reason. It never guesses.
 *
 * DSH sources (0.2.2-rc.3 store path in journal-contract.ts): dsh-session/src/types.ts (SessionEventMap,
 * TurnEndReasonMap), known-event-types.ts (KNOWN), dsh-llm/src/message.ts (sources), dsh-api-session-controller
 * src/types.ts:393-404 (user-rpc source), commands.ts:321-413 (prompt admission and requestId dedupe).
 */
import { KNOWN_DSH } from './known.ts'
import { asObj, emptyStats, LineDecoder, numbersOf, parseArgs, textKey } from '@factory-floor/chat-model/decoder-base'
import type { BaseState } from '@factory-floor/chat-model/decoder-base'
import type { ContentBlock, Correlation, JournalChange, JournalEventMap, SourcePos, StreamId, TurnOrigin } from '@factory-floor/chat-model/journal-contract'

interface InboxItem { id: string; rpcId?: string; textKey?: string; kind?: string }

/** Why a log is refused. `detail` names the row type, seq or field where that helps. */
export type DshUnavailableReason =
  | 'no-header' // the first record is not the session header
  | 'version' // header version is not 4
  | 'delegated' // header delegationDepth > 0: a subagent's log, not a chat
  | 'session-mismatch' // header id is not the session the binding expected
  | 'seq' // an event's seq is missing, repeated or out of the contiguous run from 0
  | 'unknown-surface' // a row with surfaceOp of a type this decoder does not map
  | 'malformed' // a complete line that is not a JSON object
  | 'content' // a message's content is not an array of known blocks
  | 'tool' // tool/call without callId, name or string arguments, a repeated callId, or a result for no call
export interface DshUnavailable { reason: DshUnavailableReason; detail?: string }

export interface DshDecoderState extends BaseState {
  header: { id?: string; origin?: string; parentSession?: string; version?: number } | null
  expectedSession: string | null
  unavailable: DshUnavailable | null
  dshSeqNext: number | null
  dshSeqGaps: number
  turn: number
  turnOpen: boolean
  turnOriginKnown: boolean
  step: number
  stepOpen: boolean
  inbox: { 'next-turn': InboxItem[]; 'next-step': InboxItem[] }
  claimed: { [id: string]: 'next-turn' | 'next-step' }
  calls: { [callId: string]: [turn: number, step: number] }
  /** every callId a tool/call named, for the repeat check (Ovis refuses a second call with one id) */
  seenCalls: { [callId: string]: 1 }
  lastTitle: string | null
  model: string | null
  reasoningEffort: string | null
}

export interface DshDecoderOptions {
  /** The session id the binding found (the lock's folder name); a header naming another id is refused. */
  expectedSession?: string
}

const PROMPT_KINDS: { [kind: string]: TurnOrigin } = { user: 'human', retry: 'human', 'skill-invocation': 'human', 'dsh-superagent': 'relay' }
const SETTING_TYPES = new Set(['approval/policy', 'permission/preset', 'sandbox/mode', 'model/selection', 'agent-preset/selected', 'request/context'])
const SKIPPED = new Set(['session/end-seed', 'session/title-llm-request', 'web/deepseek-search-llm-request', 'session-log-deepseek/delivery-accepted'])
/** Row types that may carry `surfaceOp` (Ovis projectDsh's handled rows plus system/developer messages). */
const SURFACE_OK = new Set(['request/header', 'user/message', 'assistant/message', 'tool/call', 'tool/result', 'turn/end', 'system/message', 'developer/message'])

const CLEAR: JournalChange = { kind: 'replace', entries: [] }

/** A content block, or null for one Ovis refuses (not an object, an unknown type, text that is no string). */
function toBlock(p: any): ContentBlock | null {
  if (p === null || typeof p !== 'object' || Array.isArray(p)) return null
  switch (p.type) {
    case 'text': return typeof p.text === 'string' ? { kind: 'text', text: p.text } : null
    case 'reasoning': return typeof p.text === 'string' ? { kind: 'reasoning', text: p.text } : null
    case 'tool-call': return { kind: 'tool-use', callId: String(p.id), name: String(p.name) }
    case 'image': return { kind: 'image', ...(p.mediaType ? { mediaType: String(p.mediaType) } : {}), ref: String(p.ref?.id ?? p.id ?? p.url ?? '?') }
    case 'file': return { kind: 'document', ...(p.mediaType ? { mediaType: String(p.mediaType) } : {}), ref: String(p.ref?.id ?? p.id ?? p.url ?? '?') }
    default: return null
  }
}
function toBlocks(content: unknown): ContentBlock[] | null {
  if (!Array.isArray(content)) return null
  const out: ContentBlock[] = []
  for (const p of content) { const b = toBlock(p); if (b === null) return null; out.push(b) }
  return out
}
const joinText = (content: any[]) => content.filter(p => p?.type === 'text').map(p => String(p.text ?? '')).join('\n')

export class DshLogDecoder extends LineDecoder<DshDecoderState> {
  constructor(stream: StreamId, state?: DshDecoderState, options: DshDecoderOptions = {}) {
    super(state ?? {
      v: 1, stream, consumedTo: 0, line: 0, seq: 0, lastTime: 0, held: null, stats: emptyStats(),
      header: null, expectedSession: options.expectedSession ?? null, unavailable: null,
      dshSeqNext: null, dshSeqGaps: 0, turn: 0, turnOpen: false, turnOriginKnown: true, step: 0, stepOpen: false,
      inbox: { 'next-turn': [], 'next-step': [] }, claimed: {}, calls: {}, seenCalls: {}, lastTitle: null, model: null, reasoningEffort: null,
    })
  }
  static resume(state: DshDecoderState): DshLogDecoder { return new DshLogDecoder(state.stream, state) }

  /** Null while the log decodes; the reason once it was refused (then nothing more is emitted). */
  unavailable(): DshUnavailable | null { return this.s.unavailable }

  override feed(bytes: Uint8Array): JournalChange[] {
    if (this.s.unavailable) return []
    const malformed = this.s.stats.malformed
    const out = super.feed(bytes)
    // every line framed by feed is complete (it ended in a newline), so a malformed one is a corrupt log
    if (!this.s.unavailable && this.s.stats.malformed > malformed) this.fail('malformed', `line ${this.s.line - 1}`)
    return this.s.unavailable ? [CLEAR] : out
  }

  override finish(): JournalChange[] {
    if (this.s.unavailable) return []
    // an unterminated final line is an append still being written (Ovis keeps only complete lines): a malformed one is
    // left out, not a reason to refuse the log
    const out = super.finish()
    return this.s.unavailable ? [CLEAR] : out
  }

  protected timeOf(r: Record<string, any>): number { return typeof r.time === 'number' ? r.time : typeof r.createdAt === 'number' ? r.createdAt : NaN }

  protected atEnd(): void {
    if (this.s.unavailable) return
    this.resolveOrigin('unknown')
    const st = this.s.stats
    st.turnsOpenAtEnd = this.s.turnOpen ? 1 : 0
    st.extra.unansweredCalls = Object.keys(this.s.calls).length
    st.extra.inboxLeftAtEnd = this.s.inbox['next-turn'].length + this.s.inbox['next-step'].length
  }

  private fail(reason: DshUnavailableReason, detail?: string): void {
    if (this.s.unavailable) return
    this.s.unavailable = { reason, ...(detail !== undefined ? { detail } : {}) }
    this.s.held = null
    this.extra(`unavailable.${reason}`)
  }

  private id(r: Record<string, any>, suffix: string): string { return `${r.seq}:${suffix}` }

  protected record(r: Record<string, any>, src: SourcePos): void {
    if (this.s.unavailable) return
    if (this.s.header === null) return this.headerRow(r)
    if (typeof r.type !== 'string') return this.fail('malformed', 'type')
    if (typeof r.seq !== 'number' || r.seq !== (this.s.dshSeqNext ?? 0)) {
      this.s.dshSeqGaps += 1
      return this.fail('seq', `${String(r.seq)} after ${String((this.s.dshSeqNext ?? 0) - 1)}`)
    }
    this.s.dshSeqNext = r.seq + 1
    const type = r.type
    if (r.surfaceOp !== undefined && !SURFACE_OK.has(type)) return this.fail('unknown-surface', type)
    const d = asObj(r.data) ?? {}
    if (type.startsWith('plugin:')) return this.kind('plugin:*', 'skipped')
    if (!KNOWN_DSH.has(type)) return this.kind(type, r.ignorable === true ? 'skipped' : 'unknown')
    if (SKIPPED.has(type)) return this.kind(type, 'skipped')
    if (SETTING_TYPES.has(type)) {
      const { turn: _t, step: _s, ...value } = d
      this.emit('settings/change', { key: type, value: value as any }, this.id(r, 'settings'), src, { ignorable: true })
      return this.kind(type, 'mapped')
    }
    switch (type) {
      case 'request/header': return this.requestHeader(r, d, src)
      case 'turn/start': return this.turnStart(r, d, src)
      case 'turn/end': return this.turnEnd(r, d, src)
      case 'step/start':
        this.s.step = Number(d.step); this.s.stepOpen = true
        this.emit('step/start', { turn: this.s.turn, step: this.s.step }, this.id(r, 'step/start'), src)
        return this.kind(type, 'mapped')
      case 'step/end':
        this.s.stepOpen = false
        this.emit('step/end', { turn: this.s.turn, step: Number(d.step) }, this.id(r, 'step/end'), src)
        return this.kind(type, 'mapped')
      case 'user/message': return this.userMessage(r, d, src)
      case 'system/message':
      case 'developer/message':
        this.emit('context/inject', { turn: this.s.turn, kind: type === 'system/message' ? 'system-prompt' : 'developer', role: type === 'system/message' ? 'system' : 'developer', messageId: String(d.message?.id ?? r.seq) }, this.id(r, 'context'), src, { ignorable: true })
        return this.kind(type, 'mapped')
      case 'assistant/message': return this.assistantMessage(r, d, src)
      case 'assistant/attempt': {
        const finish = (d.stream ?? []).find((x: any) => x?.type === 'chunk' && x.chunk?.type === 'finish')?.chunk
        const failure = asObj(finish?.reason)?.failure
        const outcome = failure ? 'failed' : 'cancelled'
        this.emit('assistant/attempt', { turn: this.s.turn, step: Number(d.step ?? this.s.step), outcome, ...(failure?.code ? { detail: String(failure.code) } : {}) }, this.id(r, 'attempt'), src, { settle: `attempt@${r.seq}` })
        this.extra(`attempt.${outcome}`)
        return this.kind(type, 'mapped')
      }
      case 'tool/call': {
        // Ovis: a call needs a string callId, name and raw-JSON arguments, and a callId names one call only
        if (typeof d.callId !== 'string' || typeof d.name !== 'string' || typeof d.arguments !== 'string') return this.fail('tool', `call at seq ${r.seq}`)
        const callId = d.callId
        if (this.s.seenCalls[callId]) return this.fail('tool', `repeated call ${callId}`)
        this.s.seenCalls[callId] = 1
        const input = parseArgs(d.arguments)
        this.emit('tool/call', { turn: this.s.turn, step: Number(d.step), callId, name: d.name, input }, this.id(r, `tool/call:${callId}`), src)
        if (typeof input === 'string') this.extra('tool/call.arguments-not-json')
        this.s.calls[callId] = [this.s.turn, Number(d.step)]
        this.s.stats.toolCalls += 1
        return this.kind(type, 'mapped')
      }
      case 'tool/result': return this.toolResult(r, d, src)
      case 'agent/inbox/spliced': return this.splice(r, d, src)
      case 'session/title': {
        const title = typeof d.title === 'string' ? d.title : null
        if (title !== null && title !== this.s.lastTitle) {
          this.s.lastTitle = title
          this.emit('session/title', { title }, this.id(r, 'title'), src, { ignorable: true })
          return this.kind(type, 'mapped')
        }
        return this.kind(type, 'skipped')
      }
      case 'approval/asked':
        this.emit('approval/asked', { turn: this.s.turn, approvalId: String(d.id), ...(typeof d.callId === 'string' ? { callId: d.callId } : {}), ...(typeof d.toolName === 'string' ? { toolName: d.toolName } : {}) }, this.id(r, 'approval/asked'), src)
        return this.kind(type, 'mapped')
      case 'approval/decided':
        this.emit('approval/decided', { turn: this.s.turn, approvalId: String(d.id), outcome: typeof d.outcome === 'string' ? d.outcome : String(d.outcome?.kind ?? 'unknown') }, this.id(r, 'approval/decided'), src)
        return this.kind(type, 'mapped')
      case 'job/registered':
      case 'job/settled': {
        const callId = asObj(d.toolCall)?.callId
        this.emit('tool/activity', {
          turn: this.s.turn, step: this.s.step, phase: type === 'job/registered' ? 'start' : 'end', kind: `job:${String(d.kind)}`, activityId: String(d.jobId),
          ...(typeof callId === 'string' ? { callId } : {}), ...(typeof d.status === 'string' ? { status: d.status } : {}),
        }, this.id(r, 'job'), src)
        return this.kind(type, 'mapped')
      }
      case 'compaction/start':
        this.emit('compaction/start', { turn: this.s.turn, ...(typeof d.compactionId === 'string' ? { compactionId: d.compactionId } : {}) }, this.id(r, 'compaction/start'), src)
        return this.kind(type, 'mapped')
      case 'compaction/end':
        this.emit('compaction/end', { ...(typeof d.compactionId === 'string' ? { compactionId: d.compactionId } : {}), ...(d.error !== undefined ? { failed: true as const } : {}) }, this.id(r, 'compaction/end'), src)
        if (d.error !== undefined) this.extra('compaction.failed')
        return this.kind(type, 'mapped')
      case 'compaction/summary':
        this.emit('compaction/summary', { turn: this.s.turn, messageId: String(d.compactionId ?? r.seq), content: typeof d.summary === 'string' ? [{ kind: 'text', text: d.summary }] : [] }, this.id(r, 'compaction/summary'), src)
        return this.kind(type, 'mapped')
      case 'compaction/prune':
        this.emit('compaction/prune', { shadowed: Array.isArray(d.shadowedSeqs) ? d.shadowedSeqs.length : 0 }, this.id(r, 'compaction/prune'), src, { ignorable: true })
        return this.kind(type, 'mapped')
      case 'llm/retry':
      case 'llm/retry-started':
        this.emit('notice', { kind: type, level: 'warning' }, this.id(r, 'notice'), src, { ignorable: true })
        return this.kind(type, 'mapped')
      case 'todo/write':
        this.emit('plan/update', { turn: this.s.turn, items: (Array.isArray(d.todos) ? d.todos : []).map((t: any) => ({ text: String(t?.content ?? ''), status: String(t?.status ?? '') })) }, this.id(r, 'plan'), src)
        return this.kind(type, 'mapped')
      case 'subagent/descriptor': {
        const child = typeof d.childSessionId === 'string' ? d.childSessionId : typeof d.sessionId === 'string' ? d.sessionId : undefined
        this.emit('subagent/link', { turn: this.s.turn, callId: String(d.callId ?? d.toolCallId ?? ''), kind: 'agent', ...(child ? { agentId: child, child: `dsh:${child}` } : {}) }, this.id(r, 'subagent'), src)
        return this.kind(type, 'mapped')
      }
      default:
        // In DSH's catalogue but with no journal mapping here (team/*, goal/*, hook/*, feedback/*, deliverables, ...).
        this.emit('notice', { kind: type }, this.id(r, 'notice'), src, { ignorable: true })
        return this.kind(type, 'mapped')
    }
  }

  // ---- header and request metadata ------------------------------------------------------------------------------------

  private headerRow(r: Record<string, any>): void {
    if (r.type !== 'session' || r.seq !== undefined) return this.fail('no-header', typeof r.type === 'string' ? r.type : undefined)
    if (r.version !== 4) return this.fail('version', String(r.version))
    if (typeof r.id !== 'string') return this.fail('no-header', 'id')
    if (this.s.expectedSession !== null && r.id !== this.s.expectedSession) return this.fail('session-mismatch')
    if (typeof r.delegationDepth === 'number' && r.delegationDepth > 0) return this.fail('delegated', String(r.delegationDepth))
    this.s.header = { id: r.id, ...(typeof r.origin === 'string' ? { origin: r.origin } : {}), ...(typeof r.parentSession === 'string' ? { parentSession: r.parentSession } : {}), version: 4 }
    this.kind('header', 'skipped')
  }

  /** Ovis reads the model and the reasoning effort from request/header (`header.config`); journal them once each. */
  private requestHeader(r: Record<string, any>, d: Record<string, any>, src: SourcePos): void {
    const config = asObj(asObj(d.header)?.config)
    const model = typeof config?.model === 'string' ? config.model : null
    const effort = typeof config?.reasoningEffort === 'string' ? config.reasoningEffort : null
    let mapped = false
    if (model !== null && model !== this.s.model) {
      this.s.model = model
      this.emit('settings/change', { key: 'model', value: model }, this.id(r, 'settings:model'), src, { ignorable: true })
      mapped = true
    }
    if (effort !== null && effort !== this.s.reasoningEffort) {
      this.s.reasoningEffort = effort
      this.emit('settings/change', { key: 'reasoning_effort', value: effort }, this.id(r, 'settings:reasoning_effort'), src, { ignorable: true })
      mapped = true
    }
    this.kind('request/header', mapped ? 'mapped' : 'skipped')
  }

  // ---- Turn bounds --------------------------------------------------------------------------------------------------

  private turnStart(r: Record<string, any>, d: Record<string, any>, src: SourcePos): void {
    if (this.s.turnOpen) {
      this.resolveOrigin('unknown')
      this.emit('turn/end', { turn: this.s.turn, reason: 'unterminated' }, this.id(r, 'turn/end-pre'), src)
    }
    this.s.turn = Number(d.turn); this.s.turnOpen = true; this.s.step = 0; this.s.stepOpen = false
    this.hold()
    this.s.turnOriginKnown = false
    this.emit('turn/start', { turn: this.s.turn, origin: 'unknown' }, this.id(r, 'turn/start'), src)
    this.kind('turn/start', 'mapped')
  }

  private resolveOrigin(origin: TurnOrigin): void {
    if (this.s.turnOriginKnown) return
    this.s.turnOriginKnown = true
    this.extra(`turn.origin.${origin}`)
    this.release(first => { if (first.type === 'turn/start') first.data = { ...first.data, origin } })
  }

  private turnEnd(r: Record<string, any>, d: Record<string, any>, src: SourcePos): void {
    this.resolveOrigin('unknown')
    const reason = asObj(d.reason) ?? {}
    const kind = String(reason.kind)
    let mapped: JournalEventMap['turn/end']['reason']
    let detail: string | undefined
    switch (kind) {
      case 'completed': mapped = 'completed'; break
      case 'aborted': { const cause = String(asObj(reason.reason)?.kind ?? 'unknown'); mapped = cause === 'user' ? 'interrupted' : 'aborted'; detail = cause; break }
      case 'error': {
        // Ovis shows the error dsh recorded ("Error: <message>") as a failed request: detail carries that message
        // when there is one, else the error code
        mapped = 'error'
        const error = asObj(reason.error)
        const message = typeof error?.message === 'string' ? error.message.trim() : ''
        detail = message !== '' ? message : String(error?.code ?? 'UNKNOWN')
        break
      }
      case 'max-tokens': mapped = 'max-tokens'; break
      case 'blocked': mapped = 'blocked'; break
      case 'interrupted': mapped = 'unterminated'; detail = 'crash-closer'; break
      case 'forked': mapped = 'forked'; break
      default: mapped = 'unterminated'; detail = `unknown:${kind}`; this.extra('turn/end.unknown-reason')
    }
    this.emit('turn/end', { turn: Number(d.turn ?? this.s.turn), reason: mapped, ...(detail ? { detail } : {}) }, this.id(r, 'turn/end'), src)
    this.s.turnOpen = false
    this.kind(`turn/end`, 'mapped')
  }

  // ---- messages ------------------------------------------------------------------------------------------------------

  private userMessage(r: Record<string, any>, d: Record<string, any>, src: SourcePos): void {
    const source = asObj(d.source) ?? {}
    const sk = String(source.kind)
    const id = String(d.id ?? r.seq)
    const replace = asObj(r.surfaceOp)?.op === 'replace'
    if (sk === 'compact-checkpoint' && !replace) {
      // Ovis keeps the prior human turns across a compaction and shows the checkpoint as a compact part
      const blocks = toBlocks(d.content)
      if (blocks === null) return this.fail('content', `user/message seq ${r.seq}`)
      this.emit('compaction/summary', { turn: this.s.turn, messageId: id, content: blocks }, this.id(r, 'compaction/summary'), src)
      return this.kind(`user/message.${sk}`, 'mapped')
    }
    const origin = PROMPT_KINDS[sk]
    if (origin === undefined || replace) {
      this.emit('context/inject', { turn: this.s.turn, kind: sk, role: 'user', messageId: id }, this.id(r, 'context'), src, { ignorable: true })
      return this.kind(`user/message.${sk}`, 'mapped')
    }
    const blocks = toBlocks(d.content)
    if (blocks === null) return this.fail('content', `user/message seq ${r.seq}`)
    // The first prompt-like message of a Turn names its origin; later ones in the same Turn are steering.
    const opening = !this.s.turnOriginKnown
    this.resolveOrigin(origin)
    const text = joinText(d.content as any[])
    const claimedFrom = this.s.claimed[id]
    if (claimedFrom) delete this.s.claimed[id]
    const correlation: Correlation = {
      ...(typeof source.rpcId === 'string' ? { rpcId: source.rpcId } : {}),
      ...(claimedFrom ? { deliveryId: id } : {}),
      ...(text.length > 0 ? { textKey: textKey(text) } : {}),
    }
    const placement = opening || !this.s.turnOpen ? 'transcript' : 'steering'
    this.extra(`user.placement.${placement}`)
    if (claimedFrom) this.extra(`user.claimedFrom.${claimedFrom}`)
    this.emit('user/message', { turn: this.s.turn, messageId: id, placement, origin, correlation, content: blocks }, this.id(r, 'user/message'), src)
    this.kind(`user/message.${sk}`, 'mapped')
  }

  private assistantMessage(r: Record<string, any>, d: Record<string, any>, src: SourcePos): void {
    const m = asObj(d.message)
    if (m === null || m.role !== 'assistant') return this.fail('content', `assistant/message seq ${r.seq}`)
    const blocks = toBlocks(m.content)
    if (blocks === null) return this.fail('content', `assistant/message seq ${r.seq}`)
    const finish = (Array.isArray(d.stream) ? d.stream : []).find((x: any) => x?.type === 'chunk' && x.chunk?.type === 'finish')?.chunk
    const stopReason = typeof finish?.reason === 'string' ? finish.reason : typeof asObj(finish?.reason)?.kind === 'string' ? finish.reason.kind : undefined
    const messageId = String(m.id ?? r.seq)
    let deltas = 0
    for (const x of Array.isArray(d.stream) ? d.stream : []) if (Array.isArray(x?.texts)) deltas += x.texts.length; else if (Array.isArray(x?.args)) deltas += x.args.length
    this.extra('stream.deltas', deltas)
    const usage = numbersOf(d.usage)
    this.emit('assistant/message', {
      turn: this.s.turn, step: Number(d.step ?? this.s.step), messageId, ...(typeof asObj(m.source)?.model === 'string' ? { model: m.source.model } : {}),
      content: blocks, ...(stopReason ? { stopReason } : {}), ...(usage ? { usage } : {}), ...(d.interrupted ? { interrupted: true as const } : {}),
    }, this.id(r, 'assistant/message'), src, { settle: messageId })
    this.kind('assistant/message', 'mapped')
  }

  private toolResult(r: Record<string, any>, d: Record<string, any>, src: SourcePos): void {
    const m = asObj(d.message) ?? {}
    const callId = String(m.toolCallId ?? m.source?.callId)
    // Ovis: a result names a call the log made (a pruned stub replaces an earlier result of one)
    if (!this.s.seenCalls[callId]) return this.fail('tool', `result for no call (${callId})`)
    if (asObj(r.surfaceOp)?.op === 'replace') {
      // A pruned stub that replaces an earlier result on the model surface; the call already has its result.
      this.emit('compaction/prune', { callId, shadowed: Array.isArray(r.sourceEventSeqs) ? r.sourceEventSeqs.length : 1 }, this.id(r, 'prune'), src, { ignorable: true })
      return this.kind('tool/result.replace', 'mapped')
    }
    const blocks = toBlocks(m.content)
    if (blocks === null) return this.fail('content', `tool/result seq ${r.seq}`)
    const known = this.s.calls[callId]
    if (!known) this.s.stats.orphanResults += 1
    const meta: { [k: string]: any } = { ...(asObj(d.meta) ?? {}) }
    if (asObj(d.error)) { meta.errorCode = String(d.error.code); meta.errorName = String(d.error.name) }
    this.emit('tool/result', {
      turn: known?.[0] ?? this.s.turn, step: known?.[1] ?? Number(d.step), callId, isError: m.isError === true,
      content: blocks, ...(Object.keys(meta).length > 0 ? { meta } : {}),
    }, this.id(r, `tool/result:${callId}`), src)
    delete this.s.calls[callId]
    this.s.stats.toolResults += 1
    this.kind('tool/result', 'mapped')
  }

  // ---- inbox ---------------------------------------------------------------------------------------------------------

  private splice(r: Record<string, any>, d: Record<string, any>, src: SourcePos): void {
    const target = d.target === 'next-step' ? 'next-step' : 'next-turn'
    const list = this.s.inbox[target]
    const inserted: InboxItem[] = (Array.isArray(d.inserted) ? d.inserted : []).map((m: any) => {
      const text = joinText(Array.isArray(m?.content) ? m.content : [])
      return { id: String(m?.id), ...(typeof m?.source?.rpcId === 'string' ? { rpcId: m.source.rpcId } : {}), ...(text ? { textKey: textKey(text) } : {}), ...(typeof m?.source?.kind === 'string' ? { kind: m.source.kind } : {}) }
    })
    const start = Number(d.start ?? 0)
    const removedCount = Number(d.removedCount ?? 0)
    if (start > list.length || start + removedCount > list.length) this.extra('inbox.splice-out-of-range')
    const removed = list.splice(start, removedCount, ...inserted)
    const insertedIds = new Set(inserted.map(i => i.id))
    let n = 0
    for (const it of removed) {
      const op = d.outcome === 'canceled' || insertedIds.has(it.id) ? 'remove' : 'dequeue'
      if (op === 'dequeue') this.s.claimed[it.id] = target
      this.extra(`inbox.${op}.${target}`)
      this.emit('inbox/op', { op, deliveryId: it.id, target, ...(it.rpcId ? { rpcId: it.rpcId } : {}), ...(it.textKey ? { textKey: it.textKey } : {}) }, this.id(r, `inbox:${n++}`), src)
    }
    for (const it of inserted) {
      this.extra(`inbox.enqueue.${target}`)
      this.emit('inbox/op', { op: 'enqueue', deliveryId: it.id, target, ...(it.rpcId ? { rpcId: it.rpcId } : {}), ...(it.textKey ? { textKey: it.textKey } : {}) }, this.id(r, `inbox:${n++}`), src)
    }
    this.kind('agent/inbox/spliced', 'mapped')
  }
}
