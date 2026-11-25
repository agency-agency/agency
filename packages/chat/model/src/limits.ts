// The projection's own bounds (C1). The limits every chat package shares (CHAT_MESSAGE_MAX, TOOL_OUTPUT_CHARS,
// TRANSCRIPT_WINDOW_BYTES, PAGE_PROMPTS, MAX_TURNS) live in api.ts; these only bound what project.ts copies from a
// journal event into a card, so that one huge record cannot make a card, a page or an SSE frame huge.

/** A tool part's `input` (the call's arguments as indented JSON). */
export const TOOL_INPUT_CHARS = 16_000
/** One side (`before` or `after`) of an `edits` entry of an Edit, MultiEdit or Write call. */
export const EDIT_TEXT_CHARS = 16_000
/** A notice's text: Ovis's LOCAL_COMMAND_MAX_CHARS (claude-transcript.ts). */
export const NOTICE_CHARS = 4_000
/** A shell part's stdout and stderr. */
export const SHELL_OUTPUT_CHARS = 4_000
/** A tool summary after a subagent or workflow link was added to it (toolSummary itself cuts at 120). */
export const TOOL_SUMMARY_CHARS = 160

/** The mark a cut text ends with, as Ovis's trimOutput writes it. */
export const CUT_MARK = '\n… trimmed'

/** `text` unchanged when it fits in `max` characters, else its first `max` characters and CUT_MARK. */
export function cut(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}${CUT_MARK}`
}
