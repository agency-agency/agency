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

// ---- FXB: a dialog on the screen (defect B, waves/S6.md)
//
// Claude Code draws a permission dialog (`Do you want to proceed?` over `❯ 1. Yes`, `2. …`, `3. No …`) or a question
// dialog (numbered choices, `Enter to select · … · Esc to cancel`) in place of its input box, before hc's OSC 7501 word
// says `blocked`; an Enter typed then answers the dialog's default. The send queue reads the screen once just before it
// types and refuses when this sees one. Checked against one real 2.1.331 Bash permission dialog and one idle screen
// (send's test/fixtures/real-*-2.1.331.txt); the other shapes are Claude Code's dialog texts as known, plus
// fake-claude's `Do you want to proceed? (y/n)`. Unknown dialog wording is not seen.

/** How many rows above the screen's last non-blank row a dialog is looked for. */
export const DIALOG_ROWS = 30

/** The dialog's question: `Do you want to proceed?`, `Do you want to make this edit to x.ts?`, `Would you like to…?`. */
const DIALOG_ASK = /^(?:Do you want\b|Do you trust\b|Would you like\b)[^?]*\?/
/**
 * The numbered choice under the dialog's cursor: `❯ 1. Yes` (its other choices, `  2. Yes, and don't ask again …`,
 * have no mark). Every real Claude dialog draws it (receipts/FXB/real-dialog-053758.txt); a bare `1. …` list does not
 * make a dialog, since an answer can end with a question over one (review-FX-landed finding 1).
 */
const DIALOG_CURSOR = /^[❯›>]\s*\d+\.\s+\S/
/** A picker's key hint: `Enter to select · ↑/↓ to navigate · Esc to cancel`. */
const DIALOG_HINT = /\bEnter to (?:select|confirm|submit)\b|\bEsc to (?:cancel|exit)\b/i
/** fake-claude's dialog line. */
const DIALOG_YN = /\?\s*\((?:y\/n|Y\/n|y\/N)\)\s*$/

/** A row without the dialog's frame: a leading `│ ` and a trailing ` │` go. */
const unframed = (line: string): string => line.replace(/^\s*[│┃|]\s?/, '').replace(/\s*[│┃|]\s*$/, '').trim()

/** The row of the input box's bottom rule when a box (rule, `❯` prompt rows, rule) is drawn; else -1. */
function inputBoxBottom(lines: string[]): number {
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!RULE.test(lines[i]!)) continue
    for (let j = i - 1; j >= 0 && j >= i - 12; j--) {
      if (!RULE.test(lines[j]!)) continue
      // a dialog framed by rules has `❯ 1. Yes` where a box has its prompt: its question or key hint tells them apart
      const inside = lines.slice(j + 1, i)
      if (inside.some((line) => DIALOG_ASK.test(unframed(line)) || DIALOG_HINT.test(line))) return -1
      return inside.some((line) => PROMPT.test(line)) ? i : -1
    }
    return -1
  }
  return -1
}

/**
 * Whether the visible screen shows a Claude Code dialog that a typed Enter would answer. Claude hides its input box
 * while it asks, so a dialog is looked for only under the last input box drawn (the footer), or in the bottom
 * DIALOG_ROWS rows when no box is drawn. A question in an answer above the box is never a dialog.
 */
export function claudeScreenDialog(screen: string): boolean {
  const all = screen.replace(/\r/g, '').split('\n').map((line) => line.trimEnd())
  let end = all.length
  while (end > 0 && all[end - 1]!.trim() === '') end--
  const tail = all.slice(Math.max(0, end - DIALOG_ROWS), end)
  const box = inputBoxBottom(tail)
  const rows = (box === -1 ? tail : tail.slice(box + 1)).map(unframed)
  // a dialog stands at the bottom: an answer, a tool output or a bare prompt drawn under it means it was answered (the
  // e2e run: fake-claude leaves its answered `(y/n)` line on the screen, above the tool output and `> `)
  const answeredAfter = (i: number) => rows.slice(i + 1).some((row) =>
    ANSWER.test(row) || TOOL_OUTPUT.test(row) || (PROMPT.test(row) && !DIALOG_CURSOR.test(row)))
  // the question needs the cursor on a choice under it (or fake-claude's `(y/n)`): a bare numbered list under a
  // question is an answer's, when no `❯` prompt row is drawn after it (the box in bash mode, no box, a wrapped draft)
  const ask = rows.findLastIndex((row) => DIALOG_ASK.test(row))
  if (ask !== -1 && !answeredAfter(ask)
    && (DIALOG_YN.test(rows[ask]!) || rows.slice(ask + 1).some((row) => DIALOG_CURSOR.test(row)))) return true
  const cursor = rows.findLastIndex((row) => DIALOG_CURSOR.test(row))
  return cursor !== -1 && !answeredAfter(cursor) && rows.some((row) => DIALOG_HINT.test(row))
}
