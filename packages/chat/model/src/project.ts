// The pure bridge from Tom's journal contract (journal-contract.ts) to Ovis's card model (protocol.ts), plan P3 §5 C1.
// No I/O and no node: import, so browser code can run it too.
//
// One fold over the durable journal events (`foldEvent`) builds the ConversationTurns. The live chunk rows of a
// response still being written (transient entries) are never folded: `overlayLive` draws them over the tail, because a
// settle-assistant change later replaces them with the durable assistant/message. So the projection of a window is
// defined as: fold its durable events in window order, then overlay its transient rows in window order.
// `projectEntries` computes exactly that in one pass; the Projector (projector.ts) keeps it up to date incrementally.
//
// Mapping rules (each has a spec in test/project.spec.ts):
// - user/message opens a user turn: image parts first, then one text part. Placement or origin `queued` adds the
//   notice "queued while working", placement `steering` the notice "sent while working". A prompt that is only hc
//   notes becomes those notices, a turn each (Ovis withHcNotes). Task notifications and relayed prompts are notices.
// - assistant/message adds to the one assistant turn of the open journal turn: text (phase commentary), thinking,
//   tool parts (pending) for its tool-use blocks, images. Its texts become final_answer when it ends the turn: its
//   stopReason is end_turn or stop with no tool-use, or turn/end completed (or unterminated) follows it.
// - tool/call fills the tool part of its call id (name, summary, input), making one when no tool-use block did.
//   tool/result sets the output (trimOutput), the state ok or error, and edits for Edit, MultiEdit and Write; the
//   result of a call the /clear envelope dropped is dropped too.
//   subagent/link adds what it links to the call's summary.
// - compaction/end and compaction/summary make one compact part (a user-role turn, as Ovis draws it).
// - notice (when it has text, or a known kind), approval/asked and approval/decided become notice parts: inline in an
//   open assistant turn, else a user-role turn of their own.
// - command/run and command/done become a shell part; the /clear envelope clears the history instead.
// - turn/end closes the assistant turn (end_ts): interrupted adds the notice "Stopped", error marks the last text
//   failed, aborted, blocked and max-tokens add a notice. assistant/attempt api-error or failed adds a failed text.
// - settings/change, assistant/message model and usage, and session/title feed the metadata and the title.
import type { ContentBlock, JournalEntry, JournalEvent, JsonValue, LiveChunkEvent } from './journal-contract.ts'
import type { ConversationMetadata, ConversationPart, ConversationTurn } from './protocol.ts'
import { CUT_MARK, EDIT_TEXT_CHARS, NOTICE_CHARS, SHELL_OUTPUT_CHARS, TOOL_INPUT_CHARS, TOOL_SUMMARY_CHARS, cut } from './limits.ts'
import { hcNotes, isClearEnvelope } from './records.ts'
import { toolSummary, trimOutput } from './tool-summary.ts'

export type ToolPart = Extract<ConversationPart, { kind: 'tool' }>
export type NoticePart = Extract<ConversationPart, { kind: 'notice' }>
type TextPart = Extract<ConversationPart, { kind: 'text' }>
type ShellPart = Extract<ConversationPart, { kind: 'shell' }>
type CompactPart = Extract<ConversationPart, { kind: 'compact' }>
type Edit = { path: string; before: string; after: string }

/** Where a part sits: [turn index, part index]. Parts are only ever appended, so a location stays valid. */
export type PartLoc = [turn: number, part: number]

/** What a projection gives: the cards, one anchor per card, the metadata and the title. */
export interface Projection {
  turns: ConversationTurn[]
  /**
   * The id of the journal event that opened each turn (stable across re-reads of the same file); the k-th further
   * notice of a prompt made of several hc notes gets `#k`, and a turn drawn only from live rows `live:<attemptId>`.
   * Paging cursors (paging.ts) name a turn by its anchor.
   */
  anchors: string[]
  metadata: ConversationMetadata
  /** The latest session/title. */
  title: string | null
  /** How many context clears (/clear envelopes) the fold has applied. */
  clears: number
}

/** The fold's whole state. Plain JSON data. */
export interface FoldState extends Projection {
  journalTurn: number
  /** Index of the assistant turn open for the current journal turn, while it is the last turn. */
  open: number | null
  /** Text parts of the latest assistant/message of the open journal turn, and whether it called tools. */
  last: { texts: PartLoc[]; tools: boolean } | null
  /** Tool parts by `c:<callId>` (prefixed so that no call id can name an Object.prototype member). */
  calls: { [key: string]: PartLoc }
  /** Edits a call will make if its result is ok, by `c:<callId>`. */
  edits: { [key: string]: Edit[] }
  /** The shell part of the latest command/run, until its command/done. */
  shell: PartLoc | null
  /** The compact part waiting for its other half (compaction/end or compaction/summary). */
  compact: { at: PartLoc; end: boolean; summary: boolean } | null
  /** The calls the last /clear envelope dropped, by `c:<callId>`: a result after the clear is that history's, not a card. */
  cleared: { [key: string]: true }
  /** The context window when a setting named it. */
  window: number | null
  /** Lowest turn index changed since the caller last set this to null (the Projector's diff uses it). */
  touched: number | null
}

export function emptyFold(): FoldState {
  return {
    turns: [], anchors: [], metadata: { model: null, reasoning_effort: null }, title: null, clears: 0,
    journalTurn: 0, open: null, last: null, calls: {}, edits: {}, shell: null, compact: null, cleared: {}, window: null, touched: null,
  }
}

// ---- small helpers ------------------------------------------------------------------------------------------------

/** Journal time (Unix ms) as the card's ISO time; null for a missing or zero time. */
export function isoTime(ms: number): string | null {
  return Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null
}

function asRecord(v: JsonValue | undefined): Record<string, unknown> | null {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v.trim() !== '' ? v : null
}

function textOf(blocks: readonly ContentBlock[], sep: string): string {
  const out: string[] = []
  for (const b of blocks) if (b.kind === 'text') out.push(b.text)
  return out.join(sep)
}

function tagged(text: string, tag: string): string | null {
  const m = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(text)
  return m ? m[1] ?? '' : null
}

function imagePart(b: Extract<ContentBlock, { kind: 'image' }>): ConversationPart {
  return { kind: 'image', media_type: b.mediaType ?? 'application/octet-stream', ref: b.ref }
}

function toolPart(name: string, callId: string | undefined): ToolPart {
  return { kind: 'tool', name, summary: name, input: '', output: '', ...(callId ? { call_id: callId, state: 'pending' as const } : {}) }
}

function touch(s: FoldState, index: number): void {
  s.touched = s.touched === null ? index : Math.min(s.touched, index)
}

function partAt(s: FoldState, at: PartLoc): ConversationPart | undefined {
  return s.turns[at[0]]?.parts[at[1]]
}

function stamp(turn: ConversationTurn, ms: number): void {
  const ts = isoTime(ms)
  if (ts !== null) turn.end_ts = ts
}

function pushTurn(s: FoldState, turn: ConversationTurn, anchor: string): number {
  s.turns.push(turn)
  s.anchors.push(anchor)
  const index = s.turns.length - 1
  touch(s, index)
  return index
}

/** The open assistant turn of this journal turn, made when there is none (only call it with parts to add). */
function assistantTurn(s: FoldState, ev: JournalEvent): number {
  if (s.open !== null && s.open === s.turns.length - 1) {
    touch(s, s.open)
    return s.open
  }
  s.open = pushTurn(s, { role: 'assistant', ts: isoTime(ev.time), parts: [] }, ev.id)
  return s.open
}

/** Adds parts to the open assistant turn and returns where each landed. */
function addParts(s: FoldState, ev: JournalEvent, parts: ConversationPart[]): PartLoc[] {
  if (parts.length === 0) return []
  const index = assistantTurn(s, ev)
  const turn = s.turns[index] as ConversationTurn
  const at: PartLoc[] = []
  for (const p of parts) at.push([index, turn.parts.push(p) - 1])
  stamp(turn, ev.time)
  return at
}

/** A user-role turn holding one notice, unless the last turn is that same lone notice already. */
function noticeTurn(s: FoldState, ev: JournalEvent, text: string, source: string): void {
  const last = s.turns[s.turns.length - 1]
  const lone = last?.role === 'user' && last.parts.length === 1 ? last.parts[0] : undefined
  if (lone?.kind === 'notice' && lone.text === text && lone.source === source) return
  pushTurn(s, { role: 'user', ts: isoTime(ev.time), parts: [{ kind: 'notice', text, source }] }, ev.id)
  s.open = null
}

/** A notice inline in the open assistant turn, else a user-role turn of its own. */
function notice(s: FoldState, ev: JournalEvent, text: string, source: string): void {
  if (s.open !== null && s.open === s.turns.length - 1) addParts(s, ev, [{ kind: 'notice', text, source }])
  else noticeTurn(s, ev, text, source)
}

function setPhase(s: FoldState, texts: readonly PartLoc[], phase: 'commentary' | 'final_answer'): void {
  for (const at of texts) {
    const p = partAt(s, at)
    if (p?.kind !== 'text' || p.failed === true || p.phase === phase) continue
    p.phase = phase
    touch(s, at[0])
  }
}

function clear(s: FoldState): void {
  s.cleared = Object.fromEntries(Object.keys(s.calls).map((key) => [key, true]))
  s.turns = []
  s.anchors = []
  s.calls = {}
  s.edits = {}
  s.open = null
  s.last = null
  s.shell = null
  s.compact = null
  delete s.metadata.context
  s.clears += 1
  s.touched = 0
}

function editsOf(name: string, input: Record<string, unknown> | null): Edit[] | null {
  if (!input) return null
  const path = str(input['file_path']) ?? str(input['path']) ?? str(input['notebook_path'])
  if (path === null) return null
  const edit = (before: unknown, after: unknown): Edit | null =>
    typeof before === 'string' && typeof after === 'string' ? { path, before: cut(before, EDIT_TEXT_CHARS), after: cut(after, EDIT_TEXT_CHARS) } : null
  switch (name) {
    case 'Edit': {
      const e = edit(input['old_string'], input['new_string'])
      return e ? [e] : null
    }
    case 'Write': {
      const e = edit('', input['content'])
      return e ? [e] : null
    }
    case 'MultiEdit': {
      const list = Array.isArray(input['edits']) ? input['edits'] : []
      const out: Edit[] = []
      for (const x of list) {
        const r = x !== null && typeof x === 'object' && !Array.isArray(x) ? x as Record<string, unknown> : {}
        const e = edit(r['old_string'], r['new_string'])
        if (e) out.push(e)
      }
      return out.length > 0 ? out : null
    }
    default:
      return null
  }
}

/** Labels for notice kinds that carry no text but are worth a line. */
const NOTICE_LABELS: { readonly [kind: string]: string } = {
  'llm/retry': 'Retrying the model request',
  'llm/retry-started': 'Retrying the model request',
  api_error: 'The model request failed',
  stopped: 'Stopped',
}

function humanize(kind: string): string {
  const words = kind.replace(/[_/-]+/g, ' ').trim()
  return words === '' ? 'Notice' : words.charAt(0).toUpperCase() + words.slice(1)
}

const END_REASONS: ReadonlySet<string> = new Set(['end_turn', 'stop'])

/** Claude's standard context window; a request past it can only have run in the long one. */
const CLAUDE_STANDARD_WINDOW = 200_000
const CLAUDE_LONG_WINDOW = 1_000_000

/**
 * The window of a Claude model, which records none: the long one once a request went past the standard one, and kept
 * after (a compaction shrinks the use, not the window); else unknown (Ovis conversation-metadata.ts `contextOf`).
 */
function claudeWindow(model: string | null | undefined, used: number, before: { window: number | null } | null | undefined): number | null {
  const long = model?.startsWith('claude') === true && (used > CLAUDE_STANDARD_WINDOW || before?.window === CLAUDE_LONG_WINDOW)
  return long ? CLAUDE_LONG_WINDOW : null
}

function settingString(v: JsonValue): string | null {
  if (typeof v !== 'string') return null
  const t = v.trim()
  return t === '' || t === '?' || t === 'undefined' || t === 'null' ? null : t
}

function applySetting(s: FoldState, key: string, value: JsonValue): void {
  const m = s.metadata
  const text = settingString(value)
  const obj = asRecord(value)
  switch (key) {
    case 'model':
      if (text !== null) m.model = text
      return
    case 'model/selection': {
      const model = text ?? str(obj?.['model']) ?? str(obj?.['modelId']) ?? str(obj?.['id']) ?? str(obj?.['name'])
      if (model !== null) m.model = model
      const effort = str(obj?.['reasoningEffort']) ?? str(obj?.['effort']) ?? str(obj?.['reasoning_effort'])
      if (effort !== null) m.reasoning_effort = effort
      return
    }
    case 'effort': case 'reasoning_effort': case 'reasoningEffort': case 'model_reasoning_effort':
      if (text !== null) m.reasoning_effort = text
      // a context that states no effort (null, or Codex's `String(undefined)`) clears the one an earlier context named
      else if (value === null || (typeof value === 'string' && /^(undefined|null)$/.test(value.trim()))) m.reasoning_effort = null
      return
    case 'permission_mode': case 'permissionMode': case 'permission-mode':
      if (text !== null) m.permission_mode = text
      return
    case 'provider':
      if (text !== null) m.provider = text
      return
    case 'context_window': case 'model_context_window': case 'modelContextWindow':
      if (typeof value === 'number' && value > 0) {
        s.window = value
        if (m.context) m.context = { used: m.context.used, window: value }
      }
      return
    default:
      return
  }
}

function usedTokens(u: { [key: string]: number }): number {
  const claude = 'cache_read_input_tokens' in u || 'cache_creation_input_tokens' in u
  if (claude) return (u['input_tokens'] ?? 0) + (u['cache_creation_input_tokens'] ?? 0) + (u['cache_read_input_tokens'] ?? 0)
  return u['input_tokens'] ?? u['inputTokens'] ?? u['prompt_tokens'] ?? 0
}

// ---- the fold -----------------------------------------------------------------------------------------------------

/** Applies one durable journal event to the fold state. Events of unknown types change nothing. */
export function foldEvent(s: FoldState, ev: JournalEvent): void {
  switch (ev.type) {
    case 'turn/start':
      s.journalTurn = ev.data.turn
      s.open = null
      s.last = null
      return

    case 'user/message': {
      const d = ev.data
      const text = textOf(d.content, '\n')
      const media: ConversationPart[] = []
      for (const b of d.content) {
        if (b.kind === 'image') media.push(imagePart(b))
        else if (b.kind === 'document') media.push({ kind: 'notice', text: `Document attached (${b.mediaType ?? 'unknown type'})`, source: 'document' })
      }
      if (text.trim() === '' && media.length === 0) return
      s.compact = null
      const ts = isoTime(ev.time)
      if (media.length === 0) {
        const notes = hcNotes(text)
        if (notes !== null) {
          notes.forEach((note, k) => pushTurn(s, { role: 'user', ts, parts: [note] }, k === 0 ? ev.id : `${ev.id}#${k}`))
          s.open = null
          return
        }
      }
      let parts: ConversationPart[]
      if (d.origin === 'task-notification' || d.origin === 'relay') {
        parts = [{ kind: 'notice', text: cut(text.trim(), NOTICE_CHARS), source: d.origin }, ...media.filter(p => p.kind === 'image')]
      } else {
        parts = [...media, ...(text.trim() !== '' ? [{ kind: 'text' as const, text }] : [])]
        if (d.placement === 'queued' || d.origin === 'queued') parts.push({ kind: 'notice', text: 'queued while working', source: 'queued' })
        else if (d.placement === 'steering') parts.push({ kind: 'notice', text: 'sent while working', source: 'steering' })
        if (d.origin === 'scheduled') parts.push({ kind: 'notice', text: 'scheduled prompt', source: 'scheduled' })
      }
      pushTurn(s, { role: 'user', ts, parts }, ev.id)
      s.open = null
      return
    }

    case 'assistant/message': {
      const d = ev.data
      if (typeof d.model === 'string' && d.model !== '' && !d.model.startsWith('<')) s.metadata.model = d.model
      if (d.usage) {
        const used = usedTokens(d.usage)
        if (used > 0) s.metadata.context = { used, window: s.window ?? claudeWindow(s.metadata.model, used, s.metadata.context) }
      }
      const parts: ConversationPart[] = []
      const callIds: (string | null)[] = []
      let texts = 0
      let tools = false
      for (const b of d.content) {
        let p: ConversationPart | null = null
        if (b.kind === 'text' && b.text !== '') { p = { kind: 'text', text: b.text, phase: 'commentary' }; texts++ }
        else if (b.kind === 'reasoning' && (b.text !== '' || b.redacted === true)) p = { kind: 'thinking', text: b.text }
        else if (b.kind === 'tool-use') { p = toolPart(b.name, b.callId); tools = true }
        else if (b.kind === 'image') p = imagePart(b)
        if (p === null) continue
        parts.push(p)
        callIds.push(b.kind === 'tool-use' ? b.callId : null)
      }
      const at = addParts(s, ev, parts)
      at.forEach((loc, i) => { const id = callIds[i]; if (id) s.calls[`c:${id}`] = loc })
      if (texts > 0 || tools) {
        // Only the latest message of a turn can be its answer.
        if (s.last) setPhase(s, s.last.texts, 'commentary')
        s.last = { texts: at.filter(loc => partAt(s, loc)?.kind === 'text'), tools }
        if (!tools && d.stopReason !== undefined && END_REASONS.has(d.stopReason)) setPhase(s, s.last.texts, 'final_answer')
      }
      return
    }

    case 'assistant/attempt': {
      const d = ev.data
      if (d.outcome !== 'api-error' && d.outcome !== 'failed') return
      addParts(s, ev, [{ kind: 'text', text: failedText(d.detail, 'the model request failed'), failed: true }])
      return
    }

    case 'tool/call': {
      const d = ev.data
      const key = `c:${d.callId}`
      let at = s.calls[key]
      if (at === undefined) {
        const made = addParts(s, ev, [toolPart(d.name, d.callId)])[0] as PartLoc
        s.calls[key] = made
        at = made
      } else {
        touch(s, at[0])
        const turn = s.turns[at[0]]
        if (turn && at[0] === s.open) stamp(turn, ev.time)
      }
      const part = partAt(s, at)
      if (part?.kind !== 'tool') return
      const input = asRecord(d.input)
      part.name = d.name
      part.summary = toolSummary(d.name, input ?? {})
      part.input = cut(typeof d.input === 'string' ? d.input : JSON.stringify(d.input ?? {}, null, 2), TOOL_INPUT_CHARS)
      const edits = editsOf(d.name, input)
      if (edits) s.edits[key] = edits
      return
    }

    case 'tool/result': {
      const d = ev.data
      const key = `c:${d.callId}`
      let at = s.calls[key]
      if (at === undefined && s.cleared[key]) return
      if (at === undefined) {
        // A call this window never saw (before it, or written by a process the reader did not follow).
        const made = addParts(s, ev, [{ ...toolPart('tool', d.callId), summary: 'an earlier call' }])[0] as PartLoc
        s.calls[key] = made
        at = made
      } else {
        touch(s, at[0])
        const turn = s.turns[at[0]]
        if (turn && at[0] === s.open) stamp(turn, ev.time)
      }
      const part = partAt(s, at)
      if (part?.kind !== 'tool') return
      delete part.output_ref
      delete part.output_size
      trimOutput(part, textOf(d.content, ''), d.callId)
      const images: { media_type: string; ref: string }[] = []
      for (const b of d.content) if (b.kind === 'image') images.push({ media_type: b.mediaType ?? 'application/octet-stream', ref: b.ref })
      if (images.length > 0) part.images = images
      else delete part.images
      if (d.isError) part.error = true
      else delete part.error
      part.state = d.isError ? 'error' : 'ok'
      const edits = s.edits[key]
      if (edits !== undefined) {
        if (!d.isError) part.edits = edits
        delete s.edits[key]
      }
      return
    }

    case 'subagent/link': {
      const d = ev.data
      const id = d.kind === 'workflow' ? d.runId : d.agentId
      const what = `${d.kind === 'workflow' ? 'workflow' : 'subagent'}${id ? ` ${id}` : ''}${d.async === true ? ' (background)' : ''}`
      const at = d.callId !== '' ? s.calls[`c:${d.callId}`] : undefined
      const part = at ? partAt(s, at) : undefined
      if (at && part?.kind === 'tool') {
        if (part.summary.endsWith(what)) return
        part.summary = cut(`${part.summary} · ${what}`, TOOL_SUMMARY_CHARS).replace(CUT_MARK, '…')
        touch(s, at[0])
        return
      }
      const made = addParts(s, ev, [{ ...toolPart(d.kind === 'workflow' ? 'workflow' : 'subagent', d.callId || undefined), summary: what }])[0]
      if (made && d.callId !== '') s.calls[`c:${d.callId}`] = made
      return
    }

    case 'compaction/end': {
      const d = ev.data
      if (d.failed === true) { noticeTurn(s, ev, 'Compaction failed', 'compaction'); return }
      const tokens = { ...(d.preTokens !== undefined ? { tokens_before: d.preTokens } : {}), ...(d.postTokens !== undefined ? { tokens_after: d.postTokens } : {}) }
      const pending = s.compact
      const part = pending && !pending.end ? partAt(s, pending.at) : undefined
      if (pending && part?.kind === 'compact') {
        Object.assign(part, tokens)
        touch(s, pending.at[0])
        pending.end = true
        if (pending.summary) s.compact = null
        return
      }
      const index = pushTurn(s, { role: 'user', ts: isoTime(ev.time), parts: [{ kind: 'compact', text: '', ...tokens } satisfies CompactPart] }, ev.id)
      s.open = null
      s.compact = { at: [index, 0], end: true, summary: false }
      return
    }

    case 'compaction/summary': {
      const text = textOf(ev.data.content, '\n')
      const pending = s.compact
      const part = pending && !pending.summary ? partAt(s, pending.at) : undefined
      if (pending && part?.kind === 'compact') {
        part.text = text
        touch(s, pending.at[0])
        pending.summary = true
        if (pending.end) s.compact = null
        return
      }
      const index = pushTurn(s, { role: 'user', ts: isoTime(ev.time), parts: [{ kind: 'compact', text }] }, ev.id)
      s.open = null
      s.compact = { at: [index, 0], end: false, summary: true }
      return
    }

    case 'command/run': {
      const d = ev.data
      const text = textOf(d.content, '')
      if (d.kind === 'slash' && isClearEnvelope(text)) { clear(s); return }
      let command: string
      if (d.kind === 'bash') command = tagged(text, 'bash-input') ?? text
      else {
        const name = tagged(text, 'command-name')?.trim()
        const args = tagged(text, 'command-args')?.trim()
        const message = tagged(text, 'command-message')?.trim()
        command = name ? `${name}${args ? ` ${args}` : ''}` : message ? `/${message}${args ? ` ${args}` : ''}` : text
      }
      if (command.trim() === '') return
      const index = pushTurn(s, { role: 'user', ts: isoTime(ev.time), parts: [{ kind: 'shell', command: command.trim() }] }, ev.id)
      s.open = null
      s.shell = [index, 0]
      return
    }

    case 'command/done': {
      const d = ev.data
      const text = textOf(d.content, '')
      const outTag = d.kind === 'bash' ? 'bash-stdout' : 'local-command-stdout'
      const errTag = d.kind === 'bash' ? 'bash-stderr' : 'local-command-stderr'
      const stdout = tagged(text, outTag)
      const stderr = tagged(text, errTag)
      if (stdout === null && stderr === null) return // a caveat preamble, or output in a shape not known here
      const part = s.shell ? partAt(s, s.shell) : undefined
      if (s.shell && part?.kind === 'shell' && part.stdout === undefined && part.stderr === undefined) {
        const shell: ShellPart = part
        shell.stdout = cut(stdout ?? '', SHELL_OUTPUT_CHARS)
        shell.stderr = cut(stderr ?? '', SHELL_OUTPUT_CHARS)
        touch(s, s.shell[0])
        s.shell = null
        return
      }
      const said = (stdout ?? stderr ?? '').trim()
      if (d.kind === 'slash' && said !== '') noticeTurn(s, ev, cut(said, NOTICE_CHARS), 'local-command')
      return
    }

    case 'notice': {
      const d = ev.data as typeof ev.data & { text?: unknown; source?: unknown }
      const own = typeof d.text === 'string' && d.text.trim() !== '' ? d.text.trim() : null
      const text = own ?? NOTICE_LABELS[d.kind] ?? (d.level === 'warning' || d.level === 'error' ? humanize(d.kind) : null)
      if (text === null) return
      // who said it, when the reader names them (a peer session `peer:<name>`), else the notice's kind
      const source = typeof d.source === 'string' && d.source !== '' ? d.source : d.kind.replace(/_/g, '-')
      notice(s, ev, cut(text, NOTICE_CHARS), source)
      return
    }

    case 'approval/asked':
      notice(s, ev, `Approval asked${ev.data.toolName ? `: ${ev.data.toolName}` : ''}`, 'approval')
      return

    case 'approval/decided':
      notice(s, ev, `Approval: ${ev.data.outcome}`, 'approval')
      return

    case 'turn/end': {
      const d = ev.data
      const open = s.open !== null ? s.turns[s.open] : undefined
      if (d.reason === 'completed' || d.reason === 'unterminated') {
        if (s.last && !s.last.tools) setPhase(s, s.last.texts, 'final_answer')
      } else if (d.reason === 'error') {
        const lastPart = open?.parts[open.parts.length - 1]
        if (open && s.open !== null && lastPart?.kind === 'text') {
          const text: TextPart = lastPart
          text.failed = true
          delete text.phase
          touch(s, s.open)
        } else {
          addParts(s, ev, [{ kind: 'text', text: failedText(d.detail, 'the turn failed'), failed: true }])
        }
      }
      const closing = s.open !== null ? s.turns[s.open] : undefined
      if (closing && s.open !== null) { stamp(closing, ev.time); touch(s, s.open) }
      s.open = null
      s.last = null
      if (d.reason === 'interrupted') noticeTurn(s, ev, 'Stopped', 'stopped')
      else if (d.reason === 'aborted') noticeTurn(s, ev, d.detail ? `Aborted: ${d.detail}` : 'Aborted', 'turn-end')
      else if (d.reason === 'blocked') noticeTurn(s, ev, d.detail ? `Blocked: ${d.detail}` : 'Blocked', 'turn-end')
      else if (d.reason === 'max-tokens') noticeTurn(s, ev, 'Stopped at the output limit', 'turn-end')
      return
    }

    case 'settings/change':
      applySetting(s, ev.data.key, ev.data.value)
      return

    case 'session/title':
      if (ev.data.title.trim() !== '') s.title = ev.data.title
      return

    // step/start, step/end, inbox/op, context/inject, schedule/fire, compaction/start, compaction/prune,
    // tool/activity and plan/update draw nothing: the send queue, the tool parts and the status carry them.
    default:
      return
  }
}

// ---- live rows ----------------------------------------------------------------------------------------------------

function livePart(chunk: ContentBlock): ConversationPart | null {
  switch (chunk.kind) {
    case 'text': return chunk.text !== '' ? { kind: 'text', text: chunk.text, phase: 'commentary' } : null
    case 'reasoning': return chunk.text !== '' || chunk.redacted === true ? { kind: 'thinking', text: chunk.text } : null
    case 'tool-use': return toolPart(chunk.name, chunk.callId)
    case 'image': return imagePart(chunk)
    default: return null
  }
}

/**
 * The fold's turns with the live rows drawn over the tail: into a copy of the open assistant turn when it is the last
 * turn, else into a new assistant turn. `from` is the index of the first turn the rows changed (the turn count when
 * they changed none). The fold state is not modified; unchanged turns are shared, not copied.
 */
export function overlayLive(s: FoldState, live: readonly LiveChunkEvent[]): { turns: ConversationTurn[]; anchors: string[]; from: number } {
  let turns = s.turns
  let anchors = s.anchors
  let target: ConversationTurn | null = null
  let from = s.turns.length
  for (const c of live) {
    const part = livePart(c.data.chunk)
    if (part === null) continue
    if (target === null) {
      turns = s.turns.slice()
      anchors = s.anchors.slice()
      const last = s.turns.length - 1
      const open = s.open !== null && s.open === last ? s.turns[last] : undefined
      if (open) {
        target = { ...open, parts: open.parts.slice() }
        turns[last] = target
        from = last
      } else {
        target = { role: 'assistant', ts: isoTime(c.time), parts: [] }
        turns.push(target)
        anchors.push(`live:${c.data.attemptId}`)
      }
    }
    target.parts.push(part)
    stamp(target, c.time)
  }
  return { turns, anchors, from }
}

// ---- batch --------------------------------------------------------------------------------------------------------

/** The projection of a journal window's entries: durable events folded in order, then live rows overlaid. */
export function projectEntries(entries: readonly JournalEntry[]): Projection {
  const s = emptyFold()
  const live: LiveChunkEvent[] = []
  for (const e of entries) {
    if (e.type === 'event') foldEvent(s, e.event)
    else live.push(e.event)
  }
  const { turns, anchors } = overlayLive(s, live)
  return { turns, anchors, metadata: s.metadata, title: s.title, clears: s.clears }
}

/** The cards of a journal window's entries (plan P3 C1 step 1). */
export function entriesToTurns(entries: readonly JournalEntry[]): ConversationTurn[] {
  return projectEntries(entries).turns
}

/** A detail that already names an error before its first colon ("API Error: 529 …", "rate_limit_error: …"). */
const NAMES_ERROR = /^[^:\n]{0,40}error\s*:/i

/**
 * The text of a failed request or turn: "Error: " and the recorded error, or the recorded error as it is when it
 * already names one (Claude Code records "API Error: …"; Y14, Y19 showed "Error: API Error: …").
 */
export function failedText(detail: string | undefined, fallback: string): string {
  const text = detail ?? fallback
  return NAMES_ERROR.test(text) ? text : `Error: ${text}`
}
