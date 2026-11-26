// The answer Claude Code is drawing on its screen now, for the chat page's live preview (N3 spike). Claude Code writes
// a text block to its transcript only when the block ends (L1, 2.1.331), so while a long answer streams the transcript
// holds nothing of it; the screen does. This reads hc's `terminal.read` text (lines 0: the visible screen, never the
// history) and returns the newest assistant text block of the running turn, or null.
//
// The screen of Claude Code 2.1.33x, as measured (overnight receipts/e2e-claude-0317.txt), top to bottom:
//   ❯ <the prompt>                    a prompt; its wrapped lines are indented by two spaces
//   ⏺ <text>                          an assistant block: text, or a tool call `⏺ Bash(cmd)` with `  ⎿  output` under it
//   ✽ Flambéing… (esc to interrupt)   the spinner, column 0, with an ellipsis; a tip may hang under it
//                      ◐ medium · /effort   a right-aligned hint
//   ──────────                        the input box: a rule, `❯ <draft>`, a rule
//     ⏵⏵ auto mode on · esc to interrupt   the footer
// fake-claude draws `> <prompt>` and `● <text>` in the same places, and is read by the same rules.
//
// A preview only: the text is never typed anywhere, never stored and never turned into a turn. It is plain text (the
// page shows it with textContent), the screen's own wrapping kept.

/** At most this many characters of the block, its end kept (TOOL_OUTPUT_CHARS of the chat API). */
export const SCREEN_ANSWER_MAX = 4_000

const RULE = /^\s*─{20,}\s*$/
const PROMPT = /^[❯>](?: |$)/
const ANSWER = /^[⏺●] /
/** `⏺ Bash(…)`, `⏺ orchestrator - orchestrator_report (MCP)(…)`, `⏺ Update(src/x.ts)`. */
const TOOL_CALL = /^[⏺●] [A-Za-z_][\w.:-]*(?: - [\w.:-]+)?(?: \(MCP\))?\(/
/** A folded group of tool calls (`⏺ Read 1 file (ctrl+o to expand)`). */
const FOLDED = /\(ctrl\+o to expand\)\s*$/
const TOOL_OUTPUT = /^\s*⎿/
/** A diff's line-number gutter (`      12 + DB_PASS=…`), as an Update tool's output draws it. */
const DIFF_GUTTER = /^\s+\d+ [+-] /
/** A shared line this long (trimmed) at least ties a headless block to the preview showing. */
const SHARED_MIN = 4
/** A right-aligned hint (`◐ medium · /effort`) sits far from the left edge. */
const RIGHT_ALIGNED = /^\s{20,}\S/

interface Block {
  /** `headless`: indented lines at the top of the screen whose head line has scrolled off. */
  kind: 'prompt' | 'answer' | 'other' | 'headless'
  lines: string[]
}

export interface ScreenAnswerOptions {
  /**
   * The preview showing now (this reader's previous answer), if any. Indented lines at the top of the screen, whose `⏺`
   * head has scrolled off (an answer taller than the screen), are read as the rest of that answer only when they share
   * a full line with it and hold no tool output (a `⎿` line, a fold line, a diff gutter). Without it they are not
   * read: they could as well be the end of a long prompt, or a tool's output taller than the screen (FXR: review
   * finding 2, a diff's `DB_PASS=…` line read as the answer).
   */
  previous?: string | null
}

/** The visible screen cut above the input box: the box's top rule and everything under it go. */
function aboveInputBox(lines: string[]): string[] {
  let bottom = -1
  for (let i = lines.length - 1; i >= 0; i--) {
    if (RULE.test(lines[i]!)) {
      bottom = i
      break
    }
  }
  if (bottom === -1) return lines
  // the box's top rule is the rule just above the bottom one, a few rows up (the draft can wrap)
  for (let i = bottom - 1; i >= 0 && i >= bottom - 12; i--) {
    if (RULE.test(lines[i]!)) return lines.slice(0, i)
  }
  return lines.slice(0, bottom)
}

function blocksOf(lines: string[]): Block[] {
  const blocks: Block[] = []
  for (const line of lines) {
    if (line.trim() === '' || /^\s/.test(line) || RIGHT_ALIGNED.test(line)) {
      if (RIGHT_ALIGNED.test(line)) continue
      const open = blocks.at(-1)
      if (open) open.lines.push(line)
      else if (line.trim() !== '') blocks.push({ kind: 'headless', lines: [line] })
      continue
    }
    const kind = PROMPT.test(line) ? 'prompt' : ANSWER.test(line) ? 'answer' : 'other'
    blocks.push({ kind, lines: [line] })
  }
  return blocks
}

function isText(block: Block): boolean {
  const first = block.lines[0]!
  if (TOOL_CALL.test(first) || FOLDED.test(first)) return false
  return !block.lines.some((line) => TOOL_OUTPUT.test(line))
}

/** A headless block goes on from `previous`: no tool output in it, and one full line of it is one of previous's. */
function continues(block: Block, previous: string | null | undefined): boolean {
  if (!previous) return false
  if (block.lines.some((line) => TOOL_OUTPUT.test(line) || FOLDED.test(line) || DIFF_GUTTER.test(line))) return false
  const before = new Set(previous.split('\n').map((line) => line.trim()).filter((line) => line.length >= SHARED_MIN))
  return textOf(block).split('\n').some((line) => before.has(line.trim()))
}

function textOf(block: Block): string {
  const [first, ...rest] = block.lines
  const head = block.kind === 'headless' ? (first!.startsWith('  ') ? first!.slice(2) : first!.trimStart()) : first!.slice(2)
  const body = [head, ...rest.map((line) => (line.startsWith('  ') ? line.slice(2) : line.trimStart()))]
  while (body.length > 0 && body.at(-1)!.trim() === '') body.pop()
  return body.map((line) => line.trimEnd()).join('\n')
}

/**
 * The newest assistant block after the last prompt on the screen, when it is text; else null (a tool call came after
 * it, so the text block has ended; the screen shows a dialog; the turn has drawn nothing yet). An answer taller than
 * the screen has lost its head line: it is read only as the rest of the `previous` preview (N3 run 2: haiku's list scrolled its `⏺` line
 * off the 40-row screen at line 34, and the preview went blank for 16 s until the turn landed).
 */
export function claudeScreenAnswer(screen: string, opts: ScreenAnswerOptions = {}): string | null {
  const lines = screen.replace(/\r/g, '').split('\n').map((line) => line.trimEnd())
  const blocks = blocksOf(aboveInputBox(lines))
  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = blocks[i]!
    if (block.kind === 'prompt') return null
    if (block.kind === 'headless' && !continues(block, opts.previous)) return null
    if (block.kind !== 'answer' && block.kind !== 'headless') continue
    if (!isText(block)) return null
    const text = textOf(block)
    if (text.trim() === '') return null
    return text.length > SCREEN_ANSWER_MAX ? text.slice(text.length - SCREEN_ANSWER_MAX) : text
  }
  return null
}
