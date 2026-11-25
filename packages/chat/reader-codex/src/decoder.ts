// From the M4b journal spike (2026-11-20), agent-journal/0-proposal.2
// Derived from devswha/ovis@741a7f1d (MIT), server/codex.ts
// Changed: the spike's CodexRolloutDecoder (codex-decoder.ts) is the skeleton; Ovis's createCodexTranscriptParser rules
// are ported into it (context-only and image-envelope parts, question replies, plain user_message only, analysis
// channel, recipients, memory citations, failed tool output, the recorded error of a failed turn, sub-agent turn ends
// and items). Setting key `effort` is spelled `reasoning_effort`, as ConversationMetadata names it.
/**
 * Codex rollout JSONL (`~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`) -> normalised journal (journal-contract.ts).
 * PROPOSAL code from the M4b spike, 20 Nov 2026, with Ovis's rollout rules (C3, 26 Nov).
 *
 * Format facts it relies on were measured on one closed codex-tui 0.169.0 rollout (counts in M4b-journal-dsh-codex.md):
 *  - every record is `{timestamp, type, payload, ordinal}` (plus `metadata` on response items), `ordinal`
 *    contiguous from 0;
 *  - a Turn is `event_msg` task_started ... task_complete (or turn_aborted), keyed by `turn_id`;
 *  - each model response is written as its output `response_item`s (reasoning, message, function_call,
 *    custom_tool_call) followed by one `token_usage_record` carrying `response_id` and usage; tool outputs follow;
 *  - visible prompts are `event_msg.item_completed` UserMessage items (with `client_id`); `response_item` user and
 *    developer messages are the model-input twins with injected envelopes, so prompts are read from the item lane and
 *    model output from the response lane, never both;
 *  - item_completed AgentMessage and Reasoning items duplicate response items and are skipped; CommandExecution,
 *    McpToolCall, FileChange, Extension and SubAgentActivity items describe work inside a tool call.
 */
import { asObj, emptyStats, LineDecoder, numbersOf, parseArgs, textKey } from '@factory-floor/chat-model/decoder-base'
import type { BaseState } from '@factory-floor/chat-model/decoder-base'
import type { ContentBlock, JsonValue, SourcePos, StreamId } from '@factory-floor/chat-model/journal-contract'
import { withoutMemoryCitations } from './citations.ts'
import { codexCallFailed, contextOnly, imageEnvelope, ownEnd, questionReply } from './rules.ts'
import type { CodexTurnEnd } from './rules.ts'

interface ToolUse { callId: string; name: string; input: JsonValue }
interface OpenGroup { key: string; time: number; src: SourcePos; content: ContentBlock[]; toolUses: ToolUse[] }

export interface CodexDecoderState extends BaseState {
  ordinalNext: number | null
  ordinalGaps: number
  turn: number
  turnId: string | null
  turnOpen: boolean
  step: number
  stepOpen: boolean
  group: OpenGroup | null
  calls: { [callId: string]: [turn: number, step: number] }
  openCalls: string[]
  settings: { [key: string]: string }
  meta: { cliVersion?: string; originator?: string; threadId?: string; cwd?: string; startedAt?: string } | null
  /** codexTurnEnd over what was read so far: failed, answered, running, or null before any turn */
  lastEnd: CodexTurnEnd
}

const SKIP_EVENT = new Set(['token_count', 'thread_settings_applied', 'item_started', 'mcp_startup_complete', 'session_configured'])
// ImageView (a picture a tool looked at) and CollabAgentToolCall (a multi-agent call: wait, spawn, send) were measured
// in codex 0.169.0 rollouts on 26 Nov (C3 corpus check); they are work inside a tool call too.
const ACTIVITY_ITEMS = new Set(['CommandExecution', 'McpToolCall', 'FileChange', 'Extension', 'SubAgentActivity', 'WebSearch', 'ImageGeneration', 'ImageView', 'CollabAgentToolCall'])

function contentBlocks(content: unknown): ContentBlock[] {
  if (!Array.isArray(content)) return []
  return content.map((c: any): ContentBlock => {
    switch (c?.type) {
      case 'text': case 'Text': case 'input_text': case 'output_text': case 'summary_text': return { kind: 'text', text: String(c.text ?? '') }
      case 'input_image': case 'image': case 'Image': return { kind: 'image', ref: String(c.image_url ?? c.url ?? '?').slice(0, 64) }
      case 'local_image': case 'LocalImage': return { kind: 'image', ref: String(c.path ?? '?') }
      default: return { kind: 'other', sourceType: String(c?.type ?? typeof c) }
    }
  })
}
const joinText = (blocks: ContentBlock[]) => blocks.filter(b => b.kind === 'text').map(b => (b as { text: string }).text).join('\n')

/**
 * What a prompt shows (Ovis contentText for a user and questionReply): image envelopes and context-only text parts are
 * left out, and an answer to queued questions becomes its answers. Empty when nothing of it is the user's.
 */
export function promptBlocks(content: unknown): ContentBlock[] {
  if (typeof content === 'string') {
    if (contextOnly(content)) return []
    return [{ kind: 'text', text: questionReply(content) ?? content }]
  }
  if (!Array.isArray(content)) return []
  const kept = contentBlocks(content.filter((_, i) => !imageEnvelope(content, i)))
    .filter(b => !(b.kind === 'text' && contextOnly(b.text)))
    .filter(b => !(b.kind === 'text' && b.text.trim() === ''))
  const reply = questionReply(joinText(kept))
  if (reply === null) return kept
  return [...kept.filter(b => b.kind !== 'text'), { kind: 'text', text: reply }]
}

export class CodexRolloutDecoder extends LineDecoder<CodexDecoderState> {
  constructor(stream: StreamId, state?: CodexDecoderState) {
    super(state ?? {
      v: 1, stream, consumedTo: 0, line: 0, seq: 0, lastTime: 0, held: null, stats: emptyStats(),
      ordinalNext: null, ordinalGaps: 0, turn: 0, turnId: null, turnOpen: false, step: 0, stepOpen: false, group: null,
      calls: {}, openCalls: [], settings: {}, meta: null, lastEnd: null,
    })
  }
  static resume(state: CodexDecoderState): CodexRolloutDecoder { return new CodexRolloutDecoder(state.stream, state) }

  /** How the last turn read so far stands (Ovis codexTurnEnd): failed, answered, running, or null. */
  turnEnd(): CodexTurnEnd { return this.s.lastEnd }
  /** The rollout header (session_meta) facts, once read. */
  meta(): CodexDecoderState['meta'] { return this.s.meta }

  protected timeOf(r: Record<string, any>): number { return Date.parse(r.timestamp) }

  protected atEnd(): void {
    this.closeGroup('finish')
    const st = this.s.stats
    st.turnsOpenAtEnd = this.s.turnOpen ? 1 : 0
    st.extra.unansweredCalls = Object.keys(this.s.calls).length
  }

  private anchor(r: Record<string, any>, src: SourcePos): string { return typeof r.ordinal === 'number' ? `o${r.ordinal}` : `@${src.offset}` }

  protected record(r: Record<string, any>, src: SourcePos): void {
    if (typeof r.ordinal === 'number') {
      if (this.s.ordinalNext !== null && r.ordinal !== this.s.ordinalNext) this.s.ordinalGaps += 1
      this.s.ordinalNext = r.ordinal + 1
    }
    const p = asObj(r.payload) ?? {}
    const type = String(r.type)
    const a = this.anchor(r, src)
    switch (type) {
      case 'session_meta':
        this.s.meta = {
          ...(typeof p.cli_version === 'string' ? { cliVersion: p.cli_version } : {}), ...(typeof p.originator === 'string' ? { originator: p.originator } : {}),
          ...(typeof p.id === 'string' ? { threadId: p.id } : {}), ...(typeof p.cwd === 'string' ? { cwd: p.cwd } : {}), ...(typeof p.timestamp === 'string' ? { startedAt: p.timestamp } : {}),
        }
        return this.kind(type, 'skipped')
      case 'turn_context': {
        const settings: { [k: string]: string } = {
          model: String(p.model), approval_policy: String(p.approval_policy), reasoning_effort: String(p.effort),
          sandbox: typeof p.sandbox_policy === 'string' ? p.sandbox_policy : String(asObj(p.sandbox_policy)?.type ?? asObj(p.sandbox_policy)?.mode ?? '?'),
          collaboration_mode: String(asObj(p.collaboration_mode)?.mode ?? asObj(p.collaboration_mode)?.kind ?? p.collaboration_mode ?? '?'),
        }
        for (const [k, v] of Object.entries(settings)) {
          if (this.s.settings[k] === v) continue
          this.s.settings[k] = v
          this.emit('settings/change', { key: k, value: v }, `${a}:settings:${k}`, src, { ignorable: true })
        }
        return this.kind(type, 'mapped')
      }
      case 'world_state':
        this.emit('context/inject', { turn: this.s.turn, kind: 'world-state', messageId: a }, `${a}:context`, src, { ignorable: true })
        return this.kind(type, 'mapped')
      case 'token_usage_record': {
        if (!this.s.group) {
          // A billed response with no output item written since the last one: an attempt that committed no message.
          this.extra('usage-without-output')
          this.emit('assistant/attempt', { turn: this.s.turn, step: this.s.step, ...(typeof p.response_id === 'string' ? { requestKey: p.response_id } : {}), outcome: 'no-response', detail: 'usage-without-output-items' }, `${a}:attempt`, src)
          return this.kind(`${type}.no-output`, 'mapped')
        }
        this.closeGroup('usage', typeof p.response_id === 'string' ? p.response_id : undefined, numbersOf(p.usage))
        return this.kind(type, 'mapped')
      }
      case 'inter_agent_communication_metadata':
        return this.kind(type, 'skipped')
      case 'compacted':
        this.closeGroup('compacted')
        this.emit('compaction/end', { trigger: 'auto-or-manual' }, `${a}:compaction/end`, src)
        return this.kind(type, 'mapped')
      case 'event_msg': return this.eventMsg(r, p, a, src)
      case 'response_item': return this.responseItem(r, p, a, src)
      default:
        return this.kind(type, 'unknown')
    }
  }

  // ---- event lane ---------------------------------------------------------------------------------------------------

  private eventMsg(_r: Record<string, any>, p: Record<string, any>, a: string, src: SourcePos): void {
    const pt = String(p.type)
    const key = `event_msg.${pt}`
    switch (pt) {
      case 'task_started':
      case 'turn_started': {
        this.closeGroup('turn-start')
        if (this.s.turnOpen) this.endTurn('unterminated', undefined, undefined, `${a}:pre`, src)
        this.s.turn += 1; this.s.turnOpen = true; this.s.turnId = typeof p.turn_id === 'string' ? p.turn_id : null; this.s.step = 0; this.s.stepOpen = false
        this.s.lastEnd = 'running'
        const trigger = asObj(p.turn_attribution)?.turn_trigger
        const origin = trigger === 'user' || trigger === undefined ? 'human' : trigger === 'agent' ? 'relay' : 'unknown'
        this.extra(`turn.trigger.${String(trigger)}`)
        this.emit('turn/start', { turn: this.s.turn, origin }, `${a}:turn/start`, src)
        return this.kind(key, 'mapped')
      }
      case 'task_complete':
      case 'turn_complete':
      case 'turn_aborted': {
        // Ovis: an end naming another turn than the one begun last is a sub-agent's, not this turn's
        if (!ownEnd(this.s.turnId ?? undefined, typeof p.turn_id === 'string' && p.turn_id ? p.turn_id : undefined, typeof p.root_turn_id === 'string' && p.root_turn_id ? p.root_turn_id : undefined)) {
          this.extra('turn-end.foreign')
          return this.kind(`${key}.foreign`, 'skipped')
        }
        this.closeGroup(pt === 'turn_aborted' ? 'turn-aborted' : 'turn-end')
        // Ovis: a turn that failed (a usage limit, a refused request) records why on its end, and nothing else
        const failure = pt === 'task_complete' ? String(asObj(p.error)?.message ?? '').trim() : ''
        this.s.lastEnd = failure ? 'failed' : 'answered'
        if (!this.s.turnOpen) { this.extra(`${pt}-without-open-turn`); return this.kind(key, 'mapped') }
        if (pt === 'turn_aborted') this.endTurn(p.reason === 'interrupted' ? 'interrupted' : 'aborted', undefined, String(p.reason ?? ''), a, src)
        else this.endTurn(failure ? 'error' : 'completed', typeof p.duration_ms === 'number' ? p.duration_ms : undefined, failure || undefined, a, src)
        return this.kind(key, 'mapped')
      }
      case 'context_compacted':
        this.emit('compaction/end', {}, `${a}:compaction/end`, src)
        return this.kind(key, 'mapped')
      case 'user_message': {
        // Legacy event lane (before item_completed); same role as a UserMessage item. Ovis: only a plain one is a prompt.
        if (p.kind !== undefined && p.kind !== null && p.kind !== 'plain') return this.kind(`${key}.${String(p.kind)}`, 'skipped')
        this.userMessage(a, p.message, undefined, src)
        return this.kind(key, 'mapped')
      }
      case 'agent_message':
        return this.kind(key, 'skipped') // legacy twin of the response_item assistant message
      case 'item_completed': {
        // Ovis: an item of another turn than the one begun last is a sub-agent's
        if (this.s.turnId && typeof p.turn_id === 'string' && p.turn_id && p.turn_id !== this.s.turnId) {
          this.extra('item.foreign')
          return this.kind(`item_completed.${String(asObj(p.item)?.type)}.foreign`, 'skipped')
        }
        return this.itemCompleted(asObj(p.item) ?? {}, a, src)
      }
      default:
        return this.kind(key, SKIP_EVENT.has(pt) ? 'skipped' : 'unknown')
    }
  }

  private itemCompleted(item: Record<string, any>, a: string, src: SourcePos): void {
    const it = String(item.type)
    const key = `item_completed.${it}`
    if (it === 'UserMessage') {
      this.userMessage(String(item.id ?? a), item.content, typeof item.client_id === 'string' ? item.client_id : undefined, src)
      return this.kind(key, 'mapped')
    }
    if (it === 'AgentMessage' || it === 'Reasoning' || it === 'ContextCompaction') return this.kind(key, 'skipped') // response-lane twins
    if (it === 'Plan') {
      this.emit('plan/update', { turn: this.s.turn, items: [{ text: String(item.text ?? ''), status: 'proposed' }] }, `${a}:plan`, src)
      return this.kind(key, 'mapped')
    }
    if (ACTIVITY_ITEMS.has(it)) {
      // Codex writes these with no call id; attach them to the one call still waiting for output, if exactly one.
      const callId = this.s.openCalls.length === 1 ? this.s.openCalls[0] : undefined
      if (callId === undefined) this.extra(`activity.unattached.${it}`)
      const sub = it === 'Extension' || it === 'SubAgentActivity' ? `.${String(item.kind)}` : it === 'CollabAgentToolCall' ? `.${String(item.tool)}` : ''
      const status = typeof item.status === 'string' ? item.status : it === 'SubAgentActivity' ? String(item.kind) : undefined
      const [turn, step] = callId ? this.s.calls[callId] ?? [this.s.turn, this.s.step] : [this.s.turn, this.s.step]
      this.emit('tool/activity', {
        turn, step, phase: 'item', kind: `${it}${sub}`, activityId: String(item.id ?? a),
        ...(callId ? { callId } : {}), ...(status ? { status } : {}), ...(typeof item.exit_code === 'number' ? { exitCode: item.exit_code } : {}),
      }, `${a}:activity`, src)
      if (it === 'SubAgentActivity' && item.kind === 'started' && typeof item.agent_thread_id === 'string') {
        this.emit('subagent/link', { turn, callId: callId ?? '', kind: 'agent', agentId: item.agent_thread_id, child: `codex:${item.agent_thread_id}` }, `${a}:link`, src)
      }
      return this.kind(key, 'mapped')
    }
    return this.kind(key, 'unknown')
  }

  private userMessage(messageId: string, content: unknown, clientId: string | undefined, src: SourcePos): void {
    const blocks = promptBlocks(content)
    if (blocks.length === 0) {
      // nothing of it is the user's (context-only envelopes): model context, not a prompt
      this.extra('user.context-only')
      this.emit('context/inject', { turn: this.s.turn, kind: 'context-only', role: 'user', messageId }, `${messageId}:context`, src, { ignorable: true })
      return
    }
    const placement = this.s.turnOpen && this.s.step > 0 ? 'steering' : 'transcript'
    if (!this.s.turnOpen) this.extra('user-outside-turn')
    const text = joinText(blocks)
    this.extra(`user.placement.${placement}`)
    this.emit('user/message', {
      turn: this.s.turn, messageId, placement, origin: 'human',
      correlation: { ...(clientId ? { rpcId: clientId } : {}), ...(text ? { textKey: textKey(text) } : {}) }, content: blocks,
    }, `${messageId}:user/message`, src)
  }

  // ---- response lane ------------------------------------------------------------------------------------------------

  private responseItem(_r: Record<string, any>, p: Record<string, any>, a: string, src: SourcePos): void {
    const pt = String(p.type)
    const key = `response_item.${pt}`
    switch (pt) {
      case 'message': {
        if (p.role === 'assistant') {
          // Ovis: a message to another recipient is not the user's answer; the analysis channel is reasoning
          if (p.recipient !== undefined && p.recipient !== null && p.recipient !== 'all') return this.kind(`${key}.assistant.recipient`, 'skipped')
          const analysis = p.channel === 'analysis'
          const blocks = contentBlocks(p.content).flatMap((b): ContentBlock[] => {
            if (b.kind !== 'text') return [b]
            const text = withoutMemoryCitations(b.text)
            if (text.trim() === '') return []
            return [analysis ? { kind: 'reasoning', text } : { kind: 'text', text }]
          })
          for (const b of blocks) this.addToGroup(a, src, b)
          return this.kind(`${key}.assistant`, blocks.length > 0 ? 'mapped' : 'skipped')
        }
        this.emit('context/inject', { turn: this.s.turn, kind: 'model-input', role: String(p.role), messageId: String(p.id ?? a) }, `${a}:context`, src, { ignorable: true })
        return this.kind(`${key}.${String(p.role)}`, 'mapped')
      }
      case 'reasoning': {
        const summary = Array.isArray(p.summary) ? p.summary.map((x: any) => String(x?.text ?? x ?? '')).join('\n') : ''
        const text = typeof p.text === 'string' ? p.text : summary
        // encrypted reasoning is a thinking part with no text: the model thought, nothing of it can be shown
        this.addToGroup(a, src, { kind: 'reasoning', text, ...(text === '' && p.encrypted_content ? { redacted: true as const } : {}) })
        return this.kind(key, 'mapped')
      }
      case 'function_call':
      case 'custom_tool_call':
      case 'local_shell_call': {
        const callId = String(p.call_id ?? p.id ?? a)
        const name = String(p.name ?? (pt === 'local_shell_call' ? 'local_shell' : 'tool'))
        const input = (pt === 'function_call' ? parseArgs(p.arguments) : pt === 'custom_tool_call' ? (p.input ?? null) : (p.action ?? null)) as JsonValue
        if (name === 'update_plan' && asObj(input) && Array.isArray((input as any).plan)) {
          this.emit('plan/update', { turn: this.s.turn, items: (input as any).plan.map((x: any) => ({ text: String(x?.step ?? ''), status: String(x?.status ?? '') })) }, `${a}:plan`, src)
        }
        this.addToGroup(a, src, { kind: 'tool-use', callId, name }, { callId, name, input })
        return this.kind(key, 'mapped')
      }
      case 'web_search_call':
      case 'tool_search_call': {
        this.addToGroup(a, src, { kind: 'tool-use', callId: String(p.id ?? a), name: pt === 'web_search_call' ? 'web_search' : 'tool_search' })
        return this.kind(key, 'mapped')
      }
      case 'function_call_output':
      case 'custom_tool_call_output':
      case 'tool_search_output': {
        const callId = String(p.call_id ?? '')
        if (this.s.group && this.s.group.toolUses.some(u => u.callId === callId)) this.closeGroup('output-before-usage')
        const known = this.s.calls[callId]
        if (!known) this.s.stats.orphanResults += 1
        const out = p.output
        const o = asObj(out)
        const content: ContentBlock[] = typeof out === 'string' ? [{ kind: 'text', text: out }] : Array.isArray(out) ? contentBlocks(out) : Array.isArray(o?.content) ? contentBlocks(o?.content) : typeof o?.content === 'string' ? [{ kind: 'text', text: o.content }] : []
        // Codex records no failure flag on most outputs; Ovis reads the verdict its runner writes into the text
        const isError = o?.success === false || o?.is_error === true || codexCallFailed(joinText(content))
        this.emit('tool/result', { turn: known?.[0] ?? this.s.turn, step: known?.[1] ?? this.s.step, callId, isError, content }, `${String(p.id ?? a)}:tool/result:${callId}`, src)
        delete this.s.calls[callId]
        this.s.openCalls = this.s.openCalls.filter(c => c !== callId)
        this.s.stats.toolResults += 1
        return this.kind(key, 'mapped')
      }
      case 'agent_message': {
        // A message another agent addressed to this thread (multi-agent); readable header, encrypted body.
        const placement = this.s.turnOpen && this.s.step > 0 ? 'steering' : 'transcript'
        this.extra(`relay.placement.${placement}`)
        this.emit('user/message', { turn: this.s.turn, messageId: String(p.id ?? a), placement, origin: 'relay', correlation: {}, content: contentBlocks(p.content) }, `${a}:user/message`, src)
        return this.kind(key, 'mapped')
      }
      case 'additional_tools':
        return this.kind(key, 'skipped')
      default:
        return this.kind(key, 'unknown')
    }
  }

  private addToGroup(a: string, src: SourcePos, block: ContentBlock, use?: ToolUse): void {
    if (!this.s.group) {
      if (!this.s.turnOpen) this.extra('output-outside-turn')
      if (this.s.stepOpen) this.emit('step/end', { turn: this.s.turn, step: this.s.step }, `${a}:step/end-prev`, src)
      this.s.step += 1
      this.s.stepOpen = true
      this.emit('step/start', { turn: this.s.turn, step: this.s.step }, `${a}:step/start`, src)
      this.s.group = { key: `resp@${a}`, time: this.s.lastTime, src, content: [], toolUses: [] }
    }
    const g = this.s.group
    g.content.push(block)
    if (use) g.toolUses.push(use)
    this.transient(g.key, this.s.turn, this.s.step, block)
  }

  private closeGroup(trigger: string, responseId?: string, usage?: { [k: string]: number }): void {
    const g = this.s.group
    if (!g) return
    this.s.group = null
    const open = this.s.lastTime - g.time
    this.extra(`overlay.${open < 1000 ? 'a<1s' : open < 10000 ? 'b1-10s' : open < 60000 ? 'c10-60s' : open < 300000 ? 'd1-5min' : 'e>5min'}`)
    this.extra(`overlay.closedBy.${trigger}`)
    this.emit('assistant/message', {
      turn: this.s.turn, step: this.s.step, messageId: responseId ?? g.key, ...(this.s.settings.model ? { model: this.s.settings.model } : {}),
      content: g.content, ...(usage ? { usage } : {}),
    }, `${g.key}:assistant/message`, g.src, { settle: g.key, time: g.time })
    for (const u of g.toolUses) {
      this.emit('tool/call', { turn: this.s.turn, step: this.s.step, callId: u.callId, name: u.name, input: u.input }, `${g.key}:tool/call:${u.callId}`, g.src, { time: g.time })
      this.s.calls[u.callId] = [this.s.turn, this.s.step]
      this.s.openCalls.push(u.callId)
      this.s.stats.toolCalls += 1
    }
  }

  private endTurn(reason: 'completed' | 'interrupted' | 'aborted' | 'unterminated' | 'error', durationMs: number | undefined, detail: string | undefined, a: string, src: SourcePos): void {
    if (this.s.stepOpen) this.emit('step/end', { turn: this.s.turn, step: this.s.step }, `${a}:step/end`, src)
    this.s.stepOpen = false
    this.emit('turn/end', { turn: this.s.turn, reason, ...(durationMs !== undefined ? { durationMs } : {}), ...(detail ? { detail } : {}) }, `${a}:turn/end`, src)
    this.s.turnOpen = false
    this.s.openCalls = []
  }
}
