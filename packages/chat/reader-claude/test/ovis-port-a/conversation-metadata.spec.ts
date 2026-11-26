// Derived from devswha/ovis@741a7f1d (MIT), server/conversation-metadata.test.ts
// The Claude cases only, ported to reader-claude's claudeSettings and claudeCommandSetting and to the decoder's
// settings/change events. Fixture: Ovis's MIT recording claude-model-2.1.311.jsonl.
import { describe, expect, it } from 'vitest'
import { projectEntries } from '@factory-floor/chat-model/project'
import type { JournalEntry } from '@factory-floor/chat-model/journal-contract'
import { claudeSettings } from '../../src/metadata-rules.ts'
import { decode, fixture, jsonl } from '../helpers.ts'

const before = { model: 'claude-opus-5-5', reasoning_effort: 'medium' }
/** The metadata the projection shows for `entries`, starting from `before`'s settings. */
function metadataAfter(entries: readonly JournalEntry[]) {
  const seed: JournalEntry[] = [
    { type: 'event', event: { type: 'settings/change', seq: -2, time: 0, id: 'seed-model', stream: 's', data: { key: 'model', value: before.model } } } as unknown as JournalEntry,
    { type: 'event', event: { type: 'settings/change', seq: -1, time: 0, id: 'seed-effort', stream: 's', data: { key: 'reasoning_effort', value: before.reasoning_effort } } } as unknown as JournalEntry,
  ]
  return projectEntries([...seed, ...entries]).metadata
}

describe('recorded conversation model settings', () => {
  it("reads Claude's actual model without deriving effort from thinking content", () => {
    const a = projectEntries(decode(jsonl(
      { type: 'assistant', message: { role: 'assistant', model: 'claude-test', content: [{ type: 'thinking', thinking: 'text' }] } },
      { type: 'assistant', message: { role: 'assistant', model: '<synthetic>' } },
    )).window.entries).metadata
    expect(a).toMatchObject({ model: 'claude-test', reasoning_effort: null })
    const b = projectEntries(decode(jsonl(
      { type: 'assistant', effort: 'high', message: { role: 'assistant', model: 'claude-test' } },
      { type: 'assistant', effort: 'xhigh', message: { role: 'assistant', model: 'claude-test' } },
      { type: 'assistant', message: { role: 'assistant', model: '<synthetic>' } },
    )).window.entries).metadata
    expect(b).toMatchObject({ model: 'claude-test', reasoning_effort: 'xhigh' })
  })

  // Claude Code 2.1.311 as recorded, in order: /model sonnet, /effort xhigh, /model nosuchmodel
  // (refused), /effort ultracode (keeps the effort), /model haiku, /model with its card closed
  it("takes the model and effort Claude's /model and /effort set, before the next answer", () => {
    const { window } = decode(fixture('claude-model-2.1.311.jsonl'))
    const seen: unknown[] = []
    let last = { ...before } as Record<string, unknown>
    for (let n = 1; n <= window.entries.length; n++) {
      const m = metadataAfter(window.entries.slice(0, n))
      const now = { model: m.model, reasoning_effort: m.reasoning_effort, ...(m.permission_mode !== undefined ? { permission_mode: m.permission_mode } : {}) }
      if (now.model !== last.model || now.reasoning_effort !== last.reasoning_effort) seen.push(now)
      last = now
    }
    // each prompt of the recording was sent under the default mode
    expect(seen).toEqual([
      { model: 'claude-sonnet-5-5', reasoning_effort: 'medium', permission_mode: 'default' },
      { model: 'claude-sonnet-5-5', reasoning_effort: 'xhigh', permission_mode: 'default' },
      { model: 'claude-haiku-5-5', reasoning_effort: 'xhigh', permission_mode: 'default' },
    ])
    expect(metadataAfter(window.entries)).toMatchObject({ model: 'claude-haiku-5-5', reasoning_effort: 'xhigh', permission_mode: 'default' })
    expect(claudeSettings({ type: 'assistant', effort: 'high', message: { role: 'assistant', model: 'claude-haiku-4-5-20251001' } }))
      .toEqual({ model: 'claude-haiku-4-5-20251001', reasoning_effort: 'high' })
  })

  it('reads the forms other Claude Code versions print, and keeps the old value for anything else', () => {
    const said = (text: string) => ({ type: 'user', message: { role: 'user', content: `<local-command-stdout>${text}</local-command-stdout>` } })
    const after = (row: Record<string, unknown>) => ({ ...before, ...claudeSettings(row) })
    expect(after(said('Set model to `Sonnet 5.5` for this session only'))).toEqual({ ...before, model: 'claude-sonnet-5-5' })
    expect(after(said('Set model to `Sonnet 5` and saved as your default for new sessions with `xhigh` effort'))).toEqual({ model: 'claude-sonnet-5', reasoning_effort: 'xhigh' })
    expect(after(said('Set model to `Opus 5 (1M context)` and saved as your default for new sessions'))).toEqual({ ...before, model: 'claude-opus-5' })
    expect(after(said('Set model to Opus 4.8 (1M context) (default) and saved as your default for new sessions'))).toEqual({ ...before, model: 'claude-opus-4-8' })
    expect(after(said('Set model to \u001b[1mHaiku 4.5\u001b[22m and saved as your default for new sessions'))).toEqual({ ...before, model: 'claude-haiku-4-5' })
    expect(after(said('Set effort level to low (saved as your default for new sessions): Quick, straightforward implementation'))).toEqual({ ...before, reasoning_effort: 'low' })
    expect(after(said('Set effort level to high (this session only): Comprehensive implementation with extensive testing and documentation · Ultracode on'))).toEqual({ ...before, reasoning_effort: 'high' })
    expect(after({ type: 'system', subtype: 'local_command', commandRun: { command: 'model', args: '' }, content: '<local-command-stdout>Set model to `Fable 5.1` and saved as your default for new sessions</local-command-stdout>' }))
      .toEqual({ ...before, model: 'claude-fable-5-1' })
    for (const unchanged of [
      said('Kept model as `Sonnet 5`'),
      said("Model 'opus xhigh' not found"),
      said('Set effort level to ultracode (this session only): xhigh + dynamic workflow orchestration'),
      said('Set model to `Default (recommended)` and saved as your default for new sessions'),
      said('Set model to `Default (recommended)` and saved as your default for new sessions with `max` effort'),
      said('Set model to `Sonnet 5.5 Turbo` for this session only'),
      said('Set model to `Sonnet 5.05` for this session only'),
      said('Set model to `claude-sonnet-5-5` for this session only'),
      said('Set model to `Nova 6` for this session only'),
      { ...said('Set model to `Sonnet 5.5` for this session only'), permissionMode: 'default' },
      { ...said('Set model to `Sonnet 5.5` for this session only'), origin: { kind: 'human' } },
      { type: 'user', message: { role: 'user', content: '<local-command-stdout>Set model to `Sonnet 5.5`</local-command-stdout> Explain this format.' } },
      { type: 'user', message: { role: 'user', content: '<command-name>/model</command-name>\n<command-args>x <local-command-stdout>Set model to `Sonnet 5.5`</local-command-stdout></command-args>' } },
      { ...said('Set model to `Sonnet 5.5` for this session only'), isSidechain: true },
      { type: 'system', subtype: 'local_command', commandRun: { command: 'effort', args: '' }, content: '<local-command-stdout>Set model to `Sonnet 5.5`</local-command-stdout>' },
      { type: 'system', subtype: 'turn_duration', content: '<local-command-stdout>Set model to `Sonnet 5.5`</local-command-stdout>' },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: '<local-command-stdout>Set model to `Sonnet 5.5`</local-command-stdout>' }] } },
    ] as Record<string, unknown>[]) {
      // a typed prompt still says the permission mode it was sent under
      const { permission_mode: _mode, ...settings } = after(unchanged) as Record<string, unknown>
      expect(settings, JSON.stringify(unchanged)).toEqual(before)
    }
  })
})

describe("Claude Code's permission mode", () => {
  it("leaves a subagent's mode and a transcript that names none out", () => {
    const sidechain = { type: 'user', isSidechain: true, permissionMode: 'bypassPermissions', message: { role: 'user', content: 'go' } }
    expect(claudeSettings(sidechain)).toEqual({})
    expect(projectEntries(decode(jsonl({ type: 'user', message: { role: 'user', content: 'go' } })).window.entries).metadata.permission_mode).toBeUndefined()
    expect(claudeSettings({ type: 'user', permissionMode: 'auto', message: { role: 'user', content: 'go' } })).toEqual({ permission_mode: 'auto' })
  })
})
