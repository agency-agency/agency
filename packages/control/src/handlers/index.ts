// The built-in handlers, registered on a router with the roles the method table names. `recipe.reload`, `worker.adopt`,
// `worker.discover`, `worker.handover`, `up` and `down` are in the table but registered by the parts that own them (the
// floor's config reload, the standing workers) through `ctx.control.register`.
import { METHODS, type BuiltinMethod } from '../protocol.ts'
import { estateHandlers } from './estate.ts'
import { floorHandlers } from './floor.ts'
import type { HandlerDeps } from './port.ts'
import type { ControlHandler, ControlRouter } from './router.ts'
import { ticketHandlers } from './tickets.ts'
import { viewHandlers } from './views.ts'
import { workerHandlers } from './workers.ts'
import { workHandlers } from './work.ts'

export function builtinHandlers(deps: HandlerDeps): Partial<Record<BuiltinMethod, ControlHandler>> {
  return { ...floorHandlers(deps), ...estateHandlers(deps), ...ticketHandlers(deps), ...workHandlers(deps), ...viewHandlers(deps), ...workerHandlers(deps) }
}

/**
 * Registers every built-in handler on `router`.
 * @returns the disposer that removes them all.
 * @throws when a handler names a method the table does not have.
 */
export function installBuiltins(router: ControlRouter, deps: HandlerDeps): () => void {
  const disposers = Object.entries(builtinHandlers(deps)).map(([method, handler]) => {
    if (!Object.hasOwn(METHODS, method)) throw new Error(`the built-in handler ${method} is not in the method table`)
    return router.register(method, handler, { roles: METHODS[method as BuiltinMethod].roles })
  })
  return () => { for (const dispose of disposers) dispose() }
}

export { ControlRouter, controlErrorOf, describe, type ControlCaller, type ControlHandler, type HandlerCall, type RegisterOptions } from './router.ts'
export { resolveHello, HelloSchema, type IdentityHost } from './identity.ts'
export { status } from './floor.ts'
export { estateOf } from './estate.ts'
export type { ControlFloor, ControlHc, HandlerDeps, PersonDecisions } from './port.ts'
