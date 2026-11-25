// The pure Ovis rules, with cases ported from Ovis's own tests (claude-api-error.test.ts, conversation-metadata
// .test.ts, conversation.test.ts) where they exist.
import { describe, expect, it } from 'vitest'
import {
  bashStreams, claudeStopMark, claudeTurnEnd, isClaudeStopEntry, localCommandOutput, localCommandStreams,
  stripTerminalControls, taskNotification, unwrapPastes,
} from '../src/claude-rules.ts'
import { claudeCommandSetting, claudeSettings } from '../src/metadata-rules.ts'
import { claudePeerId, claudePeerNotice, isContextClear } from '../src/peer-rules.ts'
import { fixture } from './helpers.ts'

const entry = (value: unknown) => `${JSON.stringify(value)}\n`

describe('claudeTurnEnd (Ovis claude-api-error.test.ts)', () => {
  const recorded = fixture('claude-api-error-2.1.321.jsonl').toString('utf8')
  const answer = entry({ type: 'assistant', message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done' }] } })

  it('reads a turn whose last record is the API error as failed, and one a retry answered as answered', () => {
    expect(claudeTurnEnd(recorded)).toBe('failed')
    expect(claudeTurnEnd(`${recorded}${answer}`)).toBe('answered')
    expect(claudeTurnEnd(`${recorded}${entry({ type: 'user', origin: { kind: 'human' }, message: { role: 'user', content: 'again' } })}`)).toBe('running')
    expect(claudeTurnEnd(`${answer}${entry({ type: 'assistant', message: { role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }] } })}`)).toBe('running')
    expect(claudeTurnEnd('')).toBeNull()
  })

  it('lets Claude\'s own records tell nothing', () => {
    const own = [
      entry({ type: 'user', isMeta: true, message: { role: 'user', content: 'caveat' } }),
      entry({ type: 'user', message: { role: 'user', content: '<local-command-stdout>ok</local-command-stdout>' } }),
      entry({ type: 'assistant', isSidechain: true, message: { role: 'assistant', stop_reason: 'end_turn', content: [] } }),
      entry({ type: 'system', subtype: 'turn_duration' }),
    ].join('')
    expect(claudeTurnEnd(`${recorded}${own}`)).toBe('failed')
  })

  it('reads a typed prompt holding bash tags as a prompt, and bash mode\'s own lines as nothing', () => {
    const human = (content: string) => entry({ type: 'user', origin: { kind: 'human' }, permissionMode: 'default', message: { role: 'user', content } })
    expect(claudeTurnEnd(`${recorded}${human('<bash-stdout>ok</bash-stdout> please explain this output')}`)).toBe('running')
    expect(claudeTurnEnd(`${recorded}${entry({ type: 'user', message: { role: 'user', content: '<bash-input>ls</bash-input>' } })}${entry({ type: 'user', message: { role: 'user', content: '<bash-stdout>ok</bash-stdout><bash-stderr></bash-stderr>' } })}`)).toBe('failed')
  })

  it('reads a prompt taken in from the queue as the turn under way', () => {
    const queued = entry({ type: 'attachment', attachment: { type: 'queued_command', commandMode: 'prompt', prompt: 'and this', origin: { kind: 'human' } } })
    expect(claudeTurnEnd(`${answer}${queued}`)).toBe('running')
    expect(claudeTurnEnd(`${answer}${queued}${recorded.trim().split('\n').at(-1)}\n`)).toBe('failed')
  })
})

describe('stop mark', () => {
  it('matches exactly the two marks', () => {
    expect(claudeStopMark('[Request interrupted by user]')).toBe(true)
    expect(claudeStopMark(' [Request interrupted by user for tool use] ')).toBe(true)
    expect(claudeStopMark('[Request interrupted by user] and more')).toBe(false)
  })

  it('takes only Claude\'s own one-block row as a stop, never a typed or queued one', () => {
    const block = [{ type: 'text', text: '[Request interrupted by user]' }]
    expect(isClaudeStopEntry({ type: 'user' }, block)).toBe(true)
    expect(isClaudeStopEntry({ type: 'user', origin: { kind: 'human' } }, block)).toBe(false)
    expect(isClaudeStopEntry({ type: 'user', permissionMode: 'default' }, block)).toBe(false)
    expect(isClaudeStopEntry({ type: 'user' }, '[Request interrupted by user]')).toBe(false)
    expect(isClaudeStopEntry({ type: 'user' }, [...block, { type: 'text', text: 'more' }])).toBe(false)
  })
})

describe('envelopes', () => {
  it('splits bash output into stdout and stderr, and refuses a partial envelope', () => {
    expect(bashStreams('<bash-stdout>a\n</bash-stdout><bash-stderr>b</bash-stderr>')).toEqual({ stdout: 'a', stderr: 'b' })
    expect(bashStreams('<bash-stderr>only</bash-stderr>')).toEqual({ stdout: '', stderr: 'only' })
    expect(bashStreams('<bash-stdout>torn')).toBeNull()
  })

  it('reads a local command\'s streams, and a closing tag the output prints itself ends nothing', () => {
    expect(localCommandStreams('<local-command-stdout>x</local-command-stdout> <local-command-stderr>y</local-command-stderr>')).toEqual({ stdout: 'x', stderr: 'y' })
    expect(localCommandStreams('<local-command-stdout>a </local-command-stdout> b</local-command-stdout>')).toEqual({ stdout: 'a </local-command-stdout> b', stderr: '' })
    expect(localCommandStreams('prose <local-command-stdout>x</local-command-stdout>')).toBeNull()
    expect(localCommandOutput('<local-command-stdout>  </local-command-stdout>')).toBe('')
  })

  it('strips colours, links and cursor moves in one pass', () => {
    expect(stripTerminalControls('\u001b[31mred\u001b[0m \u001b]8;;http://x\u0007link\u001b]8;;\u0007 \u001b(Bok')).toBe('red link ok')
    expect(stripTerminalControls('cut \u001b[3')).toBe('cut ')
  })

  it('unwraps a matching paste wrapper and leaves a mismatched one alone (Ovis conversation.test.ts)', () => {
    expect(unwrapPastes('<pasted_content id="a">\nbody\n</pasted_content id="a">')).toBe('body')
    expect(unwrapPastes('<pasted_content id="a">\nbody\n</pasted_content id="b">')).toBe('<pasted_content id="a">\nbody\n</pasted_content id="b">')
  })

  it('parses a task notification\'s id, status and summary', () => {
    expect(taskNotification('<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n<summary>done</summary>\n</task-notification>'))
      .toEqual({ taskId: 'b1', status: 'completed', summary: 'done' })
    expect(taskNotification('not one')).toBeNull()
  })
})

describe('records (Ovis transcript-records.ts)', () => {
  it('knows the whole /clear envelope only', () => {
    const user = (content: unknown, extra: object = {}) => ({ type: 'user', message: { role: 'user', content }, ...extra })
    expect(isContextClear(user('<command-name>/clear</command-name>\n<command-message>clear</command-message>\n<command-args></command-args>'))).toBe(true)
    expect(isContextClear(user('<command-name>/clear</command-name>'))).toBe(true)
    expect(isContextClear(user('please /clear the cache'))).toBe(false)
    expect(isContextClear(user('<command-name>/clear</command-name>', { isMeta: true }))).toBe(false)
  })

  it('reads a peer message from its origin or its envelope, and its delivery id', () => {
    const meta = { type: 'user', isMeta: true, origin: { kind: 'peer', from: 's1', msg_id: 'm1' }, message: { role: 'user', content: '<cross-session-message from-name="FUSION">\nR18 is ready\n</cross-session-message>' } }
    expect(claudePeerNotice(meta)).toEqual({ text: 'R18 is ready', source: 'peer:FUSION' })
    expect(claudePeerId(meta)).toBe('s1|m1')
    expect(claudePeerNotice({ type: 'user', origin: { kind: 'peer' }, message: { role: 'user', content: 'x' } })).toBeNull()
    expect(claudePeerNotice({ type: 'attachment', attachment: { type: 'queued_command', origin: { kind: 'peer', name: 'rev', body: 'hi' } } })).toEqual({ text: 'hi', source: 'peer:rev' })
  })
})

describe('settings (Ovis conversation-metadata.test.ts)', () => {
  const said = (text: string) => ({ type: 'user', message: { role: 'user', content: `<local-command-stdout>${text}</local-command-stdout>` } })

  it('reads the forms other Claude Code versions print', () => {
    expect(claudeCommandSetting(said('Set model to `Sonnet 5.5` for this session only'))).toEqual({ model: 'claude-sonnet-5-5', effort: null })
    expect(claudeCommandSetting(said('Set model to `Sonnet 5` and saved as your default for new sessions with `xhigh` effort'))).toEqual({ model: 'claude-sonnet-5', effort: 'xhigh' })
    expect(claudeCommandSetting(said('Set model to `Opus 5 (1M context)` and saved as your default for new sessions'))).toEqual({ model: 'claude-opus-5', effort: null })
    expect(claudeCommandSetting(said('Set model to Opus 4.8 (1M context) (default) and saved as your default for new sessions'))).toEqual({ model: 'claude-opus-4-8', effort: null })
    expect(claudeCommandSetting(said('Set model to \u001b[1mHaiku 4.5\u001b[22m and saved as your default for new sessions'))).toEqual({ model: 'claude-haiku-4-5', effort: null })
    expect(claudeCommandSetting(said('Set effort level to low (saved as your default for new sessions): Quick'))).toEqual({ model: null, effort: 'low' })
  })

  it('takes nothing from a typed prompt, a subagent, or a placeholder model', () => {
    expect(claudeCommandSetting({ ...said('Set model to `Sonnet 5.5`'), origin: { kind: 'human' } })).toEqual({ model: null, effort: null })
    expect(claudeSettings({ type: 'assistant', isSidechain: true, message: { model: 'claude-x' } })).toEqual({})
    expect(claudeSettings({ type: 'assistant', message: { model: '<synthetic>' } })).toEqual({})
    expect(claudeSettings({ type: 'assistant', effort: 'high', message: { model: 'claude-haiku-4-5-20251001' } })).toEqual({ model: 'claude-haiku-4-5-20251001', reasoning_effort: 'high' })
    expect(claudeSettings({ type: 'permission-mode', permissionMode: 'plan' })).toEqual({ permission_mode: 'plan' })
  })
})
