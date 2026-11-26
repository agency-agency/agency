import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { claudeReader, claudeScreenAnswer, SCREEN_ANSWER_MAX } from '../src/index.ts'

const fixture = (name: string): string => readFileSync(new URL(`./screens/${name}`, import.meta.url), 'utf8')

const RULE = '─'.repeat(120)
const FOOTER = '  ⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt · ← for agents'
const HINT = `${' '.repeat(100)}◐ medium · /effort`

/** A Claude Code 2.1.33x screen: the conversation, then the spinner, the hint, the input box and the footer. */
function claude(conversation: string[], spinner = '✽ Flambéing… (esc to interrupt · 3s · ↓ 120 tokens)'): string {
  return [...conversation, spinner, HINT, RULE, '❯ ', RULE, FOOTER].join('\n')
}

describe('claudeScreenAnswer (N3)', () => {
  it('the measured 2.1.331 screen of a working turn that has drawn no text yet answers null', () => {
    const screen = fixture('working-no-text-2.1.331.txt')
    expect(screen).toContain('Claude Code v2.1.331')
    expect(claudeScreenAnswer(screen)).toBeNull()
  })

  it('reads the text block being written under the last prompt, its two-space indent removed', () => {
    const screen = claude([
      '❯ write a numbered list',
      '',
      '⏺ 1. Dolphins sleep with one brain hemisphere at a time.',
      '  2. Octopuses have three hearts.',
      '',
      '  3. Cats spend most of the day',
    ])
    expect(claudeScreenAnswer(screen)).toBe('1. Dolphins sleep with one brain hemisphere at a time.\n2. Octopuses have three hearts.\n\n3. Cats spend most of the day')
  })

  it('a tool call after the text answers null: that text block has ended (and is in the transcript)', () => {
    const screen = claude([
      '❯ make a file',
      '⏺ I will write the file.',
      '',
      '⏺ Bash(echo hi > hi.txt)',
      '  ⎿  Running…',
    ])
    expect(claudeScreenAnswer(screen)).toBeNull()
  })

  it('an MCP tool call, a folded group of reads and a tool output line are not answers', () => {
    expect(claudeScreenAnswer(claude(['❯ x', '⏺ orchestrator - orchestrator_report (MCP)(state: "ready")']))).toBeNull()
    expect(claudeScreenAnswer(claude(['❯ x', '⏺ Read 1 file (ctrl+o to expand)']))).toBeNull()
    expect(claudeScreenAnswer(claude(['❯ x', '⏺ Some text', '  ⎿  output']))).toBeNull()
  })

  it('text after a tool call is read again: a new block streams', () => {
    const screen = claude(['❯ x', '⏺ Bash(ls)', '  ⎿  a.txt', '', '⏺ The folder holds a.txt.'])
    expect(claudeScreenAnswer(screen)).toBe('The folder holds a.txt.')
  })

  it('an earlier turn\'s answer is never read: a prompt after it answers null', () => {
    const screen = claude(['❯ first', '⏺ The first answer.', '', '❯ second'])
    expect(claudeScreenAnswer(screen)).toBeNull()
  })

  it('with the prompt scrolled off the screen, the newest block is still read', () => {
    const screen = claude(['  40. line forty', '  41. line forty-one'].map((l, i) => (i === 0 ? `⏺ ${l.trim()}` : l)))
    expect(claudeScreenAnswer(screen)).toBe('40. line forty\n41. line forty-one')
  })

  it('an answer taller than the screen (its head line scrolled off) is read only as the rest of the preview showing', () => {
    const screen = claude(['  35. line thirty-five', '  36. line thirty-six', '', '  37. line'])
    const previous = '1. line one\n…\n34. line thirty-four\n35. line thirty-five'
    expect(claudeScreenAnswer(screen)).toBeNull()
    expect(claudeScreenAnswer(screen, { previous })).toBe('35. line thirty-five\n36. line thirty-six\n\n37. line')
    // a tool call or a prompt after it ends it, as for a block with its head
    expect(claudeScreenAnswer(claude(['  35. line thirty-five', '⏺ Bash(ls)', '  ⎿  a']), { previous })).toBeNull()
    expect(claudeScreenAnswer(claude(['  35. line thirty-five', '❯ next']), { previous })).toBeNull()
  })

  it('a headless block that shares no line with the preview is not its rest (FXR: a diff taller than the screen)', () => {
    // the review's probe: a text block ended, an Update tool drew a diff taller than the screen before the next poll
    const diff = claude(['       12 + DB_PASS=hunter2', '       13 + PORT=8080'])
    const previous = 'I will add the two settings to .env now.'
    expect(claudeScreenAnswer(diff, { previous })).toBeNull()
    // a folded tool output at the top of the screen is not text either
    expect(claudeScreenAnswer(claude(['  … +12 lines (ctrl+o to expand)', '  more'], ), { previous })).toBeNull()
  })

  it('a headless block with a diff gutter or a fold line is never the answer, even if a line matches', () => {
    const previous = 'Here is the plan:\nstep one is done'
    expect(claudeScreenAnswer(claude(['  step one is done', '       12 + DB_PASS=hunter2']), { previous })).toBeNull()
    expect(claudeScreenAnswer(claude(['  step one is done', '  … +3 lines (ctrl+o to expand)']), { previous })).toBeNull()
    // a short shared line (`}`) does not tie it either
    expect(claudeScreenAnswer(claude(['  }', '  more text']), { previous: 'code:\n}' })).toBeNull()
  })

  it('reads fake-claude\'s screen (`> ` prompts and `● ` answers, no input box)', () => {
    const screen = '> stream 3 DONE\r\n\r\n● 1. fake line 1 of the streamed answer\r\n  2. fake line 2 of the streamed answer\r\n'
    expect(claudeScreenAnswer(screen)).toBe('1. fake line 1 of the streamed answer\n2. fake line 2 of the streamed answer')
  })

  it('keeps the end of a block longer than SCREEN_ANSWER_MAX', () => {
    const long = 'x'.repeat(SCREEN_ANSWER_MAX + 50)
    const got = claudeScreenAnswer(claude(['❯ x', `⏺ ${long}END`]))
    expect(got?.length).toBe(SCREEN_ANSWER_MAX)
    expect(got?.endsWith('END')).toBe(true)
  })

  it('is the Claude reader\'s screenAnswer', () => {
    expect(claudeReader.screenAnswer).toBe(claudeScreenAnswer)
  })
})
