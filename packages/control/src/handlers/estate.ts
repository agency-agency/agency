// `estate`: the work in process per recipe beside the open Intents no live Ticket works on (`@factory-floor/floor/estate`). A read:
// it writes nothing and opens the intent files read-only. The brain's `orchestrator_estate` answers the same `floorEstate`.
import { z } from 'zod'
import { floorEstate, type Estate } from '@factory-floor/floor/estate'
import type { HandlerDeps } from './port.ts'
import { parse, type ControlHandler } from './router.ts'

const EstateSchema = z.object({}).strict()

export function estateOf(deps: HandlerDeps): Promise<Estate> {
  return floorEstate(deps.floor)
}

export function estateHandlers(deps: HandlerDeps): Record<string, ControlHandler> {
  return { estate: params => { parse(EstateSchema, params); return estateOf(deps) } }
}
