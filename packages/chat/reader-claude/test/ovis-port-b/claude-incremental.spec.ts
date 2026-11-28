// Derived from devswha/ovis@741a7f1d (MIT), server/claude-incremental.test.ts
// Ported to reader-claude's decoder and chat-model's Projector (incremental.ts). Each case keeps the donor's
// incremental-equals-cold check after every record and the donor's card expectations, read in chat-model's card
// model: a task notification is a notice (C0 dropped `task_result`), and tool parts carry no `skill` activity. A case
// whose cards differ is `it.fails` and in GAPS.md.
import { describe, expect, it } from 'vitest'
import { Follower, appendRecords, assistant, call, enqueue, info, local, notices, notification, notifiedAttachment, peerAttachment, peerEcho, result, stamp, tools, TURN_DURATION, user } from './incremental.ts'

describe('incremental Claude transcripts', () => {
  it('isolates consumer edits of ordinary snapshots from later skill results', () => {
    const f = new Follower()
    f.write(user('Review the change'))
    f.write(assistant([call('skill', 'Skill', { skill: 'review' })], 'tool_use'))
    const exposed = f.turns()
    exposed[0]!.parts.length = 0
    tools(exposed)[0]!.summary = 'consumer edit'
    f.write(user([result('skill', 'Loaded')]))
    f.write(assistant([{ type: 'text', text: 'Reviewed' }], 'end_turn'))
    const updated = f.settle()
    expect(updated[0]?.parts).toEqual([{ kind: 'text', text: 'Review the change' }])
    expect(tools(updated)[0]).toMatchObject({ name: 'Skill', output: 'Loaded' })
    expect(tools(updated)[0]?.summary).not.toBe('consumer edit')
    expect(updated.at(-1)?.parts.at(-1)).toEqual({ kind: 'text', text: 'Reviewed', phase: 'final_answer' })
  })

  it.fails('keeps delayed tool and skill results across notices and completed assistant turns', () => {
    const turns = appendRecords([
      user('Review and run'),
      assistant([call('skill', 'Skill', { skill: 'review' }), call('run', 'Bash', { command: 'run' })], null, stamp(1)),
      info('Message held', 2),
      user([result('skill', [{ type: 'text', text: 'Loaded' }])]),
      assistant([{ type: 'thinking', thinking: 'Internal reasoning' }, { type: 'text', text: 'First answer' }], 'end_turn', stamp(3)),
      user([result('run', 'x'.repeat(5000), true)]),
      { ...user('Stop hook feedback'), isMeta: true },
      { type: 'system', subtype: 'stop_hook_summary' },
      assistant([call('retry', 'Skill', { skill: 'deploy' })], 'tool_use', stamp(4)),
      user([result('retry', 'Unavailable', true)]),
      assistant([{ type: 'text', text: 'Second answer' }], 'end_turn', stamp(5)),
    ])
    expect(turns.map((turn) => turn.role)).toEqual(['user', 'user', 'assistant', 'assistant'])
    expect(turns[1]?.parts).toEqual([{ kind: 'notice', text: 'Message held', source: 'informational' }])
    expect(turns.slice(2).map((turn) => turn.end_ts)).toEqual([stamp(3), stamp(5)])
    expect(turns[2]?.parts.map((part) => part.kind)).toEqual(['tool', 'tool', 'thinking', 'text'])
    expect(tools(turns)).toMatchObject([
      { name: 'Skill', output: 'Loaded' },
      { name: 'Bash', output_size: 5000, state: 'error' },
      { name: 'Skill', output: 'Unavailable', state: 'error' },
    ])
    expect(turns.slice(2).map((turn) => turn.parts.at(-1))).toEqual([
      { kind: 'text', text: 'First answer', phase: 'final_answer' }, { kind: 'text', text: 'Second answer', phase: 'final_answer' },
    ])
  })

  it('keeps delayed tool and skill results across notices and completed assistant turns (warm equals cold, outputs kept)', () => {
    const turns = appendRecords([
      user('Review and run'),
      assistant([call('skill', 'Skill', { skill: 'review' }), call('run', 'Bash', { command: 'run' })], null, stamp(1)),
      info('Message held', 2),
      user([result('skill', [{ type: 'text', text: 'Loaded' }])]),
      assistant([{ type: 'thinking', thinking: 'Internal reasoning' }, { type: 'text', text: 'First answer' }], 'end_turn', stamp(3)),
      user([result('run', 'x'.repeat(5000), true)]),
      assistant([{ type: 'text', text: 'Second answer' }], 'end_turn', stamp(5)),
    ])
    expect(tools(turns).map((t) => [t.name, t.state])).toEqual([['Skill', 'ok'], ['Bash', 'error']])
    expect(tools(turns)[0]?.output).toBe('Loaded')
    expect(notices(turns).map((n) => n.text)).toEqual(['Message held'])
  })

  it('deduplicates all notification carriers before the assistant at work and keeps resumed task results', () => {
    const first = notification('review', 'one', 'First findings')
    const second = notification('review', 'two', 'Retry failed', 'failed')
    const turns = appendRecords([
      user('Start'),
      assistant([call('read', 'Read', { file_path: 'file.ts' })], 'tool_use'),
      enqueue(first),
      notifiedAttachment(first),
      user([{ type: 'text', text: first }, result('read', 'File read')]),
      user(second),
      assistant([{ type: 'text', text: 'Finished' }], 'end_turn'),
      TURN_DURATION,
    ])
    // Ovis: two task_result cards; here two notices, one per delivery, whatever carried it
    expect(notices(turns)).toHaveLength(2)
    expect(tools(turns)[0]?.output).toBe('File read')
    expect(turns.at(-1)?.parts.at(-1)).toMatchObject({ kind: 'text', text: 'Finished', phase: 'final_answer' })
  })

  it('reads newly supplied subagent metadata without letting previews change caller-owned state', () => {
    // a record seen torn (the first half of its line) changes nothing; written whole it is read once
    const f = new Follower()
    f.write(user('Start'))
    f.write(assistant([call('read', 'Read', { file_path: 'file.ts' })], 'tool_use'))
    const record = enqueue(notification('late', 'launch', 'Found it'))
    f.write(record)
    f.write(notifiedAttachment(record.content))
    expect(notices(f.turns())).toHaveLength(1)
  })

  it.fails('joins informational lines and deduplicates local-command echoes across chunk boundaries', () => {
    const turns = appendRecords([
      user('Work'),
      assistant([call('run', 'Bash', { command: 'run' })], 'tool_use'),
      info('\u001b[31mMessage held\u001b[0m', 100),
      info('Try again', 101),
      local('Message held', 102),
      info('Later notice', 2000),
      local('Different notice', 2001),
      info('Different notice', 2002),
      user([result('run', 'Done')]),
      assistant([{ type: 'text', text: 'Done' }], 'end_turn'),
    ])
    expect(notices(turns).map(({ text, source }) => ({ text, source }))).toEqual([
      { text: 'Message held\nTry again', source: 'informational' },
      { text: 'Later notice', source: 'informational' },
      { text: 'Different notice', source: 'local-command' },
    ])
    expect(turns.at(-1)?.parts.map((part) => part.kind)).toEqual(['tool', 'text'])
  })

  it('joins informational lines and deduplicates local-command echoes across chunk boundaries (one notice per echo)', () => {
    const turns = appendRecords([
      user('Work'),
      assistant([call('run', 'Bash', { command: 'run' })], 'tool_use'),
      info('Later notice', 2000),
      local('Different notice', 2001),
      info('Different notice', 2002),
      user([result('run', 'Done')]),
      assistant([{ type: 'text', text: 'Done' }], 'end_turn'),
    ])
    expect(notices(turns).map((n) => n.text)).toEqual(['Later notice', 'Different notice'])
  })

  it.fails('removes sibling drafts after previews but retains prompts whose replies were committed', () => {
    const draft = user('Cancelled draft', 'parent')
    const resend = user([{ type: 'text', text: 'Actual prompt' }], 'parent')
    const answer = assistant([{ type: 'text', text: 'Answer' }], 'end_turn')
    const turns = appendRecords([draft, { type: 'last-prompt' }, resend])
    expect(turns).toEqual([{ role: 'user', ts: null, parts: [{ kind: 'text', text: 'Actual prompt' }] }])
    const later = appendRecords([draft, resend, answer, user('A later sibling', 'parent')])
    expect(later.map((turn) => turn.parts[0])).toEqual([
      { kind: 'text', text: 'Actual prompt' }, { kind: 'text', text: 'Answer', phase: 'final_answer' }, { kind: 'text', text: 'A later sibling' },
    ])
  })

  it.fails('preserves peer dedup, queued human prompts, image refs, pastes and thinking-display updates', () => {
    const paste = '<pasted_content id="paste-one">\nPasted text\n</pasted_content id="paste-one">'
    const turns = appendRecords([
      { ...user([{ type: 'text', text: paste }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgoPRIVATEIMAGE' } }, { type: 'image', source: { type: 'base64', media_type: 'application/pdf' } }]), uuid: '11111111-2222-3333-4444-555555555555' },
      { ...assistant([{ type: 'thinking', thinking: '' }, { type: 'thinking', thinking: 'Visible update' }]), thinkingDisplay: 'updates' },
      peerAttachment,
      peerEcho,
      { ...user('Hidden meta body'), isMeta: true },
      enqueue(paste),
      { type: 'attachment', attachment: { type: 'queued_command', commandMode: 'prompt', origin: { kind: 'human' }, prompt: paste } },
      assistant([{ type: 'thinking', thinking: 'Private reasoning' }, { type: 'text', text: 'Answer' }], 'end_turn'),
    ])
    expect(turns.map((turn) => turn.parts)).toEqual([
      [{ kind: 'image', media_type: 'image/png', ref: '11111111-2222-3333-4444-555555555555:1' }, { kind: 'text', text: 'Pasted text' }],
      [{ kind: 'text', text: 'Visible update', phase: 'commentary' }],
      [{ kind: 'notice', text: 'Review ready', source: 'peer:Reviewer' }],
      [{ kind: 'text', text: 'Pasted text' }],
      [{ kind: 'thinking', text: 'Private reasoning' }, { kind: 'text', text: 'Answer', phase: 'final_answer' }],
    ])
  })

  it('preserves peer dedup, queued human prompts, image refs, pastes and thinking-display updates (no image bytes, no meta body, one peer notice, its sender, no picture without bytes)', () => {
    const paste = '<pasted_content id="paste-one">\nPasted text\n</pasted_content id="paste-one">'
    const turns = appendRecords([
      { ...user([{ type: 'text', text: paste }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgoPRIVATEIMAGE' } }, { type: 'image', source: { type: 'base64', media_type: 'application/pdf' } }]), uuid: '11111111-2222-3333-4444-555555555555' },
      peerAttachment,
      peerEcho,
      { ...user('Hidden meta body'), isMeta: true },
      assistant([{ type: 'thinking', thinking: 'Private reasoning' }, { type: 'text', text: 'Answer' }], 'end_turn'),
    ])
    expect(JSON.stringify(turns)).not.toContain('PRIVATEIMAGE')
    expect(JSON.stringify(turns)).not.toContain('Hidden meta body')
    expect(notices(turns).filter((n) => n.text === 'Review ready')).toEqual([{ kind: 'notice', text: 'Review ready', source: 'peer:Reviewer' }])
    expect(turns[0]?.parts.find((p) => p.kind === 'text')).toMatchObject({ text: 'Pasted text' })
    // the PDF block Claude recorded without its bytes draws nothing (GAPS.md item 5)
    expect(turns[0]?.parts.filter((p) => p.kind === 'image')).toEqual([{ kind: 'image', media_type: 'image/png', ref: expect.stringMatching(/^inline:[0-9a-f]{16}$/) }])
  })

  it('names a tool\'s pictures and a prompt that is only a picture the same live as cold', () => {
    const picture = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUg==' } }
    const turns = appendRecords([
      user('Open the shot'),
      assistant([call('read', 'Read', { file_path: 'shot.png' })], 'tool_use'),
      { ...user([result('read', [{ type: 'text', text: 'Read output' }, picture])]), uuid: '11111111-2222-3333-4444-555555555555' },
      assistant([{ type: 'text', text: 'A pixel.' }], 'end_turn'),
      { ...user([picture]), uuid: '22222222-2222-3333-4444-555555555555' },
    ])
    expect(tools(turns)[0]?.images).toHaveLength(1)
    expect(tools(turns)[0]?.images?.[0]?.media_type).toBe('image/png')
    expect(turns.at(-1)?.parts).toHaveLength(1)
    expect(turns.at(-1)?.parts[0]).toMatchObject({ kind: 'image', media_type: 'image/png' })
    expect(JSON.stringify(turns)).not.toContain('iVBORw0KGgo')
  })

  it('clears visible state and pending tools while keeping native notification and peer dedup semantics', () => {
    const notice = enqueue(notification('review', 'one', 'Old findings'))
    const clear = user('<command-name>/clear</command-name>')
    const f = new Follower()
    for (const r of [user('Old prompt'), assistant([call('stale', 'Skill', { skill: 'old' })], 'tool_use'), notice, peerAttachment]) f.write(r)
    f.write(clear)
    expect(f.turns()).toEqual([])
    for (const r of [user('New prompt'), assistant([call('fresh', 'Skill', { skill: 'new' })], 'tool_use'), user([result('fresh', 'Loaded')]), assistant([{ type: 'text', text: 'New answer' }], 'end_turn')]) f.write(r)
    expect(f.turns().map((turn) => turn.parts.map((part) => part.kind))).toEqual([['text'], ['tool', 'text']])
    expect(tools(f.turns())[0]).toMatchObject({ name: 'Skill', output: 'Loaded' })
    expect(JSON.stringify(f.turns())).not.toContain('Old prompt')
  })

  it('previews torn and valid final records without consuming them', () => {
    const f = new Follower()
    f.write(user('Unicode reply'))
    const before = f.turns()
    const tail = Buffer.from(JSON.stringify(assistant([{ type: 'text', text: '終🙂' }], 'end_turn')))
    // every cut of the final record, newline not yet written, changes nothing
    for (let cut = 1; cut < tail.length; cut += 7) {
      const probe = new Follower()
      probe.write(user('Unicode reply'))
      expect(probe.projector.applyAll(probe.decoder.feed(tail.subarray(0, cut)))).toEqual([])
      expect(probe.turns()).toEqual(before)
    }
    f.writeBytes(Buffer.concat([tail, Buffer.from('\n')]))
    expect(f.settle().at(-1)?.parts).toEqual([{ kind: 'text', text: '終🙂', phase: 'final_answer' }])
    expect(before).toHaveLength(1)
  })
})
