// The built-in handlers; `commands.ts` registers them as rows of the command table with the roles the method table names.
// `worker.adopt`, `worker.discover`, `worker.handover`, `up` and `down` are in the method table but registered by the part
// that owns them (the standing workers) through `ctx.control.register`.
import type { BuiltinMethod } from '../protocol.ts'
import { estateHandlers } from './estate.ts'
import { floorHandlers } from './floor.ts'
import { mailHandlers } from './mail.ts'
import type { HandlerDeps } from './port.ts'
import type { ControlHandler } from './router.ts'
import { scheduledHandlers } from './scheduled.ts'
import { ticketHandlers } from './tickets.ts'
import { viewHandlers } from './views.ts'
import { workerHandlers } from './workers.ts'
import { workHandlers } from './work.ts'

export function builtinHandlers(deps: HandlerDeps): Partial<Record<BuiltinMethod, ControlHandler>> {
  return { ...floorHandlers(deps), ...estateHandlers(deps), ...scheduledHandlers(deps), ...ticketHandlers(deps), ...mailHandlers(deps), ...workHandlers(deps), ...viewHandlers(deps), ...workerHandlers(deps) }
}

export { controlErrorOf, describe, type ControlCaller, type ControlHandler, type HandlerCall, type HandlerConnection, type RegisterOptions } from './router.ts'
export { resolveHello, resolveWorkerHello, HelloSchema, type IdentityHost } from './identity.ts'
export { status } from './floor.ts'
export { estateOf } from './estate.ts'
export type { ControlFloor, ControlHc, HandlerDeps } from './port.ts'
