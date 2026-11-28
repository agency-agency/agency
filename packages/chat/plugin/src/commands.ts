// The `chat-commands` Cordis plugin: the chat service on the core's command table, for a person at a terminal.
// `agency chat ls` lists the chats of the terminals hc holds and `agency chat read <worker>` answers a chat's recent
// turns. Both read the worker's own transcript through `ctx.chat` and send nothing: sending and approving belong to
// the page (the `chat-web` row). A worker is refused by the table's role gate, as for the agencies rows: one worker has
// no business in another's chat. Its own row in `@factory-floor/bundle-chat`, after `chat`, as `agencies-commands`
// follows `agencies`. A function plugin: named exports only.
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { CommandError, type CommandErrorKind, type TableResult } from '@agency/commands'
import { PAGE_PROMPTS } from '@factory-floor/chat-model/api'
import { errorStatus } from '@factory-floor/chat-model/errors'
import type {} from './index.ts'

export const name = 'chat-commands'
export const inject = ['chat', 'commands']

/** Who may read a chat: the person. */
const CHAT_ROLES = ['person']

/** The prompts a read answers when it names none: the turns of the last few prompts, not a whole history. */
export const READ_PROMPTS = 5

/** The table's kind for each error word a ChatApi throws (chat-model `errorStatus`); any other word is the handler's own failure. */
const KINDS: Readonly<Record<string, CommandErrorKind>> = {
  history_changed: 'conflict',
  conflict: 'conflict',
  unknown_worker: 'not_found',
  unknown_approval: 'not_found',
  not_found: 'not_found',
  bad_request: 'invalid_params',
  unavailable: 'unavailable',
}

/** A refusal of the chat service as the table's refusal of the same kind; anything else is passed on unchanged (`internal`). */
export function commandErrorOf(error: unknown): unknown {
  const kind = KINDS[errorStatus(error).error]
  if (kind === undefined) return error
  return new CommandError(kind, error instanceof Error ? error.message : String(error), { cause: error })
}

export interface Config {}

export const Config: Schema<Config> = Schema.object({})

export function apply(ctx: Context): void {
  ctx.commands.register({
    name: 'chat.ls',
    summary: 'List the chats of the terminals hc holds: harness, status, turn, whether a transcript is bound.',
    roles: CHAT_ROLES,
    handler: () => ({
      columns: ['worker', 'harness', 'status', 'turn', 'unseen', 'bound', 'source'],
      rows: ctx.chat.workers().map((card) => [card.worker, card.harness ?? '', card.status, card.turn, card.unseen, card.bound, card.source ?? '']),
    } satisfies TableResult),
  })

  ctx.commands.register({
    name: 'chat.read',
    summary: 'Read a worker\'s recent turns from its own transcript: the last few prompts and what followed them.',
    roles: CHAT_ROLES,
    params: {
      worker: { type: 'string', required: true, positional: true, description: 'The worker: its hc terminal name or address.' },
      prompts: { type: 'number', description: `The last this many prompts, with what followed them: 1 to ${PAGE_PROMPTS} (default ${READ_PROMPTS}).` },
      before: { type: 'string', description: 'The `cursor` of an earlier answer: the turns before it.' },
    },
    handler: async (params) => {
      const worker = params.worker as string
      const prompts = params.prompts ?? READ_PROMPTS
      if (!Number.isInteger(prompts) || (prompts as number) < 1 || (prompts as number) > PAGE_PROMPTS) {
        throw new CommandError('invalid_params', `chat.read: --prompts must be a whole number from 1 to ${PAGE_PROMPTS}, got ${String(prompts)}`)
      }
      const before = params.before as string | undefined
      try {
        const { conversation, worker: card } = await ctx.chat.snapshot(worker, { limit: prompts as number, ...before !== undefined ? { before } : {} })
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
