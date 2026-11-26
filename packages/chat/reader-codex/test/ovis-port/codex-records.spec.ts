// Derived from devswha/ovis@741a7f1d (MIT), server/codex.test.ts
// The rollout parser cases ("Codex conversation records", the queued-question card, failed calls and patches, native
// call id and state, a turn that ended in an error) ported to reader-codex's decoder projected by chat-model
// (project.ts). A case whose cards differ from Ovis's is `it.fails` and in GAPS.md.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { codexCallFailed, codexTurnEnd } from '../../src/index.ts'
import { event, item, jsonl, message, parseCodexTranscript, prompt, splitTurn, tools, ts, turn } from './project.ts'

describe('Codex conversation records', () => {
  it('hides memory citations before pairing display/model answers in either order', () => {
    const citation = '<oai-mem-citation>\n<citation_entries>\nMEMORY.md:1-2|note=[context]\n</citation_entries>\n<rollout_ids>\nthread-id\n</rollout_ids>\n</oai-mem-citation>'
    for (const reverse of [false, true]) {
      const pair = [message('assistant', `Done\n${citation}`, 'final_answer'), event({ type: 'agent_message', message: 'Done' })]
      if (reverse) pair.reverse()
      expect(parseCodexTranscript(jsonl(...turn(...pair)))).toEqual([
        { role: 'assistant', ts, end_ts: ts, parts: [{ kind: 'text', text: 'Done', phase: 'final_answer' }] },
      ])
    }
  })

  it('hides multiple and unfinished memory blocks without dropping surrounding prose', () => {
    // the unfinished block in the model's copy: reader-codex reads answers from the response lane, never agent_message alone
    expect(parseCodexTranscript(jsonl(...turn(
      message('assistant', 'Before<oai-mem-citation>one</oai-mem-citation> after<oai-mem-citation>two</oai-mem-citation>', 'final_answer'),
      message('assistant', 'Next\n<oai-mem-citation>unfinished'),
      message('assistant', '<oai-mem-citation>metadata only</oai-mem-citation>'),
    )))[0]?.parts.map((p) => (p.kind === 'text' ? p.text : p.kind))).toEqual(['Before after', 'Next'])
    expect(parseCodexTranscript(jsonl(message('assistant', '<oai-mem-citation>unfinished')))).toEqual([])
  })

  it('preserves memory markup quoted by a user or returned by a tool', () => {
    const text = '<oai-mem-citation>quoted metadata</oai-mem-citation>'
    const turns = parseCodexTranscript(jsonl(
      ...prompt(text),
      item({ type: 'function_call', call_id: 'read', name: 'read', arguments: '{}' }),
      item({ type: 'function_call_output', call_id: 'read', output: text }),
    ))
    expect(turns[0]?.parts).toEqual([{ kind: 'text', text }])
    expect(turns[1]?.parts[0]).toMatchObject({ kind: 'tool', output: text })
  })

  it('preserves literal memory tags in inline code and code fences', () => {
    const examples = [
      'Match the literal tag `<oai-mem-citation>` in the parser.\nKeep this explanatory paragraph.',
      'The block is `<oai-mem-citation>sample</oai-mem-citation>`.',
      'Use `` `<oai-mem-citation>` `` to quote the tag.',
      'A backslash inside code is literal: `<oai-mem-citation>\\` and prose follows.',
      'Example:\n```xml\n<oai-mem-citation>sample</oai-mem-citation>\n```\nExplanation follows.',
      'Example:\n  ~~~~xml\n<oai-mem-citation>sample</oai-mem-citation>\n  ~~~\nStill code.\n  ~~~~~\nExplanation follows.',
      'Example:\n````xml\n<oai-mem-citation>sample</oai-mem-citation>\n```\nStill code.\n````\nExplanation follows.',
      'An unfinished example:\n```xml\n<oai-mem-citation>literal tag',
      'An unfinished example:\n~~~xml\n<oai-mem-citation>literal tag',
    ]
    for (const text of examples) {
      expect(parseCodexTranscript(jsonl(...turn(message('assistant', text, 'final_answer'))))[0]?.parts).toEqual([{ kind: 'text', text, phase: 'final_answer' }])
    }
  })

  it('removes metadata around code examples before pairing their display records', () => {
    const example = 'Before `<oai-mem-citation>` after\n~~~xml\n<oai-mem-citation>sample</oai-mem-citation>\n~~~\nDone'
    const response = '<oai-mem-citation>first</oai-mem-citation>' + example + '\n<oai-mem-citation>unfinished'
    for (const reverse of [false, true]) {
      const pair = [message('assistant', response, 'final_answer'), event({ type: 'agent_message', message: example })]
      if (reverse) pair.reverse()
      expect(parseCodexTranscript(jsonl(...turn(...pair)))[0]?.parts).toEqual([{ kind: 'text', text: example, phase: 'final_answer' }])
    }
    const mixed = 'Before\n<oai-mem-citation>hidden</oai-mem-citation>\n```xml\n<oai-mem-citation>literal</oai-mem-citation>\n```\n<oai-mem-citation>also hidden</oai-mem-citation>\nAfter'
    expect(parseCodexTranscript(jsonl(message('assistant', mixed)))[0]?.parts.map((p) => (p.kind === 'text' ? p.text : p.kind))).toEqual([
      'Before\n\n```xml\n<oai-mem-citation>literal</oai-mem-citation>\n```\n\nAfter',
    ])
    const payload = 'Before<oai-mem-citation>\n~~~xml\n`unclosed\n</oai-mem-citation>After\n<oai-mem-citation>hidden too</oai-mem-citation>'
    expect(parseCodexTranscript(jsonl(message('assistant', payload)))[0]?.parts.map((p) => (p.kind === 'text' ? p.text : p.kind))).toEqual(['BeforeAfter'])
  })

  it('preserves fences inside quotes and lists only within their containers', () => {
    const hidden = '<oai-mem-citation>actual metadata</oai-mem-citation>'
    const examples = [
      '> ```xml\n> <oai-mem-citation>literal tag\n> explanation',
      '> > ~~~xml\n> > <oai-mem-citation>literal tag\n> > explanation',
      '> > ```xml\n> > <oai-mem-citation>literal tag\n> > ```\n> Quote continues.',
      '- Example:\n  ```xml\n  <oai-mem-citation>literal tag\n  explanation',
      '- ~~~xml\n  <oai-mem-citation>literal tag\n  ~~~\n  Item continues.',
      '1. Example:\n   - ```xml\n     <oai-mem-citation>literal tag\n     explanation',
      '> - Example:\n>   ```xml\n>   <oai-mem-citation>literal tag\n>   explanation',
    ]
    const textOf = (text: string) => parseCodexTranscript(jsonl(message('assistant', text)))[0]?.parts.map((p) => (p.kind === 'text' ? p.text : p.kind))
    for (const example of examples) expect(textOf(`${example}\nOutside\n${hidden}`)).toEqual([`${example}\nOutside`])
    expect(textOf('> > ```xml\n> > <oai-mem-citation>literal tag\n> Parent quote\n> ' + hidden)).toEqual(['> > ```xml\n> > <oai-mem-citation>literal tag\n> Parent quote\n>'])
    expect(textOf('> ```xml\r\n> <oai-mem-citation>literal tag\r\nOutside\r\n' + hidden)).toEqual(['> ```xml\r\n> <oai-mem-citation>literal tag\r\nOutside'])
  })

  it('does not let escaped, unmatched or cross-paragraph backticks hide metadata', () => {
    for (const text of [
      'An unmatched ` delimiter.\n<oai-mem-citation>hidden</oai-mem-citation>',
      'An escaped \\` delimiter.\n<oai-mem-citation>hidden</oai-mem-citation>\nA second \\` delimiter.',
      'First `\n\n<oai-mem-citation>hidden</oai-mem-citation>\n\nSecond `',
    ]) {
      const expected = text.replace('<oai-mem-citation>hidden</oai-mem-citation>', '').trimEnd()
      expect(parseCodexTranscript(jsonl(message('assistant', text)))[0]?.parts.map((p) => (p.kind === 'text' ? p.text : p.kind))).toEqual([expected])
    }
  })

  it('bounds citation parsing with many unmatched backtick lengths (the result; the CPU ratio is NOT-PORTED)', () => {
    const text = 'Unmatched delimiters: ' + Array.from({ length: 1000 }, (_, i) => '`'.repeat(i + 1) + ' x ').join('')
    expect(parseCodexTranscript(jsonl(message('assistant', `${text}<oai-mem-citation>hidden</oai-mem-citation>`)))[0]?.parts.map((p) => (p.kind === 'text' ? p.text : p.kind))).toEqual([text.trimEnd()])
  })

  it('hides injected context, metadata and developer messages while preserving the real request', () => {
    const turns = parseCodexTranscript(jsonl(
      { type: 'session_meta', payload: { base_instructions: 'internal system prompt' } },
      event({ type: 'task_started' }),
      message('developer', 'internal developer prompt'),
      message('user', '# AGENTS.md instructions for /project\n<INSTRUCTIONS>internal rules</INSTRUCTIONS>\n<environment_context>cwd</environment_context>'),
      message('user', '<environment_context>cwd</environment_context>'),
      item({ type: 'message', role: 'user', content: [null, { type: 'input_text', text: '<environment_context>cwd</environment_context>' }, { type: 'input_text', text: 'Fix chat' }] }),
      event({ type: 'user_message', kind: 'internal', message: 'injected reminder' }),
      event({ type: 'user_message', message: 'Fix chat' }),
      event({ type: 'token_count', info: { total: 10 } }),
      message('assistant', 'Fixed', 'final_answer'),
      event({ type: 'task_complete' }),
    ))
    expect(turns).toHaveLength(2)
    expect(turns[0]?.parts).toEqual([{ kind: 'text', text: 'Fix chat' }])
    expect(turns[1]?.parts).toEqual([{ kind: 'text', text: 'Fixed', phase: 'final_answer' }])
  })

  it('hides complete directory-less AGENTS envelopes in event and model records', () => {
    for (const newline of ['\n', '\r\n']) {
      const injected = ['# AGENTS.md instructions', '', '<INSTRUCTIONS>', 'Synthetic rules', '</INSTRUCTIONS>'].join(newline)
      const turns = parseCodexTranscript(jsonl(...turn(
        message('user', injected), event({ type: 'user_message', message: injected }),
        ...prompt('Check fixture'), message('assistant', 'Ready', 'final_answer'),
      )))
      expect(turns.map((turn) => turn.role)).toEqual(['user', 'assistant'])
      expect(turns[0]?.parts).toEqual([{ kind: 'text', text: 'Check fixture' }])
    }
  })

  it('preserves incomplete, similar and user-extended AGENTS messages', () => {
    for (const text of [
      '# AGENTS.md instructions\nExplain this',
      '# AGENTS.md instructions-extra\n<INSTRUCTIONS>example</INSTRUCTIONS>',
      '# AGENTS.md instructions\nexample</INSTRUCTIONS>',
      '# AGENTS.md instructions\n<INSTRUCTIONS>example</INSTRUCTIONS>\nPlease explain why this rule is wrong.',
      '# AGENTS.md instructions for /project\n<INSTRUCTIONS>example</INSTRUCTIONS>\nPlease explain.',
    ]) {
      // the display lane only: reader-codex reads a response-lane user message as model input whatever its text
      expect(parseCodexTranscript(jsonl(event({ type: 'user_message', message: text })))[0]?.parts, text).toEqual([{ kind: 'text', text }])
    }
  })

  it('pairs duplicate display/model records in either order but keeps genuine repeated prompts', () => {
    for (const reverse of [false, true]) {
      const pair = [message('user', 'continue'), event({ type: 'user_message', message: 'continue' })]
      if (reverse) pair.reverse()
      const turns = parseCodexTranscript(jsonl(
        ...turn(...pair, event({ type: 'agent_message', message: 'Done' }), message('assistant', 'Done', 'final_answer')),
        ...prompt('continue'), ...prompt('continue'),
      ))
      expect(turns.map((turn) => turn.role)).toEqual(['user', 'assistant', 'user', 'user'])
      expect(turns[1]?.parts).toEqual([{ kind: 'text', text: 'Done', phase: 'final_answer' }])
    }
  })


  const folded = (unknown: boolean) => parseCodexTranscript(jsonl(...turn(
    ...prompt('Check'),
    message('assistant', 'Checking', 'commentary'),
    item({ type: 'function_call', call_id: 'read', name: 'exec_command', arguments: '{"cmd":"git status"}' }),
    item({ type: 'custom_tool_call', call_id: 'patch', name: 'apply_patch', input: '*** Begin Patch\n*** End Patch' }),
    item({ type: 'custom_tool_call_output', call_id: 'patch', output: 'applied' }),
    item({ type: 'function_call_output', call_id: 'read', output: [{ type: 'text', text: 'clean' }] }),
    ...(unknown ? [item({ type: 'function_call_output', call_id: 'unknown', output: 'not a chat message' })] : []),
    message('assistant', 'Verifying', 'commentary'),
    message('assistant', 'All fixed', 'final_answer'),
  )))

  it.fails('folds matched function/freeform tool output and commentary, keeping only the final answer outside', () => {
    const split = splitTurn(folded(true)[1]!.parts)
    expect(split.work.map((part) => part.kind)).toEqual(['text', 'tool', 'tool', 'text'])
    expect(split.work[1]).toMatchObject({ summary: 'git status', output: 'clean' })
    expect(split.work[2]).toMatchObject({ name: 'apply_patch', output: 'applied' })
    expect(split.answer).toEqual([{ kind: 'text', text: 'All fixed', phase: 'final_answer' }])
  })

  it('folds matched function/freeform tool output and commentary, keeping only the final answer outside (no orphan output; outputs, not summaries)', () => {
    const split = splitTurn(folded(false)[1]!.parts)
    // 'Verifying', which Codex marked commentary, joins the answer here (GAPS.md item 1)
    expect(split.work.map((part) => part.kind)).toEqual(['text', 'tool', 'tool'])
    expect(split.work[1]).toMatchObject({ name: 'exec_command', output: 'clean' })
    expect(split.work[2]).toMatchObject({ name: 'apply_patch', output: 'applied' })
    expect(split.answer.at(-1)).toEqual({ kind: 'text', text: 'All fixed', phase: 'final_answer' })
  })

  it('retains reasoning summaries as thinking without decoding encrypted context', () => {
    const turns = parseCodexTranscript(jsonl(
      item({ type: 'reasoning', summary: [{ type: 'summary_text', text: 'Considering options' }], encrypted_content: 'secret' }),
      item({ type: 'message', role: 'assistant', channel: 'analysis', content: [{ type: 'output_text', text: 'Analysis text' }] }),
      message('assistant', 'Answer', 'final_answer'),
    ))
    expect(turns[0]?.parts.map((part) => part.kind)).toEqual(['thinking', 'thinking', 'text'])
    expect(JSON.stringify(turns)).not.toContain('secret')
  })

  it.fails('uses task timestamps rather than idle time before the next user prompt', () => {
    const turns = parseCodexTranscript(jsonl(
      event({ type: 'task_started', started_at: ts }),
      ...prompt('Check'),
      item({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Done' }], phase: 'final_answer' }, '2026-09-22T01:00:06.000Z'),
      event({ type: 'task_complete' }, '2026-09-22T01:00:07.000Z'),
      event({ type: 'user_message', message: 'Next' }, '2026-09-22T02:00:00.000Z'),
    ))
    expect(turns[1]).toMatchObject({ ts, end_ts: '2026-09-22T01:00:07.000Z' })
  })

  it('uses task timestamps rather than idle time before the next user prompt (the end time)', () => {
    const turns = parseCodexTranscript(jsonl(
      event({ type: 'task_started', started_at: ts }),
      ...prompt('Check'),
      item({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Done' }], phase: 'final_answer' }, '2026-09-22T01:00:06.000Z'),
      event({ type: 'task_complete' }, '2026-09-22T01:00:07.000Z'),
      event({ type: 'user_message', message: 'Next' }, '2026-09-22T02:00:00.000Z'),
    ))
    expect(turns[1]).toMatchObject({ role: 'assistant', end_ts: '2026-09-22T01:00:07.000Z' })
    expect(turns[2]).toMatchObject({ role: 'user', ts: '2026-09-22T02:00:00.000Z' })
  })

  it('bounds tool output and history and tolerates malformed or partially written records (the output; the 100-turn cap is NOT-PORTED)', () => {
    const text = jsonl(null, 1, { type: 'response_item', payload: null },
      item({ type: 'function_call', call_id: 'c', name: 'exec_command', arguments: '{bad json' }),
      item({ type: 'function_call_output', call_id: 'c', output: 'x'.repeat(10_000) }))
    const part = parseCodexTranscript(`${text}\n{"type":`)[0]?.parts[0]
    expect(part?.kind === 'tool' ? part.output.length : 0).toBeGreaterThan(4000)
    expect(part?.kind === 'tool' ? part.output.length : 0).toBeLessThan(4100)
  })
})

describe('Codex queued questions (request_user_input_async)', () => {
  const ask = (callId: string, questions: unknown[]) => item({ type: 'function_call', name: 'request_user_input_async', call_id: callId, arguments: JSON.stringify({ questions }) })
  const reply = (...answers: { callId: string; index: number; question: string; answer: string }[]) => prompt(
    `<send_user_message_question_reply>\n${JSON.stringify(answers.map((answer) => ({
      answer: answer.answer, question: answer.question, questionItemId: JSON.stringify(['request_user_input_async', answer.callId, answer.index]),
    })))}\n</send_user_message_question_reply>`)
  const answered = () => parseCodexTranscript(jsonl(
      ...prompt('Clean up the outputs'),
      ask('call_a', [{ title: 'Which dataset?', options: ['LM-O', 'YCB-V'] }, { title: 'Any notes?' }]),
      item({ type: 'function_call_output', call_id: 'call_a', output: '{"accepted":true}' }),
      ...reply({ callId: 'call_a', index: 0, question: 'Which dataset?', answer: 'YCB-V' }),
      ...reply({ callId: 'call_a', index: 1, question: 'Any notes?', answer: 'keep the logs' }, { callId: 'call_b', index: 0, question: 'Split?', answer: 'test' }),
      ...prompt('<send_user_message_question_reply>not json</send_user_message_question_reply>'),
    ))
  it("shows only what was answered, and the questions asked as the tool's summary (the answers)", () => {
    expect(answered().filter((turn) => turn.role === 'user').map((turn) => turn.parts[0])).toEqual([
      { kind: 'text', text: 'Clean up the outputs' },
      { kind: 'text', text: 'YCB-V' },
      { kind: 'text', text: 'keep the logs\ntest' },
      { kind: 'text', text: '<send_user_message_question_reply>not json</send_user_message_question_reply>' },
    ])
  })
  it.fails("shows only what was answered, and the questions asked as the tool's summary", () => {
    const turns = parseCodexTranscript(jsonl(
      ...prompt('Clean up the outputs'),
      ask('call_a', [{ title: 'Which dataset?', options: ['LM-O', 'YCB-V'] }, { title: 'Any notes?' }]),
      item({ type: 'function_call_output', call_id: 'call_a', output: '{"accepted":true}' }),
      ...reply({ callId: 'call_a', index: 0, question: 'Which dataset?', answer: 'YCB-V' }),
      ...reply({ callId: 'call_a', index: 1, question: 'Any notes?', answer: 'keep the logs' }, { callId: 'call_b', index: 0, question: 'Split?', answer: 'test' }),
      ...prompt('<send_user_message_question_reply>not json</send_user_message_question_reply>'),
    ))
    expect(turns.filter((turn) => turn.role === 'user').map((turn) => turn.parts[0])).toEqual([
      { kind: 'text', text: 'Clean up the outputs' },
      { kind: 'text', text: 'YCB-V' },
      { kind: 'text', text: 'keep the logs\ntest' },
      { kind: 'text', text: '<send_user_message_question_reply>not json</send_user_message_question_reply>' },
    ])
    expect(turns[1]!.parts[0]).toMatchObject({ kind: 'tool', name: 'request_user_input_async', summary: 'Which dataset? · Any notes?' })
  })
})

describe('Codex tool calls that failed, and patches', () => {
  it('reads a failure from the output Codex records, judging a completed script as a whole', () => {
    expect(codexCallFailed('Chunk ID: 1\nWall time: 0.0 seconds\nProcess exited with code 1\nOutput:\n')).toBe(true)
    expect(codexCallFailed('Process exited with code 0\nOutput:\nok')).toBe(false)
    expect(codexCallFailed('{"output":"boom","metadata":{"exit_code":2}}')).toBe(true)
    expect(codexCallFailed('Script failed\nError: x')).toBe(true)
    expect(codexCallFailed('apply_patch verification failed: Failed to find expected lines in /x')).toBe(true)
    expect(codexCallFailed('Script completed\nProcess exited with code 1')).toBe(false)
    expect(codexCallFailed('{"accepted":true}')).toBe(false)
  })

  it.fails('marks the failed call and sums a patch up by its files', () => {
    const patch = '*** Begin Patch\n*** Update File: src/a.ts\n@@\n-x\n+y\n*** End Patch\n'
    const turns = parseCodexTranscript(jsonl(
      { type: 'response_item', payload: { type: 'custom_tool_call', call_id: 'p', name: 'apply_patch', input: patch } },
      { type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'p', output: 'Success. Updated the following files:\nM src/a.ts' } },
      { type: 'response_item', payload: { type: 'function_call', call_id: 'c', name: 'exec_command', arguments: JSON.stringify({ cmd: 'false' }) } },
      { type: 'response_item', payload: { type: 'function_call_output', call_id: 'c', output: 'Process exited with code 1\nOutput:\n' } },
    ))
    expect(tools(turns).map((tool) => [tool.summary, tool.error === true])).toEqual([['src/a.ts', false], ['false', true]])
  })

  it('marks the failed call and sums a patch up by its files (the failure mark)', () => {
    const turns = parseCodexTranscript(jsonl(
      { type: 'response_item', payload: { type: 'custom_tool_call', call_id: 'p', name: 'apply_patch', input: '*** Begin Patch\n*** Update File: src/a.ts\n@@\n-x\n+y\n*** End Patch\n' } },
      { type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'p', output: 'Success. Updated the following files:\nM src/a.ts' } },
      { type: 'response_item', payload: { type: 'function_call', call_id: 'c', name: 'exec_command', arguments: JSON.stringify({ cmd: 'false' }) } },
      { type: 'response_item', payload: { type: 'function_call_output', call_id: 'c', output: 'Process exited with code 1\nOutput:\n' } },
    ))
    expect(tools(turns).map((tool) => [tool.name, tool.error === true])).toEqual([['apply_patch', false], ['exec_command', true]])
  })
})

describe('Codex native call id and state', () => {
  const plan = (id: string) => item({ type: 'function_call', call_id: id, name: 'update_plan', arguments: JSON.stringify({ plan: [{ step: 'Read', status: 'completed' }] }) })
  const toolsOf = (text: string) => tools(parseCodexTranscript(text))

  it.fails('pending without matching output retains call_id and pending state', () => {
    expect(toolsOf(jsonl(...prompt('Plan'), plan('call_a'), item({ type: 'function_call_output', call_id: 'call_other', output: 'Plan updated' }))))
      .toMatchObject([{ call_id: 'call_a', state: 'pending', output: '' }])
  })

  it('pending without matching output retains call_id and pending state (the call itself)', () => {
    const parts = toolsOf(jsonl(...prompt('Plan'), plan('call_a'), item({ type: 'function_call_output', call_id: 'call_other', output: 'Plan updated' })))
    expect(parts.find((part) => part.call_id === 'call_a')).toMatchObject({ name: 'update_plan', state: 'pending', output: '' })
  })

  it.fails('completed function_call_output omits state and retains call_id', () => {
    for (const output of ['Plan updated', '', 'Error: plan update failed', 'Process exited with code 1\nOutput:\n']) {
      const [part] = toolsOf(jsonl(...prompt('Plan'), plan('call_a'), item({ type: 'function_call_output', call_id: 'call_a', output })))
      expect(part).toMatchObject({ call_id: 'call_a' })
      expect(part && 'state' in part, output).toBe(false)
    }
  })

  it.fails('completed custom_tool_call_output omits state and retains call_id', () => {
    for (const output of ['applied', '', 'apply_patch verification failed: Failed to find expected lines']) {
      const [part] = toolsOf(jsonl(item({ type: 'custom_tool_call', call_id: 'call_p', name: 'apply_patch', input: '*** Begin Patch\n*** End Patch' }), item({ type: 'custom_tool_call_output', call_id: 'call_p', output })))
      expect(part).toMatchObject({ call_id: 'call_p' })
      expect(part && 'state' in part, output).toBe(false)
    }
  })

  it('repeated identical calls retain distinct ids', () => {
    const parts = toolsOf(jsonl(...prompt('Plan'), plan('call_a'), item({ type: 'function_call_output', call_id: 'call_a', output: 'Plan updated' }),
      plan('call_b'), item({ type: 'function_call_output', call_id: 'call_b', output: 'Plan updated' })))
    expect(parts.map((part) => part.call_id)).toEqual(['call_a', 'call_b'])
    expect([parts[0]!.input === parts[1]!.input, parts[0]!.output === parts[1]!.output]).toEqual([true, true])
  })
})

describe('a Codex turn that ended in an error', () => {
  // codex-cli 0.167.0 at its usage limit, as recorded: the turn ends on task_complete with an error and no answer
  const recorded = readFileSync(new URL('../../fixtures/codex-usage-limit-0.167.0-rollout.jsonl', import.meta.url), 'utf8')

  it('shows the error Codex recorded under the message, as a failed request', () => {
    const turns = parseCodexTranscript(recorded)
    expect(turns.map((turn) => turn.role)).toEqual(['user', 'assistant'])
    expect(turns[1]!.parts).toEqual([{ kind: 'text', failed: true,
      text: 'Error: You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again at Nov 13th, 2026 6:05 PM.' }])
  })

  it("takes no error of a sub-agent's turn for this turn's, though the read began after this turn did", () => {
    const sub = jsonl(event({ type: 'task_complete', turn_id: 'sub', root_turn_id: 'main', last_agent_message: null, error: { message: 'Sub-agent failed' } }))
    expect(codexTurnEnd(`${sub}\n`)).toBeNull()
  })

  it("shows no error another turn's end recorded under this one", () => {
    const started = event({ type: 'task_started', turn_id: 'main' })
    const other = event({ type: 'task_complete', turn_id: 'subagent', last_agent_message: null, error: { message: 'Sub-agent failed' } })
    expect(JSON.stringify(parseCodexTranscript(jsonl(started, ...prompt('Hi'), other)))).not.toContain('Sub-agent failed')
  })

  it('adds nothing for a turn that ended well or was interrupted', () => {
    const ended = event({ type: 'task_complete', last_agent_message: 'Done', error: null })
    expect(parseCodexTranscript(jsonl(...prompt('Hi'), message('assistant', 'Done'), ended)).at(-1)!.parts.map((p) => (p.kind === 'text' ? p.text : p.kind))).toEqual(['Done'])
    expect(parseCodexTranscript(jsonl(...prompt('Hi'), event({ type: 'turn_aborted', reason: 'interrupted' }))).filter((t) => t.role === 'assistant').flatMap((t) => t.parts).filter((p) => p.kind === 'text' && p.failed)).toEqual([])
  })

  it("tells whether the rollout's last ended turn failed, from the file's end (the text rule; the file tail read is NOT-PORTED)", () => {
    expect(codexTurnEnd(recorded)).toBe('failed')
    const answered = jsonl(event({ type: 'task_complete', last_agent_message: 'Done', error: null }))
    expect(codexTurnEnd(`${recorded}${answered}\n`)).toBe('answered')
    expect(codexTurnEnd(`${recorded}${jsonl(event({ type: 'turn_aborted', reason: 'interrupted' }))}\n`)).toBe('answered')
    expect(codexTurnEnd(`${recorded}${jsonl(event({ type: 'task_started', turn_id: 'next' }))}\n`)).toBe('running')
    const started = jsonl(event({ type: 'task_started', turn_id: 'main' }), event({ type: 'task_complete', turn_id: 'main', last_agent_message: 'Done', error: null }))
    expect(codexTurnEnd(`${started}\n${jsonl(event({ type: 'task_complete', turn_id: 'sub', last_agent_message: null, error: { message: 'Sub-agent failed' } }))}\n`)).toBe('answered')
  })
})
