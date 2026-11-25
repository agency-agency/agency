// Derived from devswha/ovis@741a7f1d (MIT), server/core/composer.ts
// closeMention and closeBackslash verbatim; prepareText ports pendingText (with withoutTrailingBreaks and the message
// control set from shared/launch-rules.ts) to a result value; the limits are composer.ts's and composer-framing.test's.
import type { HarnessId } from '@factory-floor/chat-model/reader'
import { CHAT_MESSAGE_MAX } from '@factory-floor/chat-model/api'
import { textKey } from '@factory-floor/chat-model/decoder-base'

export { CHAT_MESSAGE_MAX }

/**
 * The longest line a terminal's input line types raw; a longer one goes to the worker as a prompt (terminal.send).
 * Typed raw, a line reaches the program in pty-sized reads, and Claude Code took each full one for a paste of its own
 * and dropped it before the Enter came: only the tail was sent (Ovis #1174). 200 characters (at most 600 bytes) stays
 * well under the smallest read seen, 1,022 bytes.
 */
export const TYPED_LINE_MAX = 200

/** The most characters a typed submit may carry (Ovis MAX_TYPED_SUBMIT_CHARS). */
export const TYPED_LINE_HARD_MAX = 32_768

/** The reason a message is refused before anything is sent: empty, longer than CHAT_MESSAGE_MAX, or control bytes. */
export const PROMPT_REFUSED = 'prompt_refused'

/** Terminal control characters a message may not carry; TAB and LF are text, CR is read as LF first. */
const MESSAGE_CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u

/**
 * A message without the line breaks it ends in, read from its end. As a pattern (`/[\r\n]+$/`) this starts over at
 * every line break of a run that does not end the text, which costs the run's length squared: 40,000 line breaks
 * before one letter took 1.4 s in Ovis, before any length was checked.
 */
export function withoutTrailingBreaks(text: string): string {
  let end = text.length
  while (end > 0 && (text[end - 1] === '\n' || text[end - 1] === '\r')) end--
  return end === text.length ? text : text.slice(0, end)
}

/**
 * A message whose last word is an `@file` mention leaves the agent's file suggestions open over it, and the Enter
 * after the paste takes the suggestion instead of sending: the message stays in the input box (Claude Code 2.1.295,
 * Ovis #404). A space after the mention closes them first; a payload already in bracketed-paste markers gets it
 * inside them.
 */
export const closeMention = (text: string): string => {
  const open = text.startsWith('\u001b[200~') ? '\u001b[200~' : ''
  const close = open && text.endsWith('\u001b[201~') ? '\u001b[201~' : ''
  const body = text.slice(open.length, text.length - close.length)
  return /(?:^|\s)@\S+$/.test(body) ? `${open}${body} ${close}` : text
}

/**
 * Claude Code reads `\` + Enter as a new line, so the Enter after a message whose last character is a backslash adds
 * a line instead of sending: the message stays in the input box (Claude Code 2.1.312, Ovis #2277). Pi's editor does
 * the same (pi-tui 1.5.2). A space after it lets the Enter send, and both record the message without the space.
 * A framed payload gets the space inside its closing paste marker.
 */
export const closeBackslash = (agent: string | null | undefined, text: string): string =>
  agent === 'claude' || agent === 'pi' ? text.replace(/\\(\u001b\[201~)?$/, '\\ $1') : text

/** Why prepareText refused a message (for logs and tests; the item's reason is always PROMPT_REFUSED). */
export type RefusedWhy = 'empty' | 'too_long' | 'control'

export type Prepared =
  | {
      ok: true
      /** The message as written: trailing line breaks dropped, CRLF and a lone CR read as LF. Shown in the page. */
      text: string
      /** What goes to terminal.send: `text` with the harness's closing space, if it needs one. */
      payload: string
      /** textKey(text): the same function the readers use for a user message (chat-model decoder-base). */
      key: string
    }
  | { ok: false; reason: typeof PROMPT_REFUSED; why: RefusedWhy }

/**
 * A chat message made ready for terminal.send. hc brackets the paste itself, so the text carries no paste markers;
 * a message with an ESC or another control byte is refused, which also keeps it from ending hc's paste early.
 */
export function prepareText(text: string, harness?: HarnessId | null): Prepared {
  const written = withoutTrailingBreaks(String(text))
  // the replace runs only on a text that can still fit once read; a longer one is refused on its length
  const normalized = written.length > 2 * CHAT_MESSAGE_MAX ? written : written.replace(/\r\n?/g, '\n')
  if (normalized.length > CHAT_MESSAGE_MAX) return { ok: false, reason: PROMPT_REFUSED, why: 'too_long' }
  if (!normalized.trim()) return { ok: false, reason: PROMPT_REFUSED, why: 'empty' }
  if (MESSAGE_CONTROLS.test(normalized)) return { ok: false, reason: PROMPT_REFUSED, why: 'control' }
  const payload = closeMention(closeBackslash(harness, normalized))
  return { ok: true, text: normalized, payload, key: textKey(normalized) }
}

/**
 * How a line from a terminal's own input line would go: typed raw only when it is one line of at most TYPED_LINE_MAX
 * characters, as a prompt (terminal.send) when longer, refused above TYPED_LINE_HARD_MAX. Chat messages always go as
 * a prompt; this is the rule for a future typed path, never terminal.keys for a prompt.
 */
export function typedLineRoute(line: string): 'typed' | 'prompt' | 'refused' {
  if (line.length > TYPED_LINE_HARD_MAX) return 'refused'
  return line.includes('\n') || line.includes('\r') || line.length > TYPED_LINE_MAX ? 'prompt' : 'typed'
}
