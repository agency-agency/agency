// One Source kind configured more than once, in the registry: each copy is filed under its own instance ID, so its stored
// settings, Policy part, receiving scope, Channel check and thread context are its own; a copy that loads after the floor
// started syncs its own Policy part. The kind is a network-free stand-in; the GitHub copies have their own spec.
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { Trigger } from '@factory-floor/core'
import { Commands } from '../../src/infra/commands.ts'
import { SettingsSchema } from '../../src/policy.ts'
import { instanceId, type SourceKind, type SourcePolicyPart } from '../../src/sources/kind.ts'
import { SourceRegistry } from '../../src/sources/registry.ts'
import { testFloor } from '../composition-fixture.ts'

interface BoardConfig extends Record<string, unknown> { observe: boolean; address: string }
type BoardPolicy = Record<string, unknown> & { allowed: { id: string }[] }
const none = { zh: '', en: '' }
/** The copy of a board-shaped kind named `name`: it observes what its stored `observe` says and replies only at its own `address`. */
function board(name: string, sync?: SourcePolicyPart<BoardPolicy>['sync']): SourceKind<BoardConfig> {
  const id = instanceId('board', name)
  return {
    kind: 'board', ...name ? { id } : {}, title: { zh: id, en: id }, description: none, fields: [], health: [id],
    schema: z.object({ observe: z.boolean().default(false), address: z.string().default('') }).strict(),
    scope: (_input, config) => ({ listened: true, observed: config.observe }),
    channel: { allowed: (address, config) => address.to === config.address, send: async () => 'sent', link: () => ({ url: '', label: none }) },
    threadContext: { messageId: () => 'm', read: async (_commands, _trigger, _part, _cursor, config) => ({ messages: [], body: { address: config.address } }) },
    policy: { schema: z.object({ allowed: z.array(z.object({ id: z.string() }).strict()).default([]) }).strict() as z.ZodType<BoardPolicy>,
      fields: [], explicit: none, ...sync ? { sync } : {} },
  }
}
const trigger = (source: string): Trigger => ({ id: `${source}:1`, source, threads: [{ source, id: '1' }], actor: { source, id: 'alice' },
  human: true, at: '2026-11-28T00:00:00.000Z', text: 'hello', meta: {} })

describe('one kind configured twice', () => {
  const settings = SettingsSchema.parse({
    sources: { board: { enabled: true, config: { address: 'a' } }, 'board.two': { enabled: true, config: { observe: true, address: 'b' } },
      'board.gone': { enabled: true, config: { address: 'c' } } },
    policy: { sources: { board: { allowed: [{ id: 'alice' }] }, 'board.two': { allowed: [{ id: 'bob' }] } } },
  })
  const registry = () => {
    const sources = new SourceRegistry(() => settings)
    sources.register(board('')); sources.register(board('two'))
    return sources
  }
  it('files each copy\'s stored settings and Policy part under its own ID, and keeps a stored copy whose plugin is not loaded under its kind', () => {
    const sources = registry()
    expect(sources.instances().map(item => [item.id, item.kind, item.config, item.installed])).toEqual([
      ['board', 'board', { observe: false, address: 'a' }, true], ['board.two', 'board', { observe: true, address: 'b' }, true],
      ['board.gone', 'board', { address: 'c' }, false]])
    expect(sources.policyPart('board')?.allowed).toEqual([{ id: 'alice' }])
    expect(sources.policyPart('board.two')?.allowed).toEqual([{ id: 'bob' }])
    expect(sources.scope({ source: 'board.gone', meta: {} })).toEqual({ listened: false, reason: 'source_not_installed' })
  })
  it('answers scope, Channel and thread context of a Trigger with the configuration of the copy it came from', async () => {
    const sources = registry()
    expect(sources.scope({ source: 'board', meta: {} })).toEqual({ listened: true, observed: false })
    expect(sources.scope({ source: 'board.two', meta: {} })).toEqual({ listened: true, observed: true })
    expect(sources.channelAllowed({ source: 'board.two', address: { to: 'b' } })).toBe(true)
    expect(sources.channelAllowed({ source: 'board.two', address: { to: 'a' } })).toBe(false)
    expect(sources.channelAllowed({ source: 'board', address: { to: 'a' } })).toBe(true)
    const commands = new Commands({}, new AbortController().signal)
    expect((await sources.threadContext(trigger('board.two'))!.read(commands, 'thread')).body).toEqual({ address: 'b' })
    expect((await sources.threadContext(trigger('board'))!.read(commands, 'thread')).body).toEqual({ address: 'a' })
  })
  it('syncs the Policy part of a copy that loads after the start, under that copy\'s ID', async () => {
    const floor = await testFloor({ settings: { policy: { sources: { 'board.two': { allowed: [] } } } } })
    const run = vi.fn(async () => ({ allowed: [{ id: 'carol' }] }))
    floor.floor.sources.register(board('two', { label: none, ready: () => true, run }))
    await vi.waitFor(() => expect(floor.store.settings().policy.sources['board.two']?.allowed).toEqual([{ id: 'carol' }]))
    expect(run).toHaveBeenCalledTimes(1)
    await floor.remove()
  })
})
