// From the M4b journal spike (2026-11-20), agent-journal/0-proposal.2
/**
 * Normalised agent-session journal. PROPOSAL, written 20 Nov 2026 for the M4 journal spike (agent M4a),
 * amended the same day by agent M4b for DSH session logs (v4) and Codex rollouts. Every M4b change is additive
 * (no M4a field or member was removed or renamed) and is marked `M4b:` below; the list is in M4b-journal-dsh-codex.md.
 * It is not a decision. It mirrors the DeepSeek Harness (DSH) 0.2.2-rc.3 Session journal so a harness-agnostic chat
 * front can consume Claude Code, Codex and DSH sessions through one shape.
 *
 * DSH sources cited below are in the installed package
 *   /nix/store/abnirg0kpqbq9xazdfq6glihdvccmdvz-dsh-0.2.2-rc.3/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/
 * and are abbreviated as:
 *   EVENTS  = dsh-api-session-controller/src/client/contract/events.ts
 *   TYPES   = dsh-session/src/types.ts
 *   KNOWN   = dsh-session/src/known-event-types.ts
 *   HISTORY = dsh-api-session-controller/src/history.ts
 *   CTYPES  = dsh-api-session-controller/src/types.ts
 *   SESSION = dsh-api-session-controller/src/client/sessions/session.ts
 *   SNAP    = dsh-api-session-controller/src/client/contract/snapshot.ts
 *   README  = dsh-api-session-controller/README.md
 *   ASSEMBLY= dsh-client-ui-conversation/src/client/conversation/assembly.ts
 *
 * Only erasable TypeScript syntax is used, so `node` 22.18+ runs this file directly.
 */

export const JOURNAL_FORMAT = 'agent-journal/0-proposal.2' // M4b: bumped for the additive changes

/** JSON value (DSH keeps every event lossless JSON: TYPES:281-286). */
export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }

/** One journal per stream. A subagent transcript is its own stream, linked from the parent by `subagent/link`. */
export type StreamId = string // `${harness}:${sessionId}` or `${harness}:${sessionId}/agent-${agentId}`

/** Where an event came from in the harness's own file. Byte offsets make resume and dedupe exact. */
export interface SourcePos {
  readonly offset: number // byte offset of the record's first byte
  readonly length: number // bytes, without the newline
  readonly line: number // 0-based line number
}

/** Content blocks. Images are referenced, never inlined (DSH stores image refs: README `session.attachment`). */
export type ContentBlock =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'reasoning'; readonly text: string; readonly redacted?: true }
  | { readonly kind: 'tool-use'; readonly callId: string; readonly name: string }
  | { readonly kind: 'tool-result'; readonly callId: string } // transient overlay only
  | { readonly kind: 'image'; readonly mediaType?: string; readonly ref: string }
  | { readonly kind: 'document'; readonly mediaType?: string; readonly ref: string }
  | { readonly kind: 'other'; readonly sourceType: string }

/** Why a Turn opened. DSH: `turn/start` (TYPES:288-294); the origin is ours (DSH reads it from UserMessage.source). */
// M4b: 'relay' added: a prompt another agent addressed to this one (DSH `dsh-superagent` source, Codex inter-agent
// `agent_message`); DSH's ContextForm calls this form 'relay' (dsh-llm/src/message.ts).
export type TurnOrigin = 'human' | 'task-notification' | 'scheduled' | 'queued' | 'subagent-task' | 'relay' | 'unknown'

/** Why a Turn closed. DSH: `turn/end` with a merge-extensible reason (TYPES:295-303). */
export type TurnEndReason =
  | 'completed' // the harness wrote its own end marker
  | 'interrupted' // the user interrupted
  | 'unterminated' // a new Turn began with no end marker; synthesised by the decoder (also DSH's crash closer)
  // M4b: DSH's TurnEndReasonMap (dsh-session/src/types.ts, TurnEndReasonMap) has five more outcomes a front must
  // tell apart; `detail` on turn/end carries the cause kind or error code.
  | 'aborted' // cancelled for a reason other than the user (DSH aborted: disposed, parent, hook)
  | 'error' // the model request failed (DSH error)
  | 'max-tokens' // a step hit the output ceiling (DSH max-tokens)
  | 'blocked' // a gate refused the step (DSH blocked)
  | 'forked' // closed at a fork boundary (DSH forked)

/**
 * Send identity. DSH: the client mints `requestId` and the Host echoes it as the durable user source's `rpcId`
 * (README:62; SNAP:46-48; CTYPES:400; SESSION:893-920). Harnesses that cannot echo a client id leave `rpcId`
 * absent; the decoder then supplies what the harness does write.
 */
export interface Correlation {
  readonly rpcId?: string // a client-minted id echoed by the harness (DSH user-rpc). Claude JSONL: never present.
  readonly promptId?: string // harness-minted prompt id (Claude `promptId`)
  readonly deliveryId?: string // harness queue delivery id (Claude queue-operation `deliveryId`)
  readonly textKey?: string // sha256 of the whitespace-normalised prompt text, first 16 hex chars
}

/** Placement mirrors PendingSubmissionPlacement (SNAP:38). Steering does not open a Turn (README:75). */
export type Placement = 'transcript' | 'steering' | 'queued'

/** Event payloads. Names follow DSH's SessionEventMap (TYPES:287-436) and KNOWN:22-86 where a DSH name exists. */
export interface JournalEventMap {
  /** TYPES:294 */
  'turn/start': { turn: number; origin: TurnOrigin; sourceTurnIndex?: number }
  /** TYPES:303 */
  'turn/end': { turn: number; reason: TurnEndReason; durationMs?: number; detail?: string } // M4b: detail
  /** One model call plus the tool executions it requested (TYPES:304-305). */
  'step/start': { turn: number; step: number; requestKey?: string }
  /** TYPES:307 */
  'step/end': { turn: number; step: number }
  /** TYPES:308-315 (`UserMessage`; `source` there carries what `origin` and `correlation` carry here). */
  'user/message': {
    turn: number
    messageId: string
    placement: Placement
    origin: TurnOrigin
    correlation: Correlation
    content: ContentBlock[]
  }
  /** TYPES:339-357. `content` lists tool-use blocks by id; each call is also its own `tool/call` event. */
  'assistant/message': {
    turn: number
    step: number
    messageId: string
    model?: string
    content: ContentBlock[]
    stopReason?: string
    usage?: { [key: string]: number }
    interrupted?: true
  }
  /** A model attempt that committed no message (TYPES:358-363). */
  // M4b: 'failed' (DSH attempt whose stream ends in a failure) and 'cancelled' (DSH attempt with no finish), plus detail.
  'assistant/attempt': { turn: number; step: number; requestKey?: string; outcome: 'no-response' | 'api-error' | 'failed' | 'cancelled'; detail?: string }
  /** TYPES:364-369. DSH keeps `arguments` as the raw string; Claude records parsed input, so `input` is JSON here. */
  'tool/call': { turn: number; step: number; callId: string; name: string; input: JsonValue }
  /** TYPES:370-393. `meta` mirrors DSH's tool-private `meta`. */
  'tool/result': {
    turn: number
    step: number
    callId: string
    isError: boolean
    content: ContentBlock[]
    meta?: { [key: string]: JsonValue }
  }
  /** Parent-to-child link. DSH: `subagent/descriptor` (KNOWN:63) and SessionAddress kind 'subagent' (CTYPES:407-414). */
  'subagent/link': {
    turn: number
    callId: string
    kind: 'agent' | 'workflow'
    agentId?: string
    runId?: string
    child?: StreamId
    async?: boolean
  }
  /** KNOWN:32-35 */
  'compaction/end': { trigger?: string; preTokens?: number; postTokens?: number; compactionId?: string; failed?: true } // M4b: id, failed
  /** M4b: DSH compaction/start (KNOWN:34). */
  'compaction/start': { turn: number; compactionId?: string }
  /** M4b: DSH compaction/prune (KNOWN:33) and a DSH tool/result whose surfaceOp replaces an earlier result. */
  'compaction/prune': { callId?: string; shadowed?: number }
  'compaction/summary': { turn: number; messageId: string; content: ContentBlock[] }
  /** KNOWN:30-31 */
  // C2 (26 Nov 2026), additive: the decoded command line and its output streams, so a front need not re-parse the
  // harness's own envelopes (Claude's <bash-input>, <bash-stdout>, <local-command-stdout>; Ovis rules).
  'command/run': { kind: 'slash' | 'bash'; messageId: string; content: ContentBlock[]; command?: string }
  'command/done': { kind: 'slash' | 'bash'; messageId: string; content: ContentBlock[]; stdout?: string; stderr?: string }
  /** Pending-input queue. DSH: `agent/inbox/spliced` (KNOWN:24) and the `inbox` projection (README:60). */
  // M4b: target (DSH inbox lists next-turn = queued, next-step = steering) and rpcId (DSH inbox rows carry the
  // request id: README:62, SessionQueuedItem.rpcId in CTYPES:600-604).
  'inbox/op': { op: 'enqueue' | 'dequeue' | 'remove' | 'clear'; deliveryId?: string; textKey?: string; target?: 'next-turn' | 'next-step'; rpcId?: string }
  /** Injected model context (DSH: a `user/message` whose source is synthetic, TYPES:308-314). Not a Turn. */
  'context/inject': { turn: number; kind: string; role?: string; messageId: string }
  /** KNOWN:58 */
  'session/title': { title: string }
  /** KNOWN:55 (`schedule/change`); here the moment a scheduled prompt fired. */
  'schedule/fire': { turn: number }
  /** Informational rows a harness shows the user (warnings, away summaries). */
  // C2 (26 Nov 2026), additive: the words the harness showed and who said them, as the card model's notice part
  // carries them (`source`: 'local-command', 'informational', 'stopped', 'task', 'peer:<name>', ...).
  notice: { kind: string; level?: string; text?: string; source?: string }
  /** M4b: approvals. DSH approval/asked and approval/decided (KNOWN:25-26). */
  'approval/asked': { turn: number; approvalId: string; callId?: string; toolName?: string }
  'approval/decided': { turn: number; approvalId: string; outcome: string }
  /**
   * M4b: work a tool started or finished outside the model message: DSH background jobs (job/registered,
   * job/settled, KNOWN:45-46; phase start/end) and Codex completed thread items inside a tool call
   * (CommandExecution, McpToolCall, FileChange, Extension, SubAgentActivity; phase item).
   */
  'tool/activity': { turn: number; step: number; phase: 'start' | 'end' | 'item'; kind: string; activityId: string; callId?: string; status?: string; exitCode?: number }
  /** M4b: a plan or todo list replaced as a whole (DSH todo/write, KNOWN:71; Codex update_plan and Plan items). */
  'plan/update': { turn: number; items: { text: string; status: string }[] }
  /** M4b: a session setting took effect (DSH approval/policy, permission/preset, sandbox/mode, model/selection,
   *  agent-preset/selected, request/context; Codex turn_context fields). */
  'settings/change': { key: string; value: JsonValue }
}

export type JournalEventType = keyof JournalEventMap

/**
 * One durable journal event. Envelope as DSH's SessionEvent (TYPES:506-530): `type`, contiguous `seq`, `time`,
 * `data`, optional `ignorable`. Added here: `id` (stable source identity for dedupe across re-reads), `stream`,
 * and `src` (where the decoder read it).
 */
export type JournalEvent<K extends JournalEventType = JournalEventType> = {
  [T in K]: {
    readonly type: T
    readonly seq: number // contiguous from 0 within the stream (TYPES:281-286)
    readonly time: number // Unix epoch ms
    readonly id: string
    readonly stream: StreamId
    readonly src?: SourcePos
    readonly ignorable?: true // TYPES:515-524: a reader may skip it when it does not know the type
    readonly data: JournalEventMap[T]
  }
}[K]

/** Client-only live row, ordered after durable seq `seq` (EVENTS:6-17). Never persisted. */
export interface LiveChunkEvent {
  readonly type: 'assistant/live-chunk'
  readonly seq: number
  readonly time: number
  readonly data: { readonly attemptId: string; readonly turn: number; readonly step: number; readonly chunk: ContentBlock }
}

/** EVENTS:22-25 */
export type JournalEntry =
  | { readonly type: 'event'; readonly event: JournalEvent }
  | { readonly type: 'transient'; readonly event: LiveChunkEvent }

/** The four DSH verbs, unchanged (EVENTS:97-106). */
export type JournalChange =
  | { readonly kind: 'replace'; readonly entries: readonly JournalEntry[] }
  | { readonly kind: 'prepend'; readonly entries: readonly JournalEntry[] }
  | { readonly kind: 'append'; readonly entries: readonly JournalEntry[] }
  | {
    readonly kind: 'settle-assistant'
    readonly attemptId: string
    readonly entry?: { readonly type: 'event'; readonly event: JournalEvent<'assistant/message' | 'assistant/attempt'> }
  }

/**
 * Contiguous event window with the DSH verbs. Same semantics as MutableSessionEventSource (EVENTS:119-205),
 * without its rope and subscriber plumbing; `append` here takes a batch where DSH appends one entry per call.
 * A consumer (as ASSEMBLY:112-139 does) treats a revision gap or a `replace` as "rebuild from entries".
 */
export class JournalWindow {
  entries: JournalEntry[] = []
  hasMore = false
  revision = 0
  change: JournalChange = { kind: 'replace', entries: [] }

  apply(change: JournalChange, hasMore?: boolean): void {
    switch (change.kind) {
      case 'replace': // EVENTS:148-151
        this.entries = [...change.entries]
        break
      case 'prepend': // EVENTS:158-161
        this.entries = [...change.entries, ...this.entries]
        break
      case 'append': // EVENTS:167-174
        for (const e of change.entries) this.entries.push(e)
        break
      case 'settle-assistant': { // EVENTS:181-196
        const kept = this.entries.filter(c => c.type !== 'transient' || c.event.data.attemptId !== change.attemptId)
        if (change.entry !== undefined) {
          const seq = change.entry.event.seq
          const index = kept.findIndex(c => c.event.seq > seq)
          if (index < 0) kept.push(change.entry)
          else kept.splice(index, 0, change.entry)
        }
        this.entries = kept
        break
      }
    }
    if (hasMore !== undefined) this.hasMore = hasMore
    this.revision += 1
    this.change = change
  }

  durable(): JournalEvent[] {
    const out: JournalEvent[] = []
    for (const e of this.entries) if (e.type === 'event') out.push(e.event)
    return out
  }

  transientCount(): number {
    let n = 0
    for (const e of this.entries) if (e.type === 'transient') n++
    return n
  }
}

/** Turn-aligned paging constants, as the DSH Client uses them (SESSION:52-61; README:75). */
export const PAGE_OPTIONS = { maxMessages: 500, turnWindow: { minMessages: 50, minTurns: 2 } } as const
export const JUMP_OPTIONS = { maxMessages: 500, turnWindow: { minMessages: 200, minTurns: 2 } } as const

/** Message events counted by the page budget (HISTORY:27). Tool results and steps ride along uncounted. */
export const COUNTED_TYPES: ReadonlySet<string> = new Set(['user/message', 'assistant/message'])

/**
 * Cut one backwards page ending before `beforeSeq`, as DSH's `paginate` does (HISTORY:126-165): walk back, count
 * user/assistant messages, stop at the first `turn/start` where both minima hold, or at `maxMessages`, or at seq 0.
 * Two DSH details are absent: DSH counts only append-surface messages (`isAppendSurfaceEvent`, HISTORY:152) and widens a
 * capped cut to a message's earliest cited `sourceEventSeqs` (HISTORY:154-164). This journal has no surface ops, so
 * every user/assistant message counts and the cut is the message itself.
 */
export function paginate(
  events: readonly JournalEvent[],
  beforeSeq: number | undefined,
  options: { readonly maxMessages: number; readonly turnWindow?: { readonly minMessages: number; readonly minTurns: number } },
): { events: JournalEvent[]; hasMore: boolean; capped: boolean } {
  const end = Math.min(events.length, beforeSeq ?? events.length)
  let count = 0
  let turns = 0
  let cut = 0
  let capped = false
  for (let index = end - 1; index >= 0; index--) {
    const event = events[index] as JournalEvent
    if (options.turnWindow !== undefined && event.type === 'turn/start') {
      turns++
      if (count >= options.turnWindow.minMessages && turns >= options.turnWindow.minTurns) {
        cut = index
        break
      }
    }
    if (!COUNTED_TYPES.has(event.type)) continue
    count++
    if (count >= options.maxMessages) {
      cut = index
      capped = true
      break
    }
  }
  return { events: events.slice(cut, end), hasMore: cut > 0, capped }
}

/** What every decoder reports. Counts only: never message text. */
export interface DecoderStats {
  records: number
  bytes: number
  malformed: number
  maxRecordBytes: number
  /** key is the record type, or `type.subtype` where the harness has subtypes */
  byKind: { [kind: string]: { seen: number; mapped: number; skipped: number; unknown: number } }
  events: { [type: string]: number }
  transientChunks: number
  settles: number
  toolCalls: number
  toolResults: number
  orphanResults: number
  turnsOpenAtEnd: number
  pendingAttemptsAtEnd: number
}

/** A decoder turns harness bytes into journal changes. `feed` takes any byte split; `checkpoint` is JSON. */
export interface JournalDecoder<State> {
  feed(bytes: Uint8Array): JournalChange[]
  finish(): JournalChange[]
  checkpoint(): State
  stats(): DecoderStats
}
