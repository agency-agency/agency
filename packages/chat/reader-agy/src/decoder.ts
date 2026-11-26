// Derived from devswha/ovis@741a7f1d (MIT), server/agy.ts
// Changed: parseAgyTranscript's step rules, agyEnvelope, the trailing settings block and stepModel are ported onto the
// spike's LineDecoder as journal events; the ledger scan, the SQLite catalog, rewinds and tool output refs are dropped.
/**
 * Antigravity (agy) step ledger JSONL -> normalised journal (journal-contract.ts). Y3, 26 Nov 2026.
 *
 * Every ledger line is one step: `{step_index, type, status, content, created_at, tool_calls?, model?}`. Only DONE
 * steps count; any other status is counted skipped and leaves every rule's state alone (as Ovis's `continue`).
 *
 * Rules (Ovis parseAgyTranscript, as journal events):
 * - USER_INPUT opens a turn (origin human). Its prompt is the `<USER_REQUEST>` envelope's request when the envelope is
 *   complete, else the raw content. The settings block Agy appends last gives `Model Selection`, as settings/change
 *   `model` and `reasoning_effort`. A turn still open when a prompt arrives is closed `unterminated`.
 * - PLANNER_RESPONSE is one assistant/message: its text, then a tool-use block per named call, each also a tool/call.
 *   Agy records no call ids, so call ids are minted from the step: `${step_index}:${n}`, n the call's position in
 *   `tool_calls`. The planner's model id gives the model and effort; settings/change is emitted only when the
 *   effective value changes (a display name from the settings block is kept while the planner id normalises to it).
 * - A planner answer with text and no tool calls ends the turn: turn/end `completed`. This is Ovis's `idle`.
 * - GENERIC steps right after a planner step with calls are held as a batch (plain JSON in the checkpoint) until the
 *   next DONE step that is not GENERIC, or finish(). The batch pairs 1-to-1 with the calls only when the counts match
 *   and the step indices run planner+1, planner+2, ...: each is then tool/result of its call (an empty one too, so
 *   the call settles). Otherwise each non-empty result is an unpaired tool/result (call id `${step_index}:out`),
 *   counted in stats.orphanResults; a GENERIC outside any batch is the same.
 * - SYSTEM_MESSAGE after a completed turn (Ovis: `idle`, then `woken`) opens a new turn with origin
 *   task-notification at once, with a user/message carrying the notice text. Ovis opened its new card lazily at the
 *   next planner step (`woken`), so a result between the wake and that step stayed in the earlier reply; here it is an
 *   unpaired result of the woken turn. A SYSTEM_MESSAGE inside a running turn is skipped, as Ovis ignores it.
 * - A planner step after a completed turn with no wake, or before any prompt, opens a turn with origin unknown.
 * - Unknown DONE step types are counted unknown (they still close a GENERIC batch, as in Ovis).
 * Event ids come from step_index (`s<index>`, with a suffix per event), so they are stable across byte splits and
 * resumes. A step_index at or below one already decoded (a rewritten or rewound ledger) gets `@<line>` added, so ids
 * stay unique; the earlier events are not retracted (counted in extra `step-index-rewind`).
 */
import { LineDecoder, asObj, emptyStats, parseArgs, textKey } from '@factory-floor/chat-model'
import type { BaseState, ContentBlock, JsonValue, SourcePos, StreamId, TurnOrigin } from '@factory-floor/chat-model'

/** One held GENERIC step of an open batch. */
export interface AgyHeldResult { stepIndex: number; key: string; base: string; content: string; time: number; src: SourcePos }

/** The tool calls of the latest planner step, waiting for the GENERIC steps that answer them. */
export interface AgyBatch { plannerIndex: number; turn: number; step: number; callIds: string[]; results: AgyHeldResult[] }

export interface AgyState extends BaseState {
  /** Journal turn number, -1 before the first. */
  turn: number
  turnOpen: boolean
  /** Assistant messages so far in the turn (the next one's step). */
  step: number
  /** Highest step_index decoded, -1 before the first. */
  lastIndex: number
  batch: AgyBatch | null
  /** The model the settings block last named, as Ovis's `display`. */
  display: { key: string; model: string; effort: string | null } | null
  /** The effective model and effort, as last journalled. */
  model: string | null
  effort: string | null
}

export function freshAgyState(stream: StreamId = 'agy:session'): AgyState {
  return {
    v: 1, stream, consumedTo: 0, line: 0, seq: 0, lastTime: 0, held: null, stats: emptyStats(),
    turn: -1, turnOpen: false, step: 0, lastIndex: -1, batch: null, display: null, model: null, effort: null,
  }
}

// ---- Ovis rules (server/agy.ts) -----------------------------------------------------------------------------------

const SETTINGS_OPEN = '<USER_SETTINGS_CHANGE>'
const SETTINGS_CLOSE = '</USER_SETTINGS_CHANGE>'
// display names hold dots (`Gemini 3.8 Flash (High)`): the value ends at the sentence's period
const AGY_SETTINGS_MODEL = /^The user changed setting `Model Selection` from [^\n]+? to ([^\n]+?)\.(?: |$)/mu
const AGY_PAREN_EFFORT = /^(.*\S)\s+\((none|minimal|extra-low|low|medium|high|xhigh|max)\)$/iu
const AGY_ID_EFFORT = /^(.+?)-(extra-low|minimal|low|medium|high|xhigh|max)$/u

export const normalizeModelKey = (name: string): string => name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

/** A USER_INPUT step's request and the metadata Agy appends after it, or null when it is not that envelope. */
export function agyEnvelope(text: string): { request: string; metadata: string } | null {
  if (!text.startsWith('<USER_REQUEST>')) return null
  const end = text.lastIndexOf('</USER_REQUEST>')
  if (end < 0) return null
  const metadata = text.slice(end + '</USER_REQUEST>'.length)
  if (!/^\s*<(?:ADDITIONAL_METADATA|USER_SETTINGS_CHANGE)>/.test(metadata)) return null
  return { request: text.slice('<USER_REQUEST>'.length, end).replace(/^\n|\n$/g, ''), metadata }
}

/** A USER_INPUT step's prompt, without the request wrapper Agy adds around it. */
export function agyUserText(text: string): string {
  return agyEnvelope(text)?.request ?? text
}

/** Agy appends its settings block last, after every skill body and mentioned item it expands: a block inside one of those is text. */
function agySettingsBlock(metadata: string): string | null {
  const trimmed = metadata.trimEnd()
  if (!trimmed.endsWith(SETTINGS_CLOSE)) return null
  const open = trimmed.lastIndexOf(SETTINGS_OPEN)
  return open < 0 ? null : trimmed.slice(open + SETTINGS_OPEN.length, -SETTINGS_CLOSE.length)
}

export interface AgyStepModel { model: string; reasoning_effort: string | null; source: 'settings' | 'planner' }

/** The model a DONE USER_INPUT (its settings block) or PLANNER_RESPONSE (its model id) names. Ovis stepModel. */
export function agyStepModel(value: Record<string, unknown>): AgyStepModel | undefined {
  if (value['status'] !== 'DONE') return undefined
  const content = value['content']
  if (value['type'] === 'USER_INPUT' && typeof content === 'string') {
    const envelope = agyEnvelope(content)
    const block = envelope === null ? null : agySettingsBlock(envelope.metadata)
    const chosen = (block === null ? null : AGY_SETTINGS_MODEL.exec(block))?.[1]?.trim() ?? ''
    if (!chosen || chosen === 'None') return undefined
    const paren = AGY_PAREN_EFFORT.exec(chosen)
    return paren
      ? { model: (paren[1] ?? '').trim(), reasoning_effort: (paren[2] ?? '').toLowerCase(), source: 'settings' }
      : { model: chosen, reasoning_effort: null, source: 'settings' }
  }
  const model = value['model']
  if (value['type'] === 'PLANNER_RESPONSE' && typeof model === 'string') {
    const raw = model.trim()
    if (!raw) return undefined
    const suffixed = AGY_ID_EFFORT.exec(raw)
    return suffixed
      ? { model: suffixed[1] ?? raw, reasoning_effort: (suffixed[2] ?? '').toLowerCase(), source: 'planner' }
      : { model: raw, reasoning_effort: null, source: 'planner' }
  }
  return undefined
}

/**
 * A call's recorded args, plus the keys the shared toolSummary reads (Ovis maps them for the summary only:
 * `command` from CommandLine, `file_path` from Path, AbsolutePath or TargetFile). An alias is added only when its
 * source is present and the args do not already hold that key.
 */
export function agyToolInput(args: unknown): { [key: string]: JsonValue } {
  const input = { ...(asObj(parseArgs(args)) ?? {}) } as { [key: string]: JsonValue }
  if (input['command'] === undefined && input['CommandLine'] !== undefined) input['command'] = input['CommandLine']
  const file = input['Path'] ?? input['AbsolutePath'] ?? input['TargetFile']
  if (input['file_path'] === undefined && file !== undefined) input['file_path'] = file
  return input
}

/** The words of a SYSTEM_MESSAGE step, without the wrapper tag Agy writes around them. */
export function agySystemText(content: string): string {
  const m = /^\s*<SYSTEM_MESSAGE>([\s\S]*)<\/SYSTEM_MESSAGE>\s*$/.exec(content)
  return (m ? (m[1] ?? '') : content).trim()
}

// ---- the decoder --------------------------------------------------------------------------------------------------

const text = (t: string): ContentBlock[] => [{ kind: 'text', text: t }]

export class AgyDecoder extends LineDecoder<AgyState> {
  protected timeOf(r: Record<string, any>): number {
    return typeof r['created_at'] === 'string' ? Date.parse(r['created_at']) : NaN
  }

  protected atEnd(): void {
    // the end of what was written decides an open batch, as the end of Ovis's text does
    this.flush()
    this.s.stats.turnsOpenAtEnd = this.s.turnOpen ? 1 : 0
  }

  protected record(r: Record<string, any>, src: SourcePos): void {
    const type = r['type']
    const index = r['step_index']
    if (typeof type !== 'string' || typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0) {
      // Ovis refuses the whole ledger on such a line (AgyUnavailable); here it is one malformed record
      this.s.stats.malformed += 1
      this.extra('invalid-step')
      return
    }
    if (r['status'] !== 'DONE') {
      this.kind(type, 'skipped')
      this.extra('not-done')
      return
    }
    let base = String(index)
    if (index <= this.s.lastIndex) {
      base = `${index}@${src.line}`
      this.extra('step-index-rewind')
    } else {
      this.s.lastIndex = index
    }
    const key = `s${base}`
    const content = typeof r['content'] === 'string' ? r['content'] : ''

    if (type === 'GENERIC' && this.s.batch !== null) {
      this.s.batch.results.push({ stepIndex: index, key, base, content, time: this.s.lastTime, src })
      return // counted when the batch is decided
    }
    this.flush()
    switch (type) {
      case 'USER_INPUT': this.userInput(r, content, key, src); return
      case 'SYSTEM_MESSAGE': this.systemMessage(content, key, src); return
      case 'PLANNER_RESPONSE': this.planner(r, index, content, base, key, src); return
      case 'GENERIC': this.looseResult(content, base, key, src, this.s.lastTime); return
      default: this.kind(type, 'unknown')
    }
  }

  private openTurn(origin: TurnOrigin, key: string, src: SourcePos): void {
    this.s.turn += 1
    this.s.turnOpen = true
    this.s.step = 0
    this.emit('turn/start', { turn: this.s.turn, origin }, `${key}:start`, src)
  }

  private userInput(r: Record<string, any>, content: string, key: string, src: SourcePos): void {
    this.kind('USER_INPUT', 'mapped')
    if (this.s.turnOpen) this.emit('turn/end', { turn: this.s.turn, reason: 'unterminated' }, `${key}:unterminated`, src)
    this.openTurn('human', key, src)
    const chosen = agyStepModel(r)
    if (chosen) this.applyModel(chosen, key, src)
    const prompt = agyUserText(content)
    this.emit('user/message', {
      turn: this.s.turn, messageId: key, placement: 'transcript', origin: 'human',
      correlation: { textKey: textKey(prompt) }, content: text(prompt),
    }, key, src)
  }

  private systemMessage(content: string, key: string, src: SourcePos): void {
    // a background task, timer or subagent notification after a tool-free answer resumes the planner in a new turn
    if (this.s.turn < 0 || this.s.turnOpen) { this.kind('SYSTEM_MESSAGE', 'skipped'); return }
    this.kind('SYSTEM_MESSAGE', 'mapped')
    this.openTurn('task-notification', key, src)
    this.emit('user/message', {
      turn: this.s.turn, messageId: key, placement: 'transcript', origin: 'task-notification',
      correlation: {}, content: text(agySystemText(content)),
    }, key, src)
  }

  private planner(r: Record<string, any>, index: number, content: string, base: string, key: string, src: SourcePos): void {
    const list: unknown[] = Array.isArray(r['tool_calls']) ? r['tool_calls'] : []
    const calls: { callId: string; name: string; input: JsonValue }[] = []
    let malformedCall = false
    list.forEach((call, n) => {
      const tool = asObj(call)
      if (!tool || typeof tool['name'] !== 'string') { malformedCall = true; return }
      calls.push({ callId: `${base}:${n}`, name: tool['name'], input: agyToolInput(tool['args']) })
    })
    if (malformedCall) this.extra('malformed-call')
    const answers = content !== '' || calls.length > 0
    if (answers && !this.s.turnOpen) {
      this.extra('turn-without-prompt')
      this.openTurn('unknown', key, src)
    }
    const chosen = agyStepModel(r)
    const changed = chosen ? this.applyModel(chosen, key, src) : false
    if (!answers) { this.kind('PLANNER_RESPONSE', changed ? 'mapped' : 'skipped'); return }
    this.kind('PLANNER_RESPONSE', 'mapped')

    const step = this.s.step
    this.s.step += 1
    const blocks: ContentBlock[] = content !== '' ? text(content) : []
    for (const c of calls) blocks.push({ kind: 'tool-use', callId: c.callId, name: c.name })
    this.emit('assistant/message', {
      turn: this.s.turn, step, messageId: key, ...(this.s.model !== null ? { model: this.s.model } : {}), content: blocks,
    }, key, src)
    for (const c of calls) {
      this.emit('tool/call', { turn: this.s.turn, step, callId: c.callId, name: c.name, input: c.input }, `${key}:call:${c.callId}`, src)
      this.s.stats.toolCalls += 1
    }
    if (calls.length > 0 && !malformedCall) {
      this.s.batch = { plannerIndex: index, turn: this.s.turn, step, callIds: calls.map(c => c.callId), results: [] }
    }
    // a planner response with tools continues work; its tool-free answer ends the turn
    if (list.length === 0 && content.trim() !== '') {
      this.emit('turn/end', { turn: this.s.turn, reason: 'completed' }, `${key}:end`, src)
      this.s.turnOpen = false
    }
  }

  /** Sets the effective model as Ovis's agyReduce does; journals what changed. True when anything did. */
  private applyModel(chosen: AgyStepModel, key: string, src: SourcePos): boolean {
    let model: string
    let effort: string | null
    const display = this.s.display
    if (chosen.source === 'settings') {
      model = chosen.model
      effort = chosen.reasoning_effort
      this.s.display = { key: normalizeModelKey(chosen.model), model: chosen.model, effort: chosen.reasoning_effort }
    } else if (display !== null && display.key === normalizeModelKey(chosen.model)) {
      model = display.model
      effort = chosen.reasoning_effort ?? display.effort
    } else {
      model = chosen.model
      effort = chosen.reasoning_effort
    }
    let changed = false
    if (model !== this.s.model) {
      this.s.model = model
      this.emit('settings/change', { key: 'model', value: model }, `${key}:settings:model`, src)
      changed = true
    }
    if (effort !== this.s.effort) {
      this.s.effort = effort
      this.emit('settings/change', { key: 'reasoning_effort', value: effort }, `${key}:settings:reasoning_effort`, src)
      changed = true
    }
    return changed
  }

  /** A GENERIC step tied to no call: an unpaired tool/result of the latest turn, or nothing when it is empty. */
  private looseResult(content: string, base: string, key: string, src: SourcePos, time: number, at?: { turn: number; step: number }): void {
    if (content === '') { this.kind('GENERIC', 'skipped'); return }
    this.kind('GENERIC', 'mapped')
    if (this.s.turn < 0) {
      this.extra('turn-without-prompt')
      this.openTurn('unknown', key, src)
    }
    const turn = at?.turn ?? this.s.turn
    const step = at?.step ?? Math.max(0, this.s.step - 1)
    const callId = `${base}:out`
    this.emit('tool/result', { turn, step, callId, isError: false, content: text(content) }, `${key}:result:${callId}`, src, { time })
    this.s.stats.toolResults += 1
    this.s.stats.orphanResults += 1
  }

  /** Decides the open batch: paired 1-to-1 with its calls, or each result on its own (Ovis flushBatch). */
  private flush(): void {
    const batch = this.s.batch
    if (batch === null) return
    this.s.batch = null
    const { results, callIds } = batch
    // Agy allocates sequential step indices to tool results in dispatch order right after the planner step. Pair
    // them only when the count and indices match 1-to-1; otherwise keep each result independent rather than guess.
    const paired = results.length === callIds.length && results.every((g, k) => g.stepIndex === batch.plannerIndex + 1 + k)
    results.forEach((g, k) => {
      const callId = callIds[k]
      if (!paired || callId === undefined) {
        if (g.content !== '') this.extra('unpaired-in-batch')
        this.looseResult(g.content, g.base, g.key, g.src, g.time, batch)
        return
      }
      this.kind('GENERIC', 'mapped')
      this.emit('tool/result', {
        turn: batch.turn, step: batch.step, callId, isError: false, content: g.content !== '' ? text(g.content) : [],
      }, `${g.key}:result:${callId}`, g.src, { time: g.time })
      this.s.stats.toolResults += 1
    })
  }
}
