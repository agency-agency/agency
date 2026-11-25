// Derived from devswha/ovis@741a7f1d (MIT), server/codex.ts
// Changed: the pure rollout rules only (contextOnly, questionReply, the image envelope test from contentText,
// codexCallFailed, codexTurnEnd), restated without Bun and exported for the decoder and the chat service.

type RecordValue = Record<string, unknown>
const record = (value: unknown): RecordValue => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : {}
const string = (value: unknown): string => typeof value === 'string' ? value : ''

/** Model context Codex sends as a user message (AGENTS.md instructions, environment, permissions, turn notes): no prompt. */
export function contextOnly(text: string): boolean {
  const value = text.trim()
  return (/^# AGENTS\.md instructions(?: for [^\r\n]+)?\r?\n\s*<INSTRUCTIONS>[\s\S]*<\/INSTRUCTIONS>(?:\s*<environment_context>[\s\S]*<\/environment_context>)?$/.test(value))
    || /^<(environment_context|permissions instructions|turn_aborted|subagent_notification)>[\s\S]*<\/\1>$/.test(value)
}

/**
 * An answer to Codex's queued questions (request_user_input_async) reaches the model as
 * a user message: a JSON list of {answer, question, questionItemId} inside
 * `<send_user_message_question_reply>`. Returns the answers, one per line, or null for any other text.
 */
export function questionReply(text: string): string | null {
  const match = text.trim().match(/^<send_user_message_question_reply>\s*([\s\S]*?)\s*<\/send_user_message_question_reply>$/)
  if (!match) return null
  try {
    const items: unknown = JSON.parse(match[1]!)
    if (!Array.isArray(items)) return null
    const answers = items.map((item) => string(record(item).answer).trim()).filter(Boolean)
    return answers.length > 0 ? answers.join('\n') : null
  } catch {
    return null
  }
}

/** The text and image part types of both lanes (response items say input_*, completed UserMessage items say text/image). */
const TEXT_PARTS = ['input_text', 'text', 'Text']
const IMAGE_PARTS = ['input_image', 'local_image', 'image', 'Image', 'LocalImage']

/**
 * Codex frames a pasted image in a user message with text parts `<image name=[Image #1] path="...">` before it and
 * `</image>` after it. They are no words of the prompt. (Ovis tests the response lane's input_* parts; the item lane's
 * text/image parts are taken the same way here.)
 */
export function imageEnvelope(parts: readonly unknown[], index: number): boolean {
  const part = record(parts[index])
  if (!TEXT_PARTS.includes(string(part.type))) return false
  const text = string(part.text)
  const previousType = string(record(parts[index - 1]).type)
  const nextType = string(record(parts[index + 1]).type)
  return (/^<image name=\[Image #\d+\](?: path="[^"\r\n]+")?>$/.test(text) && IMAGE_PARTS.includes(nextType))
    || (text === '</image>' && IMAGE_PARTS.includes(previousType))
}

/**
 * Whether a Codex tool output says the call failed. Codex records no flag: its command
 * runner writes the exit code into the output, and a script or patch its own verdict. A
 * script that completed is judged as a whole, however its commands went.
 */
export function codexCallFailed(output: string): boolean {
  const head = output.slice(0, 2000)
  if (/^Script completed\b/m.test(head)) return false
  if (/^Script failed\b/m.test(head) || /apply_patch verification failed/.test(head)) return true
  const code = /^(?:Process exited with code|Exit code:) (\d+)$/m.exec(head) ?? /"exit_code":\s*(\d+)/.exec(head)
  return code !== null && code[1] !== '0'
}

export type CodexTurnEnd = 'failed' | 'answered' | 'running' | null

/**
 * How a rollout's last turn stands: `failed` when Codex recorded an error on its end (task_complete), `running` when a
 * turn began after the last end (task_started: a retry whose end is not written yet). An end that names another turn
 * than the one begun last (a sub-agent's) is not this turn's.
 */
export function codexTurnEnd(rollout: string): CodexTurnEnd {
  let end: CodexTurnEnd = null
  let active: string | undefined
  for (const line of rollout.split('\n')) {
    if (!line.includes('"task_started"') && !line.includes('"task_complete"') && !line.includes('"turn_complete"') && !line.includes('"turn_aborted"')) continue
    try {
      const entry = JSON.parse(line) as { type?: unknown; payload?: Record<string, unknown> }
      const type = entry.payload?.['type']
      if (entry.type !== 'event_msg') continue
      const turn = string(entry.payload?.['turn_id']) || undefined
      if (type === 'task_started') { active = turn; end = 'running'; continue }
      if (type !== 'task_complete' && type !== 'turn_complete' && type !== 'turn_aborted') continue
      const root = string(entry.payload?.['root_turn_id']) || undefined
      if (!ownEnd(active, turn, root)) continue
      end = type === 'task_complete' && string(record(entry.payload?.['error']).message) !== '' ? 'failed' : 'answered'
    } catch { /* a partial line */ }
  }
  return end
}

/**
 * Whether a turn end (its turn_id and root_turn_id) belongs to the turn begun last (`active`): with an active turn the
 * ids must agree; without one (the read began inside a turn), an end naming a root other than itself is a sub-agent's.
 */
export function ownEnd(active: string | undefined, turn: string | undefined, root: string | undefined): boolean {
  return active !== undefined ? turn === undefined || turn === active : turn === undefined || root === undefined || turn === root
}
