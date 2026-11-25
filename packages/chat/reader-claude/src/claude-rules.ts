// Derived from devswha/ovis@741a7f1d (MIT), server/claude-transcript.ts
// Port: only the record rules the journal decoder needs (stop mark, bash and local-command envelopes, terminal
// control stripping, pastes, notice cap, task notifications, claudeTurnEnd). The card building, the senpi/omo
// branches, Code Mode and subagent tracking were left out (resolution 11: the spike decoder is the skeleton).

/**
 * Claude Code's mark of a stop (Esc), which it records in the person's seat: "for tool use" after the call it
 * refused, plainly when it stopped an answer. Nobody typed it, and it starts no turn.
 */
export function claudeStopMark(text: string): boolean {
  return /^\[Request interrupted by user( for tool use)?\]$/.test(text.trim())
}

/**
 * Whether a user record is Claude Code's own stop mark, never a typed prompt: Claude Code records stops without
 * `origin` or `permissionMode`, as one text block (never a raw string prompt, a queued command, approval feedback
 * beside a tool_result, or a prompt of several blocks).
 */
export function isClaudeStopEntry(entry: Record<string, unknown>, content: unknown): boolean {
  if ('origin' in entry || 'permissionMode' in entry) return false
  if (!Array.isArray(content) || content.length !== 1) return false
  const only = content[0] as { type?: unknown; text?: unknown } | null
  return typeof only === 'object' && only !== null && only.type === 'text' && typeof only.text === 'string'
    && claudeStopMark(only.text)
}

/** Whether a record is Claude Code's own (no `origin`, no `permissionMode`): a typed prompt carries one of them. */
export function ownRecord(entry: Record<string, unknown>): boolean {
  return !('origin' in entry) && !('permissionMode' in entry)
}

export interface Streams { stdout: string; stderr: string }

/** Lines one notice may carry before it is cut, as Ovis caps a local command's answer. */
export const NOTICE_MAX_CHARS = 4000

export function capNotice(text: string): string {
  return text.length > NOTICE_MAX_CHARS ? `${text.slice(0, NOTICE_MAX_CHARS)}…` : text
}

/**
 * The text of terminal output without its escape codes (colours, links, cursor moves, charset switches) and other
 * controls, in one pass: a sequence cut off by the end swallows the rest, and malformed input never rescans.
 */
export function stripTerminalControls(input: string): string {
  let out = ''
  let i = 0
  while (i < input.length) {
    const code = input.charCodeAt(i)
    if (code !== 0x1b) {
      if (code === 0x09 || code === 0x0a || (code >= 0x20 && code !== 0x7f)) out += input[i]
      i++
      continue
    }
    const kind = input[i + 1]
    if (kind === ']' || kind === 'P' || kind === 'X' || kind === '^' || kind === '_') {
      // a string (OSC, DCS, SOS, PM, APC) ends at BEL or ST; another ESC ends it too
      i += 2
      while (i < input.length && input.charCodeAt(i) !== 0x07 && input.charCodeAt(i) !== 0x1b) i++
      if (input.charCodeAt(i) === 0x07) i++
      else if (input[i + 1] === '\\') i += 2
    } else if (kind === '[') {
      // CSI: parameters, intermediates, one final byte
      i += 2
      while (i < input.length && input.charCodeAt(i) >= 0x30 && input.charCodeAt(i) <= 0x3f) i++
      while (i < input.length && input.charCodeAt(i) >= 0x20 && input.charCodeAt(i) <= 0x2f) i++
      if (i < input.length && input.charCodeAt(i) >= 0x40 && input.charCodeAt(i) <= 0x7e) i++
    } else {
      // ESC, intermediates (as in ESC ( B), then one final byte
      i++
      while (i < input.length && input.charCodeAt(i) >= 0x20 && input.charCodeAt(i) <= 0x2f) i++
      if (i < input.length && input.charCodeAt(i) >= 0x30 && input.charCodeAt(i) <= 0x7e) i++
    }
  }
  return out
}

/** Bash mode's output record: `<bash-stdout>…</bash-stdout><bash-stderr>…</bash-stderr>`, or one stream alone. */
export function bashStreams(content: string): Streams | null {
  const envelope = content.trim()
  if (envelope.startsWith('<bash-stdout>') && envelope.endsWith('</bash-stderr>')) {
    const inner = envelope.slice('<bash-stdout>'.length, -'</bash-stderr>'.length)
    const candidates = [...inner.matchAll(/<\/bash-stdout>\s*<bash-stderr>/g)]
    const first = candidates[0]
    if (first === undefined) return null
    if (candidates.length === 1) {
      return {
        stdout: stripTerminalControls(inner.slice(0, first.index)).trimEnd(),
        stderr: stripTerminalControls(inner.slice(first.index + first[0].length)).trimEnd(),
      }
    }
    return { stdout: stripTerminalControls(inner), stderr: '' }
  }
  // Older records can carry a single stream, but not reordered or partial envelopes.
  const single = /^<bash-(stdout|stderr)>([\s\S]*)<\/bash-\1>$/.exec(envelope)
  const stream = single?.[1]
  const text = single?.[2]
  if (text === undefined) return null
  const clean = stripTerminalControls(text).trimEnd()
  return stream === 'stdout' ? { stdout: clean, stderr: '' } : stream === 'stderr' ? { stdout: '', stderr: clean } : null
}

const BASH_INPUT = /^\s*<bash-input>([\s\S]*)<\/bash-input>\s*$/

/** The command of a bash-mode input record (`<bash-input>ls</bash-input>`), or null. */
export function bashInput(content: string): string | null {
  return BASH_INPUT.exec(content)?.[1] ?? null
}

/**
 * A slash command's printed answer: the whole record is the output, one stream after another (a tag quoted inside
 * an echo's arguments is not an answer). Null when the record is not such an envelope.
 */
export function localCommandStreams(content: unknown): Streams | null {
  if (typeof content !== 'string') return null
  const tag = 'local-command'
  const out: Streams = { stdout: '', stderr: '' }
  let at = 0
  let any = false
  for (;;) {
    while (at < content.length && /\s/.test(content[at] as string)) at++
    if (at === content.length) break
    const stream = content.startsWith(`<${tag}-stdout>`, at) ? 'stdout' : content.startsWith(`<${tag}-stderr>`, at) ? 'stderr' : null
    if (stream === null) return null
    const start = at + `<${tag}-${stream}>`.length
    // a closing tag the output prints itself ends nothing: the stream's own one is at the end or before the next
    const close = `</${tag}-${stream}>`
    let end = content.indexOf(close, start)
    let next = 0
    while (end !== -1) {
      next = end + close.length
      while (next < content.length && /\s/.test(content[next] as string)) next++
      if (next === content.length || content.startsWith(`<${tag}-stdout>`, next) || content.startsWith(`<${tag}-stderr>`, next)) break
      end = content.indexOf(close, end + close.length)
    }
    if (end === -1) return null
    const text = stripTerminalControls(content.slice(start, end))
    out[stream] = out[stream].length > 0 ? `${out[stream]}\n${text}` : text
    any = true
    at = next
  }
  return any ? out : null
}

/** A local command's answer as one notice: its non-empty streams, trimmed and joined, capped. */
export function localCommandOutput(content: unknown): string {
  const s = localCommandStreams(content)
  if (s === null) return ''
  return capNotice([s.stdout, s.stderr].map(t => t.trim()).filter(t => t.length > 0).join('\n'))
}

/**
 * Claude Code wraps a long paste in `<pasted_content id="…">` tags so the model can tell it from typed text; its
 * own TUI shows only the text, and so does the chat.
 */
export function unwrapPastes(text: string): string {
  let changed = false
  const visible = text.replace(/<pasted_content id="([^"\r\n]+)">\r?\n([\s\S]*?)\r?\n<\/pasted_content id="([^"\r\n]+)">/g,
    (whole: string, opening: string, body: string, closing: string) => {
      if (opening !== closing || opening.length > 64 || !/^[\w-]+$/.test(opening)) return whole
      changed = true
      return body
    })
  return changed ? visible.replace(/^\n+|\n+$/g, '') : text
}

/** A background task's `<task-notification>` envelope: what the chat says of it, or null when it is none. */
export function taskNotification(text: string): { taskId?: string; status?: string; summary?: string } | null {
  const t = text.trim()
  if (!t.startsWith('<task-notification>')) return null
  const field = (name: string): string | undefined => {
    const m = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(t)
    const v = m?.[1]?.trim()
    return v ? v : undefined
  }
  const taskId = field('task-id')
  const status = field('status')
  const summary = field('summary')
  return { ...(taskId ? { taskId } : {}), ...(status ? { status } : {}), ...(summary ? { summary } : {}) }
}

/** The notice text of a task notification: its summary, else its status. */
export function taskNoticeText(n: { status?: string; summary?: string }): string {
  return capNotice(n.summary ?? (n.status ? `Background task ${n.status}` : 'Background task update'))
}

export type ClaudeTurnEnd = 'failed' | 'answered' | 'running' | null

const LOCAL_LINE_RE = /^<(?:local-command-(?:stdout|stderr|caveat)|bash-(?:input|stdout|stderr))>/

/** A user record Claude Code wrote of its own: bash mode's lines only when they carry no origin and no mode. */
function localLine(entry: Record<string, unknown>, content: unknown): boolean {
  return typeof content === 'string' && LOCAL_LINE_RE.test(content)
    && (content.startsWith('<local-command-') || ownRecord(entry))
}

/**
 * How a Claude transcript's last turn stands, by the last record of the session's own that tells it: `failed` when
 * that is the answer Claude Code wrote for a request the API refused (`isApiErrorMessage`), `answered` when it is an
 * answer, `running` when it is a prompt (a queued prompt taken in included), a tool's result or a tool call.
 * Subagent rows, meta rows, compaction summaries, local command output and Code Mode's virtual calls tell nothing.
 */
export function claudeTurnEnd(text: string): ClaudeTurnEnd {
  let end: ClaudeTurnEnd = null
  for (const line of text.split('\n')) {
    if (!line.includes('"assistant"') && !line.includes('"user"') && !line.includes('"queued_command"')) continue
    let entry: Record<string, any> | null
    try { entry = JSON.parse(line) } catch { continue }
    if (entry === null || typeof entry !== 'object') continue
    const step = turnEndStep(entry)
    if (step !== undefined) end = step
  }
  return end
}

/** One record's effect on claudeTurnEnd: a new state, or undefined when the record tells nothing. */
export function turnEndStep(entry: Record<string, any>): ClaudeTurnEnd | undefined {
  if (entry.isSidechain === true || entry.isMeta === true || entry.isCompactSummary === true || entry.isVirtual === true) return undefined
  const content = entry.message?.content
  if (entry.type === 'assistant') {
    if (entry.isApiErrorMessage === true) return 'failed'
    const calling = entry.message?.stop_reason === 'tool_use'
      || (Array.isArray(content) && content.some((b: unknown) => typeof b === 'object' && b !== null && (b as { type?: unknown }).type === 'tool_use'))
    return calling ? 'running' : 'answered'
  }
  if (entry.type === 'user' && !localLine(entry, content)) return 'running'
  if (entry.type === 'attachment' && entry.attachment?.type === 'queued_command' && entry.attachment.commandMode === 'prompt') return 'running'
  return undefined
}
