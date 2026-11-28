// The chat service on the core's command table, for a person at a terminal (T7b): `agency chat ls` lists the chats of the
// workers hc holds, `agency chat read <worker>` answers a chat's recent turns. Both read the worker's own transcript
// through the service and send nothing: sending and approving stay with the page, which is a separate row. A worker's
// caller is refused by the table's role gate, as for the agencies rows: one worker has no business in another's chat.
import type { Context } from '@deepseek-ai/cordis'
import { CommandError, type TableResult } from '@agency/commands'
import type { ChatApi } from '@factory-floor/chat-model/api'
import { errorStatus } from '@factory-floor/chat-model/errors'

const CHAT_ROLES = ['person']

/** The prompts a read answers when it names none: the turns of the last few prompts, not a whole history. */
export const READ_PROMPTS = 5

/** A refusal of the service as the table's: the chat errors' words are the kinds the table already has. */
export function commandErrorOf(error: unknown): unknown {
  const { status, error: word } = errorStatus(error)
  if (status === 500 || status === 503) return error
  const kind = word === 'history_changed' ? 'conflict' : word === 'unknown_worker' || word === 'unknown_approval' ? 'not_found' : word
  return new CommandError(kind, error instanceof Error ? error.message : String(error), { cause: error })
}

/** Adds `chat.ls` and `chat.read` to `ctx.commands`; each row leaves with the plugin's fiber. */
export function registerChatCommands(ctx: Context, chat: ChatApi): void {
  ctx.commands.register({
    name: 'chat.ls',
    summary: 'List the chats of the workers hc holds: status, turn, whether a transcript is bound.',
    roles: CHAT_ROLES,
    handler: () => {
      const cards = chat.workers()
      return {
        columns: ['worker', 'harness', 'status', 'turn', 'unseen', 'bound', 'source'],
        rows: cards.map((card) => [card.worker, card.harness ?? '', card.status, card.turn, card.unseen, card.bound, card.source ?? '']),
      } satisfies TableResult
    },
  })

  ctx.commands.register({
    name: 'chat.read',
    summary: 'Read a worker\'s recent turns from its own transcript (the last few prompts and what followed them).',
    roles: CHAT_ROLES,
    params: {
      worker: { type: 'string', required: true, positional: true, description: 'The worker (its hc terminal name or address).' },
      prompts: { type: 'number', description: `The last this many prompts, with their replies (default ${READ_PROMPTS}).` },
      before: { type: 'string', description: 'The `cursor` of an earlier answer: the page of turns before it.' },
    },
    handler: async (params) => {
      const worker = params.worker as string
      const prompts = typeof params.prompts === 'number' ? params.prompts : READ_PROMPTS
      const before = typeof params.before === 'string' ? params.before : undefined
      try {
        const snapshot = await chat.snapshot(worker, { limit: prompts, ...before !== undefined ? { before } : {} })
        const { conversation, worker: card } = snapshot
        return {
          worker: card.worker, harness: card.harness ?? null, status: card.status, bound: card.bound, source: conversation.source,
          ...conversation.unavailable !== undefined ? { unavailable: conversation.unavailable } : {},
          cursor: conversation.cursor ?? null, historyId: conversation.history_id ?? null,
          turns: conversation.turns,
        }
      } catch (error) {
        throw commandErrorOf(error)
      }
    },
  })
}
