// The floor's methods as rows of the core's command table: each name of `protocol.ts` METHODS with the roles,
// the summary and the stream flag it names there, the parameters the generic client builds a command line from, and the
// handler of `handlers/`. The parameters are a description for discovery and a first check by the table (a name it does not
// know, a value of the wrong type); each handler still validates its own params with zod, so its refusals and messages are
// the ones the floor always gave. A method that is in the table and that nothing registers (`worker.discover`,
// `worker.handover`) answers `not_found`, as the docs say.
import { CommandError, type CommandCall, type CommandSpec, type ParamSpec } from '@agency/commands'
import { ControlError } from '@agency/rpc'
import { builtinHandlers } from './handlers/index.ts'
import type { HandlerDeps } from './handlers/port.ts'
import { controlErrorOf, describe, type ControlCaller, type ControlHandler, type HandlerCall } from './handlers/router.ts'
import { METHODS, type ControlRole, type HelloResult } from './protocol.ts'
import type { CallerIdentity } from '@factory-floor/floor/runtime-types'

const str = (description: string, extra: Partial<ParamSpec> = {}): ParamSpec => ({ type: 'string', description, ...extra })
const num = (description: string, extra: Partial<ParamSpec> = {}): ParamSpec => ({ type: 'number', description, ...extra })
const flag = (description: string): ParamSpec => ({ type: 'boolean', description })
const json = (description: string): ParamSpec => ({ type: 'json', description })
const id = str('The Ticket id.', { positional: true })

/** The parameters of each method; one the table does not list takes none. */
export const PARAMS: Readonly<Record<string, Record<string, ParamSpec>>> = {
  pause: { reason: str('Why (required).') },
  resume: { reason: str('Why.') },
  ps: { all: flag('Include the ended workers.'), agency: str('Only the workers of this agency, by its id.') },
  say: { text: str('What to tell the floor.', { positional: true, many: false }), to: str('Tell this Ticket\'s worker instead of the floor.'), id: str('An id for the request.'),
    recipe: str('Run the request under this recipe instead of the floor\'s default.') },
  'ticket.ls': { open: flag('Open Tickets only.'), agency: str('Only the Tickets of this agency, by its id.'), limit: num('At most this many (default 100).') },
  'ticket.show': { id },
  'ticket.note': { id, text: str('The fact the worker is told.', { positional: true }) },
  'ticket.retry': { id, recipe: str('Run the retry under this recipe.') },
  'ticket.close': { id, reason: str('Why it ends (required).'), target: str('What the reason points at, where it needs one.') },
  'ticket.handoff': { id, to: str('The recipe the Ticket runs under next (required).') },
  'ticket.block': { id, on: str('What it waits on (required).'), why: str('Why (required).') },
  'ticket.resolve': { id, text: str('The answer its worker is told.', { positional: true }) },
  'inbox.leave': { id, text: str('The message the worker reads.', { positional: true }), message: str('An id for the message; leaving it again with the same text answers the one kept.') },
  'inbox.ls': { id: str('The Ticket id; without it, every open Ticket\'s messages.', { positional: true }) },
  'inbox.read': {},
  'inbox.ack': { ids: json('The message ids to acknowledge, as a list; without it, every message the worker read.') },
  report: {
    state: str('progress, ready, blocked, failed or dropped.', { positional: true }), summary: str('What happened.', { positional: true }),
    human_action: json('What a person must do, as a string (required with blocked); null clears the pending one.'), question_for_trigger_id: str('The Trigger whose asker the question is for.'),
    reply_to_trigger_id: str('The Trigger this report answers.'), pr_number: num('The pull request of this Ticket\'s work, which the Ticket then follows; null for none.', { nullable: true }), ticket: str('Ignored: a worker reports on its own Ticket only.'),
  },
  'workflow.start': {
    script: str('The script path.', { positional: true }), cwd: str('The absolute directory every node works in.'), args: json('The value the script reads as args.'),
    recipe: str('The nodes\' default recipe.'), pair: str('An alias of recipe.'), max_agents: num('The run\'s lifetime cap on agent() calls.'),
    budget: num('The run\'s token ceiling.'), trigger_id: str('The request\'s trigger; repeating it returns its run.'),
  },
  'workflow.status': { run: str('The run id.', { positional: true }) },
  'workflow.trace': { run: str('The run id.', { positional: true }) },
  'workflow.abort': { run: str('The run id.', { positional: true }), reason: str('Why.') },
  'workflow.hold': { run: str('The run id.', { positional: true }), reason: str('Why.') },
  'workflow.resume': { run: str('The run id.', { positional: true }) },
  'scheduled.outcomes': { item: str('Only this item\'s occurrences.', { positional: true }), agency: str('Only the items of this agency, by its id.'), limit: num('At most this many, newest due first (default 20).') },
  view: { name: str('The view name.', { positional: true }), sql: flag('Print the view\'s SQL instead of running it.'), limit: num('At most this many rows.') },
  'recipe.show': { name: str('The recipe name.', { positional: true }) },
  'recipe.check': { name: str('Check this recipe only.', { positional: true }) },
  'worker.read': { worker: str('The worker.', { positional: true }), lines: num('The last this many lines.') },
  'worker.send': {
    worker: str('The worker.', { positional: true }), text: str('What to type.', { positional: true }), wait: flag('Wait until the worker has taken the text.'),
    if: str('Send only if the worker is idle or working.'), force: flag('Send although the worker\'s program is blocked on a question.'), timeout: num('Seconds to wait.'),
  },
  'approval.answer': { worker: str('The worker whose terminal waits on a permission prompt.', { positional: true }), decision: str('approve or deny.', { positional: true }) },
  'worker.adopt': { terminal: str('The hc terminal.', { positional: true }), as: str('The standing worker it becomes (required).'), role: str('Its role when no standing entry of that name sets one (only worker).'),
    recipe: str('Its recipe.'), force: flag('Adopt a terminal labelled owner=… (a person\'s own terminal) anyway.') },
  up: { mode: str('plan, existing or fresh (default existing).') },
  down: { reason: str('Why (required).') },
  'tools.call': { name: str('The tool.', { positional: true }), arguments: json('The tool\'s arguments.') },
  'events.watch': { since: num('Start after this event seq (default: now).'), frames: str('`relay` for the workers as relay frames.') },
}

/** `hello` belongs to the socket: it is answered by the identity resolvers, not by a row. */
const SOCKET_OWNED: ReadonlySet<string> = new Set(['hello'])

/** The caller as a handler sees it: who the socket's `hello` resolved, and what it answered. */
function identityOf(caller: CommandCall['caller']): CallerIdentity {
  switch (caller.role) {
    case 'worker': return { role: 'worker', worker: String(caller.worker), ticket: String(caller.ticket), assignment: String(caller.assignment) }
    default: return { role: 'person' }
  }
}

/** A floor handler as a row's handler: the table's call becomes the handler's call. */
export function asRowHandler(method: string, handler: ControlHandler): CommandSpec['handler'] {
  return (params, call) => handler(params, {
    method, identity: identityOf(call.caller), hello: call.caller.hello as HelloResult, signal: call.signal,
    connection: { notify: (_method, notification) => call.notify(notification), close: () => { call.close?.() } },
  } satisfies HandlerCall)
}

/** The row a floor method makes. */
export function commandOf(method: string, handler: ControlHandler, options: { roles: readonly ControlRole[]; summary?: string; params?: Record<string, ParamSpec> }): CommandSpec {
  const known = Object.hasOwn(METHODS, method) ? METHODS[method as keyof typeof METHODS] : undefined
  return {
    name: method,
    summary: options.summary ?? known?.summary ?? `The floor's ${method}.`,
    params: options.params ?? PARAMS[method] ?? {},
    roles: options.roles,
    stream: known !== undefined && 'stream' in known,
    handler: asRowHandler(method, handler),
  }
}

/** Every built-in method with its handler and the roles the method table names; `hello` is the socket's own. */
export function floorMethods(deps: HandlerDeps): { method: string; handler: ControlHandler; roles: readonly ControlRole[] }[] {
  return Object.entries(builtinHandlers(deps)).flatMap(([method, handler]) => {
    if (!Object.hasOwn(METHODS, method)) throw new Error(`the built-in handler ${method} is not in the method table`)
    if (SOCKET_OWNED.has(method)) return []
    return [{ method, handler, roles: METHODS[method as keyof typeof METHODS].roles }]
  })
}

/** The floor's errors as the table's: a refusal keeps its kind, hint, data, uncertain flag and JSON-RPC code. */
export function mapFloorError(error: unknown): CommandError | undefined {
  const mapped = controlErrorOf(error)
  if (!(mapped instanceof ControlError)) return undefined
  return new CommandError(mapped.kind, mapped.message, {
    ...mapped.hint !== undefined ? { hint: mapped.hint } : {},
    ...Object.keys(mapped.data).length ? { data: mapped.data } : {},
    ...mapped.uncertain ? { uncertain: true } : {},
    rpcCode: mapped.rpcCode,
    cause: error,
  })
}

/** A `hello` resolved by the floor, as the caller the table and the socket carry: the identity, and what hello answers. */
export function callerOf(resolved: { identity: ControlCaller; result: HelloResult }): CommandCall['caller'] {
  return { ...resolved.identity.identity, label: describe(resolved.identity.identity), hello: resolved.result }
}
