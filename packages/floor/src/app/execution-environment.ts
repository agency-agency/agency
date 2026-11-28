// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/app/execution-environment.ts
// Changed: variables are `AGENCY_TICKET*` (no blocked-commands variable); `Deployment` is `Machine`; imports re-pointed.
/** Execution environment variables exposed to prepare commands and documented in worker instructions; never contains credentials. */
import { join } from 'node:path'
import type { Ticket, Trigger } from '@factory-floor/core'
import type { Machine } from '../machine.ts'
import type { Settings } from '../policy.ts'
import { sourceId, type Localized, type VariableSpec } from '../sources/kind.ts'
import type { SourceRegistry } from '../sources/registry.ts'

/** Variables registered by the Executor; `ticket` entries are populated only when a ticket is present. */
export const EXECUTOR_VARIABLES: readonly (VariableSpec & { ticket?: true })[] = [
  { key: 'AGENCY_TICKET_DIR', ticket: true, description: { zh: '这个工单的执行目录；工作者在其中工作', en: 'This ticket\'s directory; the worker works in it' } },
  { key: 'AGENCY_TICKET_NAME', ticket: true, description: { zh: '工单的短名，也是执行目录的名字', en: 'The ticket\'s short name, also its directory\'s name' } },
  { key: 'AGENCY_TICKET', ticket: true, description: { zh: '工单 id', en: 'The ticket id' } },
]
export interface Variable { key: string; value: string; description: Localized; owner: string }

export const executionRoot = (settings: Settings, stateDir: string): string => settings.executor.directory || join(stateDir, 'work')

/** Lists all declared variables grouped by owner; `enabled` is false for Sources that are currently switched off. */
export function declaredVariables(sources: SourceRegistry, settings?: Settings): { owner: string; enabled: boolean; variables: readonly VariableSpec[] }[] {
  const on = new Set(sources.environments(settings).map(item => sourceId(item.kind)))
  return [{ owner: 'executor', enabled: true, variables: EXECUTOR_VARIABLES },
    ...sources.declarations().map(({ kind, variables }) => ({ owner: kind, enabled: on.has(kind), variables }))]
}

export function environmentOf(input: { machine: Machine; sources: SourceRegistry; settings: Settings; ticket?: { id: string; name: string; directory: string }; trigger?: Trigger }): Variable[] {
  const { machine, sources, settings, ticket, trigger } = input
  const executor: Record<string, string> = ticket ? { AGENCY_TICKET_DIR: ticket.directory, AGENCY_TICKET_NAME: ticket.name, AGENCY_TICKET: ticket.id } : {}
  const result: Variable[] = EXECUTOR_VARIABLES.filter(spec => !spec.ticket || ticket).map(spec => ({ key: spec.key, value: executor[spec.key] ?? '', description: spec.description, owner: 'executor' }))
  for (const { kind, environment, config } of sources.environments(settings)) {
    const values = environment.values({ machine, config, ...trigger ? { trigger } : {} })
    for (const spec of environment.variables.filter(spec => !spec.ticket || ticket)) result.push({ key: spec.key, value: values[spec.key] ?? '', description: spec.description, owner: sourceId(kind) })
  }
  return result
}

/** Combines a ticket's fixed directory, name, and origin trigger with the floor's current settings. */
export function ticketEnvironment(input: { machine: Machine; sources: SourceRegistry; settings: Settings; ticket: Ticket; trigger?: Trigger }) {
  const { ticket, trigger, ...rest } = input
  const values = { id: ticket.id, name: ticket.execution?.name ?? '', directory: ticket.execution?.directory ?? '' }
  return environmentOf({ ...rest, ticket: values, ...trigger ? { trigger } : {} })
}
export function environmentLines(variables: Variable[]): string {
  return variables.map(variable => `- ${variable.key} = ${JSON.stringify(variable.value)}: ${variable.description.en}.`).join('\n')
}
