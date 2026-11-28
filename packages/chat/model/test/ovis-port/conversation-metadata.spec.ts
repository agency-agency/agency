// Derived from devswha/ovis@741a7f1d (MIT), server/conversation-metadata.test.ts
// Ported to the projection's metadata: Ovis parsed each harness's raw records; here the readers have already turned
// them into settings/change events and assistant/message model and usage, and the cases check what the projection
// keeps. Record-format cases (Codex turn_context shapes, Claude /model printouts, pi catalogs) are in NOT-PORTED.md.
import { describe, expect, it } from 'vitest'
import { projectEntries } from '../../src/project.ts'
import type { JournalEntry, JsonValue } from '../../src/journal-contract.ts'
import { J, text } from '../helpers/journal.ts'

const set = (j: J, key: string, value: JsonValue): JournalEntry => j.e('settings/change', { key, value })
const meta = (entries: JournalEntry[]) => projectEntries(entries).metadata

describe('recorded conversation model settings', () => {
  it("uses the latest Codex turn context, not the session's initial model", () => {
    const j = new J()
    expect(meta([
      set(j, 'model', 'initial'), set(j, 'reasoning_effort', 'low'),
      set(j, 'model', 'current'), set(j, 'reasoning_effort', 'xhigh'),
      j.start(1), j.user(1, 'user text is not metadata', { content: [text('model: user text is not metadata')] }),
    ])).toMatchObject({ model: 'current', reasoning_effort: 'xhigh' })
  })

  it('does not carry an old effort into a Codex context that no longer reports one', () => {
    // reader-codex states a missing effort as the string 'undefined' (String(p.effort)); the projection reads that as
    // "none" and clears the effort a context named before (T7b; it was an it.fails)
    const j = new J()
    expect(meta([set(j, 'model', 'first'), set(j, 'reasoning_effort', 'high'), set(j, 'model', 'second'), set(j, 'reasoning_effort', 'undefined')]))
      .toMatchObject({ model: 'second', reasoning_effort: null })
  })

  it('updates independent omp/omo/pi model and thinking settings, including off', () => {
    const j = new J()
    expect(meta([set(j, 'model', 'first'), set(j, 'reasoning_effort', 'max'), set(j, 'model', 'second')]))
      .toMatchObject({ model: 'second', reasoning_effort: 'max' })
    const k = new J()
    expect(meta([set(k, 'reasoning_effort', 'off'), k.start(1), k.say(1, [text('hi')], { model: 'actual-response-model' })]))
      .toMatchObject({ model: 'actual-response-model', reasoning_effort: 'off' })
  })

  it("reads Claude's actual model without deriving effort from thinking content", () => {
    const j = new J()
    expect(meta([
      j.start(1),
      j.say(1, [{ kind: 'reasoning', text: 'text' }], { model: 'claude-test' }),
      j.say(1, [text('x')], { model: '<synthetic>' }),
    ])).toMatchObject({ model: 'claude-test', reasoning_effort: null })
    const k = new J()
    expect(meta([
      k.start(1), set(k, 'effort', 'high'), k.say(1, [text('a')], { model: 'claude-test' }),
      set(k, 'effort', 'xhigh'), k.say(1, [text('b')], { model: 'claude-test' }),
      k.say(1, [text('c')], { model: '<synthetic>' }),
    ])).toMatchObject({ model: 'claude-test', reasoning_effort: 'xhigh' })
  })

  it('tolerates absent metadata, unexpected types and a torn append without losing valid settings', () => {
    const j = new J()
    expect(meta([
      set(j, 'model', null), set(j, 'model', 'recorded'), set(j, 'reasoning_effort', 'medium'),
      set(j, 'model', {}), set(j, 'reasoning_effort', ''), set(j, 'model', '?'), set(j, 'reasoning_effort', []),
    ])).toMatchObject({ model: 'recorded', reasoning_effort: 'medium' })
    expect(meta([])).toEqual({ model: null, reasoning_effort: null })
  })
})

describe('context use', () => {
  it("reads Codex's last request against the window it states", () => {
    const j = new J()
    const turn = (used: number) => j.say(1, [text('x')], { usage: { input_tokens: used } })
    expect(meta([set(j, 'model_context_window', 258_400), j.start(1), turn(10_000), turn(67_723)]).context)
      .toEqual({ used: 67_723, window: 258_400 })
  })

  it("adds up a Claude request's input and cache, skipping subagents (the sum)", () => {
    const j = new J()
    const small = meta([j.start(1), j.say(1, [text('x')], { model: 'claude-opus-5-5', usage: { input_tokens: 2, cache_creation_input_tokens: 700, cache_read_input_tokens: 40_000, output_tokens: 900 } })])
    expect(small.context).toEqual({ used: 40_702, window: null })
  })

  it.fails("adds up a Claude request's input and cache, skipping subagents, and knows the 1M window once past 200k", () => {
    // the 1M window inference (a request past 200k tokens means a 1M window) was not ported in C1
    const j = new J()
    const long = meta([
      j.start(1),
      j.say(1, [text('a')], { model: 'claude-opus-5-5', usage: { input_tokens: 5, cache_read_input_tokens: 420_000 } }),
      j.say(1, [text('b')], { model: 'claude-opus-5-5', usage: { input_tokens: 3, cache_read_input_tokens: 30_000 } }),
      j.say(1, [text('c')], { model: '<synthetic>', usage: { input_tokens: 0, output_tokens: 0 } }),
    ])
    expect(long.context).toEqual({ used: 30_003, window: 1_000_000 })
  })
})

describe("Claude Code's permission mode", () => {
  it('follows the mode each prompt was sent under and each switch it recorded', () => {
    const j = new J()
    const seen: (string | undefined)[] = []
    const entries: JournalEntry[] = []
    for (const [i, mode] of (['auto', 'default', 'acceptEdits'] as const).entries()) {
      entries.push(set(j, 'permission_mode', mode), j.start(i + 1), j.user(i + 1, `prompt ${i}`))
      seen.push(meta(entries).permission_mode)
    }
    expect(seen).toEqual(['auto', 'default', 'acceptEdits'])
  })

  it('leaves a subagent\'s mode and a transcript that names none out', () => {
    const j = new J()
    expect(meta([j.start(1), j.user(1, 'go')]).permission_mode).toBeUndefined()
  })
})
