// Derived from devswha/ovis@741a7f1d (MIT), server/conversation.test.ts
// Changed: bun:test to vitest; the cases marked "Ovis:" are ported from conversation.test.ts (hc notes),
// conversation-history.test.ts (isContextClear) and tool-output.test.ts (trimOutput), same pin; the rest are new.
// Specs of the Ovis rips: hcNotes, withHcNotes, isContextClear (records.ts), toolSummary, trimOutput (tool-summary.ts),
// askedQuestions (ask-questions.ts).
import { describe, expect, it } from 'vitest'
import { TOOL_OUTPUT_CHARS, askedQuestions, hcNotes, isClearEnvelope, isContextClear, toolSummary, trimOutput, withHcNotes } from '../src/index.ts'
import type { ConversationPart, ConversationTurn } from '../src/index.ts'

type Tool = Extract<ConversationPart, { kind: 'tool' }>
const prompt = (t: string): ConversationTurn => ({ role: 'user', ts: null, parts: [{ kind: 'text', text: t }] })
const shown = (turns: ConversationTurn[]): string[] =>
  turns.map(turn => turn.parts.map(part => part.kind === 'notice' ? `${part.source}|${part.text}` : part.kind === 'text' ? part.text : part.kind).join(' '))

describe('hc notes', () => {
  // Ovis: server/conversation.test.ts "shows hc's notes ... as notices in any agent's chat, not as the person's prompt"
  it('shows a note-only prompt as its notices and leaves everything else a prompt', () => {
    const turns = withHcNotes([
      prompt('<hc>t3m hub-repair-hc exited (signal 1). Read: hc read t3m</hc>'),
      prompt('<hc>t3m exited</hc> why this format?'),
      prompt('<hc from="t45 lead" reach="hc send t45 when done or stuck">\nReview x.rs\n</hc>'),
      prompt('<hc from="t7 review">The prompt was <hc>hello</hc></hc>'),
      prompt('<hc>a</hc> and <hc>b</hc>'),
      prompt('<hc>t3 exited (signal 1)</hc>\n<hc>t4 is blocked (waiting)</hc>'),
      prompt('<hc from="t7 review">Example: </hc>\n<hc from="t4 docs">done</hc>'),
      prompt('<hc from="t7 review">see <hc>hello</hc bogus></hc>'),
    ])
    expect(shown(turns)).toEqual([
      'hc|t3m hub-repair-hc exited (signal 1). Read: hc read t3m', '<hc>t3m exited</hc> why this format?',
      'peer:t45 lead|Review x.rs', 'peer:t7 review|The prompt was <hc>hello</hc>', '<hc>a</hc> and <hc>b</hc>',
      'hc|t3 exited (signal 1)', 'hc|t4 is blocked (waiting)', '<hc from="t7 review">Example: </hc>\n<hc from="t4 docs">done</hc>',
      'peer:t7 review|see <hc>hello</hc bogus>',
    ])
  })

  it('refuses unbalanced, empty and trailing-text notes', () => {
    for (const t of ['<hc>open', 'close</hc>', '<hc></hc>', '<hc> </hc>', '<hc>x</hc> tail', '</hc><hc>x</hc>']) expect(hcNotes(t), t).toBeNull()
    expect(hcNotes('<hc from="">x</hc>')).toEqual([{ kind: 'notice', text: 'x', source: 'hc' }])
  })
})

describe('isContextClear', () => {
  const claudeClear = { type: 'user', message: { role: 'user', content: '<command-name>/clear</command-name>\n            <command-message>clear</command-message>\n            <command-args></command-args>' } }
  // Ovis: server/conversation-history.test.ts "only explicit complete reset records clear history"
  it('takes only an explicit, complete reset record', () => {
    expect(isContextClear({ type: 'custom', customType: 'context_clear' }, 'omp-transcript')).toBe(true)
    expect(isContextClear(claudeClear, 'claude-transcript')).toBe(true)
    for (const content of ['Please explain /clear', '<command-name>/clear', 'quoted <command-name>/clear</command-name>', '<command-name>/clear</command-name>\nextra', '<command-name>/clear</command-name>\n<command-args>argument</command-args>']) {
      expect(isContextClear({ ...claudeClear, message: { role: 'user', content } }, 'claude-transcript'), content).toBe(false)
      expect(isClearEnvelope(content), content).toBe(false)
    }
    expect(isContextClear({ ...claudeClear, isCompactSummary: true }, 'claude-transcript')).toBe(false)
    expect(isContextClear({ ...claudeClear, isMeta: true }, 'claude-transcript')).toBe(false)
    expect(isContextClear({ type: 'custom', customType: 'context_clear' }, 'codex-transcript')).toBe(false)
    expect(isClearEnvelope('<command-name>/clear</command-name>')).toBe(true)
  })
})

describe('toolSummary', () => {
  it('prefers what the agent said the call is for, then the first naming argument, then the tool name', () => {
    expect(toolSummary('Bash', { command: 'rm -rf build', description: 'Clean the build' })).toBe('Clean the build')
    expect(toolSummary('Bash', { command: 'ls' })).toBe('ls')
    expect(toolSummary('Read', { file_path: '/etc/hosts', description: 'not mine' })).toBe('/etc/hosts')
    expect(toolSummary('read', { path: 'src/a.ts' })).toBe('src/a.ts')
    expect(toolSummary('Grep', { pattern: 'needle|pin' })).toBe('needle|pin')
    expect(toolSummary('WebFetch', { url: 'https://example.org' })).toBe('https://example.org')
    expect(toolSummary('Task', { prompt: 'p', description: 'Survey' })).toBe('Survey')
    expect(toolSummary('eval', { code: '1+1', summary: 'Add' })).toBe('Add')
    expect(toolSummary('Mystery', { n: 1 })).toBe('Mystery')
    expect(toolSummary('Bash', { command: 'x'.repeat(500) })).toHaveLength(120)
  })

  it('summarises a task batch and a question tool by what they ask', () => {
    expect(toolSummary('task', { tasks: [{ task_summary: 'Port the reader' }, { description: 'Write specs' }] })).toBe('Port the reader · Write specs')
    expect(toolSummary('AskUserQuestion', { questions: [{ question: 'Ship it?', header: 'Ship', options: [{ label: 'Yes' }, { label: 'No' }] }] })).toBe('Ship it?')
    expect(askedQuestions('AskUserQuestion', { questions: [{ question: 'Pick', options: [{ label: 'A', description: 'first' }] }] }))
      .toEqual([{ header: null, question: 'Pick', multi: false, recommended: null, options: [{ label: 'A', description: 'first', preview: null }] }])
    expect(askedQuestions('Bash', { questions: [] })).toBeNull()
  })
})

describe('trimOutput', () => {
  const tool = (name: string): Tool => ({ kind: 'tool', name, summary: '', input: '{}', output: '' })
  // Ovis: server/tool-output.test.ts "a goal call's answer stays whole up to 16000 characters"
  it("keeps a goal call's answer whole up to 16000 characters and cuts any other tool's", () => {
    const answer = JSON.stringify({ goal: { objective: 'o'.repeat(3990), status: 'complete', tokensUsed: 1, timeUsedSeconds: 2 } }, null, 2)
    expect(answer.length).toBeGreaterThan(TOOL_OUTPUT_CHARS)
    const goal = tool('update_goal')
    trimOutput(goal, answer, 'ref')
    expect(goal.output).toBe(answer)
    expect(goal.output_ref).toBeUndefined()
    const other = tool('bash')
    trimOutput(other, answer, 'ref')
    expect(other.output.endsWith('… trimmed')).toBe(true)
    expect(other.output_ref).toBe('ref')
  })

  // Ovis: server/tool-output.test.ts "reports true stored output size when a tool result was cut before reaching trimOutput"
  it('reports the true size of an output that was cut before it reached trimOutput', () => {
    const t = tool('bash')
    const preview = 'a'.repeat(TOOL_OUTPUT_CHARS)
    trimOutput(t, preview, 'ref', 50_000)
    expect(t.output).toBe(`${preview}\n… trimmed`)
    expect(t.output_ref).toBe('ref')
    expect(t.output_size).toBe(50_000)
  })
})
