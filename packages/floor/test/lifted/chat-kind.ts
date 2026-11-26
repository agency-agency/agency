// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/sources/feishu.ts
// Changed: a network-free chat-shaped test kind for the lifted Policy and registry specs: its scope, reply check, admission rows, search terms, reply parent and Policy part only; no CLI, sync, reader, environment or loops.
/**
 * A chat-shaped Source kind for specs. It receives the chats its config lists (`mentions` or `all` of their messages),
 * the chats it does not list when `otherChats` says so (the row `other`), and direct messages (the row `direct`). Its
 * Policy part lists people (`u_…`), the chat a roster would sync from (`c_…`), and bots (`b_…` or `u_…`). It sends
 * nothing: `send` answers `sent` and records the message in `sent`.
 */
import { z } from 'zod'
import { key, type ChannelRef, type OutboundMessage, type Trigger } from '@factory-floor/core'
import type { SourceKind } from '../../src/sources/kind.ts'

export const CHAT_SOURCE = 'chat'
/** A chat message's Trigger is named after the message, so the one a reply answers is named after its parent. */
export const chatTriggerId = (messageId: string): string => key(CHAT_SOURCE, messageId)
/** The Channel of a reply in `chatId` to `messageId`; a direct chat says so in its address. */
export const chatChannel = (chatId: string, messageId: string, direct = false): ChannelRef =>
  ({ source: CHAT_SOURCE, thread: `${CHAT_SOURCE}:${chatId}:${messageId}`, address: { chatId, messageId, ...direct ? { direct: 'true' } : {} } })

const ChatConfigSchema = z.object({
  chats: z.array(z.object({ chatId: z.string().regex(/^c_[a-zA-Z0-9]+$/), name: z.string().trim().max(60).optional(), listen: z.enum(['mentions', 'all']) }).strict())
    .refine(chats => new Set(chats.map(chat => chat.chatId)).size === chats.length, 'Duplicate chat IDs')
    .default([]),
  directMessages: z.boolean().default(true),
  otherChats: z.enum(['none', 'mentions']).default('none'),
}).strict()
export type ChatConfig = z.infer<typeof ChatConfigSchema>

/** The messages `send` took, oldest first. */
export const sent: OutboundMessage[] = []

export const chatKind: SourceKind<ChatConfig> = {
  kind: CHAT_SOURCE,
  title: { zh: 'chat', en: 'Chat' },
  description: { zh: '', en: 'Receives messages in the chats it lists and direct messages.' },
  schema: ChatConfigSchema,
  fields: [
    { key: 'chats', type: 'rows', label: { zh: 'chats', en: 'Chats' },
      columns: [
        { key: 'chatId', type: 'text', label: { zh: 'chat', en: 'Chat' }, pattern: 'c_[a-zA-Z0-9]+' },
        { key: 'listen', type: 'select', label: { zh: 'listen', en: 'Receive' }, options: [{ value: 'mentions', label: { zh: '@', en: '@ only' } }, { value: 'all', label: { zh: 'all', en: 'All' } }] },
      ] },
    { key: 'otherChats', type: 'select', label: { zh: 'other', en: 'Other chats' }, options: [{ value: 'none', label: { zh: 'none', en: 'Not received' } }, { value: 'mentions', label: { zh: '@', en: '@ only' } }] },
    { key: 'directMessages', type: 'switch', label: { zh: 'direct', en: 'Direct messages' } },
  ],
  health: ['chat'],
  scope({ meta }, config) {
    if (meta.direct === true) return config.directMessages ? { listened: true, observed: false, row: 'direct' } : { listened: false, reason: 'direct_messages_not_allowed' }
    const chat = config.chats.find(item => item.chatId === meta.chatId)
    if (chat) return { listened: true, observed: chat.listen === 'all', row: chat.chatId }
    return config.otherChats === 'mentions' ? { listened: true, observed: false, row: 'other' } : { listened: false, reason: 'chat_not_allowed' }
  },
  // A reply goes only to a chat the Source still receives.
  channel: {
    allowed: (address, config) =>
      chatKind.scope!({ meta: { chatId: address.chatId ?? '', direct: address.direct === 'true' } }, config).listened,
    send: async (_host, message) => { sent.push(message); return 'sent' },
    link: () => ({ url: '', label: { zh: 'chat', en: 'Chat' } }),
  },
  find: query => ({ threads: [], terms: [...new Set(query.match(/m_[A-Za-z0-9_-]+/g) ?? [])] }),
  repliesTo: (trigger: Trigger) => typeof trigger.meta.parentId === 'string' ? chatTriggerId(trigger.meta.parentId) : undefined,
  policy: {
    unnamed: { person: { zh: 'chat user', en: 'Chat user' }, bot: { zh: 'chat bot', en: 'Chat bot' } },
    schema: z.object({
      allowed: z.array(z.object({ id: z.string().regex(/^u_[a-zA-Z0-9]+$/), name: z.string().trim().max(100).optional() }).strict())
        .refine(users => new Set(users.map(user => user.id)).size === users.length, 'Duplicate user ids').default([]),
      syncChat: z.string().regex(/^(c_[a-zA-Z0-9]+)?$/).default(''),
      bots: z.array(z.object({ id: z.string().regex(/^(b|u)_[a-zA-Z0-9]+$/), name: z.string().trim().max(100).optional() }).strict())
        .refine(bots => new Set(bots.map(bot => bot.id)).size === bots.length, 'Duplicate bot ids').optional(),
    }).strict(),
    fields: [
      { key: 'allowed', type: 'rows', label: { zh: 'allowed', en: 'People who may originate work' },
        columns: [{ key: 'id', type: 'text', label: { zh: 'id', en: 'id' }, pattern: 'u_[a-zA-Z0-9]+' }, { key: 'name', type: 'text', label: { zh: 'name', en: 'Name' }, optional: true }] },
      { key: 'syncChat', type: 'text', pattern: '(c_[a-zA-Z0-9]+)?', label: { zh: 'sync', en: 'Sync chat' } },
      { key: 'bots', type: 'rows', label: { zh: 'bots', en: 'Bots whose messages may become candidates' },
        columns: [{ key: 'id', type: 'text', label: { zh: 'id', en: 'id' }, pattern: '(b|u)_[a-zA-Z0-9]+' },
          { key: 'name', type: 'text', label: { zh: 'name', en: 'Name' }, optional: true }] },
    ],
    explicit: { zh: '', en: 'Someone on the list who mentions the agent or messages it directly always makes an explicit request.' },
    rows(stored) {
      const config = ChatConfigSchema.parse(stored)
      const mentions = { zh: '@', en: '@ only' }
      return [
        ...config.chats.map(chat => ({ id: chat.chatId, label: chat.name || chat.chatId, note: chat.listen === 'all' ? { zh: 'all', en: 'All' } : mentions,
          cells: { listedUnaddressed: chat.listen === 'all', unlistedAddressed: true, unlistedUnaddressed: chat.listen === 'all' } })),
        { id: 'other', label: { zh: 'other', en: 'Other chats' }, note: config.otherChats === 'mentions' ? mentions : { zh: 'none', en: 'Not received' },
          cells: { listedUnaddressed: false, unlistedAddressed: config.otherChats === 'mentions', unlistedUnaddressed: false } },
        { id: 'direct', label: { zh: 'direct', en: 'Direct messages' }, note: config.directMessages ? { zh: 'yes', en: 'Received' } : { zh: 'no', en: 'Not received' },
          cells: { listedUnaddressed: false, unlistedAddressed: config.directMessages, unlistedUnaddressed: false } },
      ]
    },
  },
}

/**
 * A person's chat message as the chat kind's Trigger: in `chatId` (direct when `direct`), from `sender`, addressed when it
 * mentions the agent or is direct, on the Thread of its topic root (`rootId`, else the message itself); `parentId` names
 * the message it answers; `at` defaults to now.
 */
export function chatTrigger(input: { messageId: string; chatId: string; sender: string; text: string; direct?: boolean; mentioned?: boolean;
  rootId?: string; parentId?: string; human?: boolean; at?: string }): Trigger {
  const direct = input.direct ?? false, mentioned = input.mentioned ?? false
  const addressed = direct ? { addressed: 'direct' as const } : mentioned ? { addressed: 'mention' as const } : {}
  return { id: chatTriggerId(input.messageId), source: CHAT_SOURCE, threads: [{ source: CHAT_SOURCE, id: `${input.chatId}:${input.rootId ?? input.messageId}` }],
    actor: { source: CHAT_SOURCE, id: input.sender }, human: input.human ?? true, at: input.at ?? new Date().toISOString(), text: input.text, ...addressed,
    channel: chatChannel(input.chatId, input.messageId, direct),
    meta: { chatId: input.chatId, direct, mentioned, ...input.parentId ? { parentId: input.parentId } : {} } }
}
