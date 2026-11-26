// `estate`: idle capacity per recipe beside the open Intents no live Ticket works on (`@factory-floor/floor/estate`). A read:
// it writes nothing and opens the intent files read-only.
import { z } from 'zod'
import { estate, type Estate, type WipCount } from '@factory-floor/floor/estate'
import { intentDir, SOURCE as INTENT } from '@factory-floor/floor/sources/intent'
import type { HandlerDeps } from './port.ts'
import { parse, type ControlHandler } from './router.ts'

const EstateSchema = z.object({}).strict()

/**
 * Where the Intents are: the installed intent Source's directory, else that Source's default (the master agency's
 * `~/.agency/intent`), which is read for this view only while the Source is off.
 */
function intentsOf(deps: HandlerDeps): { directory: string; source: 'on' | 'off' } {
  const directory = deps.floor.sources.kind(INTENT)?.facts?.(deps.floor.machine).directory
  return typeof directory === 'string' ? { directory, source: 'on' } : { directory: intentDir({ agencyRoot: '' }), source: 'off' }
}

/** Work in process by recipe: the gate's own count when the executor reports it, else the floor's running workers. */
function wipOf(deps: HandlerDeps, reported: WipCount[] | undefined): WipCount[] {
  if (reported) return reported
  const counts = new Map<string, number>()
  for (const view of deps.floor.workers.list()) {
    if (view.role === 'worker' && view.ticket && view.state !== 'ended') counts.set(view.recipe, (counts.get(view.recipe) ?? 0) + 1)
  }
  return [...counts].map(([recipe, count]) => ({ recipe, count }))
}

export function estateOf(deps: HandlerDeps): Promise<Estate> {
  const { floor } = deps
  const conwip = floor.executor.conwip?.()
  return estate({ recipes: floor.machine.recipes, max: conwip?.max ?? null, wip: wipOf(deps, conwip?.wip), paused: floor.paused(),
    store: floor.store, intents: intentsOf(deps) })
}

export function estateHandlers(deps: HandlerDeps): Record<string, ControlHandler> {
  return { estate: params => { parse(EstateSchema, params); return estateOf(deps) } }
}
