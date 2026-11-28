// `scheduled.outcomes`: the recent occurrences of scheduled items, each with the Ticket or workflow run it became and how that ended
// (`@factory-floor/floor/scheduled-outcomes`). A read: it writes nothing. The item files and the clock are the heartbeat's own CLI's.
import { z } from 'zod'
import { scheduledOutcomes, type ScheduledOutcomes } from '@factory-floor/floor/scheduled-outcomes'
import type { HandlerDeps } from './port.ts'
import { parse, type ControlHandler } from './router.ts'

const OutcomesSchema = z.object({ item: z.string().min(1).optional(), agency: z.string().min(1).optional(), limit: z.number().int().min(1).max(500).optional() }).strict()

export function outcomesOf(deps: HandlerDeps, params: unknown): ScheduledOutcomes {
  const { item, agency, limit } = parse(OutcomesSchema, params ?? {})
  return scheduledOutcomes(deps.floor.store, { ...item !== undefined && { item }, ...agency !== undefined && { agency }, ...limit !== undefined && { limit } })
}

export function scheduledHandlers(deps: HandlerDeps): Record<string, ControlHandler> {
  return { 'scheduled.outcomes': params => outcomesOf(deps, params) }
}
