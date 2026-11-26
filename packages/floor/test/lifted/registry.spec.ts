// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), tests/registry.spec.ts
// Changed: the registry's cases over the network-free chat and tracker test kinds; links take no deployment and thread contexts have no images; kind-specific assertions dropped (listed at the end).
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { OutboundMessage } from '@factory-floor/core'
import { HealthBoard } from '@factory-floor/store'
import { sourceContextOf, type SourceContextDeps } from '../../src/app/source-context.ts'
import { Commands } from '../../src/infra/commands.ts'
import { SettingsSchema } from '../../src/policy.ts'
import type { SourceKind } from '../../src/sources/kind.ts'
import { SourceRegistry } from '../../src/sources/registry.ts'
import { chatChannel, chatKind, chatTrigger, chatTriggerId, sent } from './chat-kind.ts'
import { trackerKind } from './tracker-kind.ts'

const probe: SourceKind<{ interval: number }> = {
  kind: 'probe', title: { zh: '探针', en: 'Probe' }, description: { zh: '', en: '' }, health: [],
  schema: z.object({ interval: z.number().int().min(1).default(5) }).strict(),
  fields: [{ key: 'interval', type: 'number', min: 1, max: 60, label: { zh: '间隔', en: 'Interval' } }],
}

describe('Source registry', () => {
  it('lists every installed kind with defaults, in id order, followed by stored instances whose kind is not installed', () => {
    const settings = SettingsSchema.parse({ sources: { probe: { enabled: false, config: { interval: 9 } }, retired: { enabled: true, config: { x: 1 } } } })
    const sources = new SourceRegistry(() => settings)
    sources.register(probe); sources.register(trackerKind)
    expect(sources.instances()).toEqual([
      { id: 'probe', kind: 'probe', enabled: false, config: { interval: 9 }, installed: true },
      { id: 'tracker', kind: 'tracker', enabled: true, config: { pollSeconds: 60, failuresBeforeError: 3,
        observeIssues: false, observePulls: false, observeComments: false, observeCi: false }, installed: true },
      { id: 'retired', kind: 'retired', enabled: true, config: { x: 1 }, installed: false },
    ])
  })
  it('validates submitted instances with the kind schema and refuses kinds that are not installed', () => {
    const sources = new SourceRegistry(() => SettingsSchema.parse({}))
    sources.register(probe)
    expect(sources.validate('probe', { enabled: true, config: {} })).toEqual({ enabled: true, config: { interval: 5 } })
    expect(() => sources.validate('probe', { enabled: true, config: { interval: 0 } })).toThrow()
    expect(() => sources.validate('missing', { enabled: true, config: {} })).toThrow('not installed')
  })
  it('sends, links and reads a kind\'s Threads through its own channel and context, and nothing for a kind without them', async () => {
    const sources = new SourceRegistry(() => SettingsSchema.parse({ sources: { probe: { enabled: true, config: { interval: 7 } } } }))
    const sent: OutboundMessage[] = []
    const read: unknown[] = []
    sources.register({ ...probe,
      channel: { send: async (_host, message) => { sent.push(message); return 'sent' },
        link: address => ({ url: `https://probe/${address.room}`, label: { zh: '探针', en: 'Probe' } }) },
      threadContext: { messageId: trigger => String(trigger.meta.id), read: async (_commands, trigger, part, cursor, config) => {
        read.push([trigger.id, part, cursor, config.interval])
        return { messages: [{ id: 'm1', from: 'u', at: '1', text: '' }],
          body: { page: cursor ?? 'first' } }
      } } })
    const commands = {} as Commands
    const message = (source: string): OutboundMessage => ({ id: 'r1', channel: { source, thread: 'probe:1', address: { room: 'r' } },
      text: 'hi', kind: 'reply' })
    expect(await sources.send(message('probe'), commands)).toBe('sent')
    expect(sent).toEqual([message('probe')])
    // A kind that is not installed keeps its replies waiting; links to it have no page.
    expect(await sources.send(message('retired'), commands)).toBe('waiting')
    expect(sources.link(message('probe').channel)).toEqual({ url: 'https://probe/r', label: { zh: '探针', en: 'Probe' } })
    expect(sources.link(message('retired').channel)).toEqual({ url: '', label: { zh: 'retired', en: 'retired' } })
    const trigger = { id: 't1', source: 'probe', threads: [{ source: 'probe', id: '1' }], actor: { source: 'probe', id: 'u' }, human: true,
      at: '', text: 'hi', meta: { id: 'm1' } }
    const context = sources.threadContext(trigger)!
    expect(context.messageId).toBe('m1')
    expect(await context.read(commands, 'thread', '2')).toMatchObject({ body: { page: '2' } })
    expect(read).toEqual([['t1', 'thread', '2', 7]])
    // A kind without a channel or a context has neither.
    sources.register({ ...probe, kind: 'quiet' })
    expect(await sources.send(message('quiet'), commands)).toBe('gone')
    expect(sources.threadContext({ ...trigger, source: 'quiet' })).toBeUndefined()
  })
  it('refuses a kind that declares a health entry another kind or the floor itself reports, and gives up its entries at unregister', () => {
    const board = new HealthBoard()
    // Pre-claim built-in health entries; sync:* entries are reserved for settings sync.
    for (const name of ['runtime', 'reply']) board.claim(name)
    const sources = new SourceRegistry(() => SettingsSchema.parse({}), board)
    const unregister = sources.register(trackerKind)
    expect(() => sources.register({ ...probe, health: ['tracker'] })).toThrow('declares the health entry tracker')
    for (const name of ['runtime', 'reply', 'sync:tracker']) expect(() => sources.register({ ...probe, health: ['probe', name] })).toThrow(name)
    expect(sources.kind('probe')).toBeUndefined()
    sources.register({ ...probe, health: ['probe'] })
    const context = (kind: { kind: string; health: readonly string[] }) => sourceContextOf({ sources } as unknown as SourceContextDeps, kind)
    const first = context(trackerKind)
    first.report('tracker', { state: 'ready', detail: 'ok' })
    expect(board.all.tracker).toEqual({ state: 'ready', detail: 'ok' })
    expect(() => first.report('probe', { state: 'ready', detail: '' })).toThrow('has no health entry probe')
    // A report sent after its kind unregisters (such as from an exiting CLI listener) is ignored and does not affect a later registration.
    unregister()
    expect(() => first.report('tracker', { state: 'error', detail: 'WARN exiting' })).not.toThrow()
    expect(board.all.tracker).toBeUndefined()
    sources.register(trackerKind)
    first.report('tracker', { state: 'error', detail: 'late' })
    expect(board.all.tracker).toEqual({ state: 'starting', detail: '' })
    context(trackerKind).report('tracker', { state: 'ready', detail: 'again' })
    expect(board.all.tracker).toEqual({ state: 'ready', detail: 'again' })
  })
  it('names the Trigger whose message a Trigger\'s message answers, where its kind can', () => {
    const sources = new SourceRegistry(() => SettingsSchema.parse({}))
    sources.register(chatKind); sources.register(trackerKind)
    const reply = chatTrigger({ messageId: 'm_2', chatId: 'c_1', sender: 'u_alice', text: 'yes', parentId: 'm_1' })
    expect(sources.repliesTo(reply)).toBe(chatTriggerId('m_1'))
    expect(sources.repliesTo({ ...reply, meta: { ...reply.meta, parentId: undefined } })).toBeUndefined()
    expect(sources.repliesTo({ ...reply, source: 'tracker' })).toBeUndefined()
  })
  it('finds what a search query names in each kind\'s terms', () => {
    const sources = new SourceRegistry(() => SettingsSchema.parse({}))
    sources.register(chatKind); sources.register(trackerKind)
    expect(sources.find('#12')).toEqual({ threads: ['tracker:12'], terms: [] })
    expect(sources.find('https://tracker.test/acme/pull/7#comment-3')).toEqual({ threads: ['tracker:7'], terms: [] })
    expect(sources.find('see m_abc and m_abc, m_def')).toEqual({ threads: [], terms: ['m_abc', 'm_def'] })
    expect(sources.find('login fails')).toEqual({ threads: [], terms: [] })
  })
  it('refuses a second registration of one kind and forgets a kind after its disposer runs', () => {
    const sources = new SourceRegistry(() => SettingsSchema.parse({}))
    const dispose = sources.register(probe)
    expect(() => sources.register(probe)).toThrow('already registered')
    dispose()
    expect(sources.instance('probe')).toBeUndefined()
  })
  it('validates each Source\'s part of the Policy with its kind, keeping parts of kinds that are not installed as stored', () => {
    const sources = new SourceRegistry(() => SettingsSchema.parse({ policy: { sources: { chat: { allowed: [{ id: 'u_alice' }] } } } }))
    sources.register(chatKind); sources.register(trackerKind)
    expect(sources.validatePolicy({ chat: { allowed: [{ id: 'u_alice', name: 'Alice' }] }, retired: { allowed: [], x: 1 } }))
      .toEqual({ chat: { allowed: [{ id: 'u_alice', name: 'Alice' }], syncChat: '', admission: {} }, retired: { allowed: [], x: 1 } })
    expect(() => sources.validatePolicy({ chat: { allowed: [{ id: 'alice' }] } })).toThrow()
    expect(sources.policyPart('chat')).toEqual({ allowed: [{ id: 'u_alice' }], syncChat: '', admission: {} })
    expect(sources.policyPart('tracker')).toEqual({ allowed: [], admission: {} })
    sources.register(probe)
    expect(sources.policyPart('probe')).toBeUndefined()
  })
  it('allows a reply only on a Channel whose Source still listens to its chat', () => {
    const settings = SettingsSchema.parse({ sources: { chat: { enabled: true, config: { chats: [{ chatId: 'c_team', listen: 'mentions' }], directMessages: false } } } })
    const sources = new SourceRegistry(() => settings)
    expect(sources.channelAllowed({ source: 'chat', address: { chatId: 'c_team' } })).toBe(false)
    sources.register(chatKind); sources.register(trackerKind)
    expect(sources.channelAllowed({ source: 'chat', address: { chatId: 'c_team' } })).toBe(true)
    expect(sources.channelAllowed({ source: 'chat', address: { chatId: 'c_other' } })).toBe(false)
    // A direct chat's id looks like any chat's; the address says it is direct, and with direct messages off it gets no reply.
    expect(sources.channelAllowed(chatChannel('c_dm', 'm_1', true))).toBe(false)
    expect(sources.channelAllowed({ source: 'tracker', address: { number: '7' } })).toBe(true)
  })
  it('delivers a reply to a direct message under the default settings', async () => {
    const sources = new SourceRegistry(() => SettingsSchema.parse({}))
    sources.register(chatKind)
    const trigger = chatTrigger({ messageId: 'm_dm', chatId: 'c_dm', sender: 'u_alice', text: 'fix it', direct: true })
    const channel = trigger.channel!
    expect(channel.address).toEqual({ chatId: 'c_dm', messageId: 'm_dm', direct: 'true' })
    expect(sources.channelAllowed(channel)).toBe(true)
    const commands = new Commands({}, new AbortController().signal)
    const reply: OutboundMessage = { id: 'reply-1', channel, text: 'Done', kind: 'reply' }
    sent.length = 0
    expect(await sources.send(reply, commands)).toBe('sent')
    expect(sent).toEqual([reply])
  })
})

// Dropped (assertions of a kept case): 'sends, links and reads a kind\'s Threads through its own channel and context, and nothing for a kind without them': its `images` and `image` reads; thread contexts have no images.
// Dropped (assertion of a kept case): 'finds what a search query names in each kind\'s terms': the Feishu kind's unnamed-sender labels; no such Source.
// Dropped (assertion of a kept case): 'delivers a reply to a direct message under the default settings': the lark-cli argv of the Feishu send (`+messages-reply --message-id`); the chat test kind records the message it sends instead.
