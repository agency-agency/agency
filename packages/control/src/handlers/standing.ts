// The standing-worker methods of the control table (plan P2 §2.7, F18): `up`, `down` and `worker.adopt`. The floor's
// standing workers (`@factory-floor/floor` `Standing`) answer them; the brain plugin registers them through
// `ctx.control.register`, so a floor without it answers `not_found`. `worker.discover` and `worker.handover` are in the
// table and registered by nothing tonight: they answer `not_found` (cut from F18).
import { z } from 'zod'
import { METHODS } from '../protocol.ts'
import { parse, type ControlHandler, type RegisterOptions } from './router.ts'

/** What the standing workers answer; `@factory-floor/floor`'s `Standing` is one. */
export interface StandingPort {
  up(mode: 'plan' | 'existing' | 'fresh'): Promise<unknown>
  down(reason: string): Promise<unknown>
  adopt(terminal: string, as: string, options: { force?: boolean; role?: 'brain' | 'worker'; recipe?: string }): Promise<unknown>
}

/** Where the methods go: `ctx.control`, or a router in a spec. */
export interface StandingRegistry {
  register(method: string, handler: ControlHandler, options: RegisterOptions): () => void
}

export const UpSchema = z.object({ mode: z.enum(['plan', 'existing', 'fresh']).default('existing') }).strict()
export const DownSchema = z.object({ reason: z.string().trim().min(1).max(500) }).strict()
export const AdoptSchema = z.object({
  terminal: z.string().trim().min(1).max(128),
  as: z.string().trim().min(1).max(32),
  role: z.enum(['brain', 'worker']).optional(),
  recipe: z.string().trim().min(1).max(64).optional(),
  force: z.boolean().optional(),
}).strict()

export const STANDING_METHODS = ['up', 'down', 'worker.adopt'] as const

export function standingHandlers(standing: StandingPort): Record<(typeof STANDING_METHODS)[number], ControlHandler> {
  return {
    up: params => standing.up(parse(UpSchema, params).mode),
    down: params => standing.down(parse(DownSchema, params).reason),
    'worker.adopt': params => {
      const { terminal, as, ...options } = parse(AdoptSchema, params)
      return standing.adopt(terminal, as, options)
    },
  }
}

/** Registers `up`, `down` and `worker.adopt` with the roles of the method table; returns the disposer that removes them. */
export function installStanding(registry: StandingRegistry, standing: StandingPort): () => void {
  const disposers = Object.entries(standingHandlers(standing)).map(([method, handler]) =>
    registry.register(method, handler, { roles: METHODS[method as (typeof STANDING_METHODS)[number]].roles }))
  return () => { for (const dispose of disposers.reverse()) dispose() }
}
