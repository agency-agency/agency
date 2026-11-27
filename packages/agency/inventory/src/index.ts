// Concept from deepseek-ai/deepseek-harness@4b399c3 packages/host/plugin-inventory/src/index.ts (the plugin around readPluginInventory); no code taken, LINEAGE.md row mode concept
// Changed: Lifted the function-plugin shape into Cordis agency (name, inject, Config, apply, no default export); registers the read-only `tree` command; entry reading and state mapping live in ./read.ts; Config is an empty Schemastery object.
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import type { TableResult } from '@agency/commands'
import { readInventory } from './read.ts'

export const name = 'inventory'
export const inject = ['commands', 'loader']

export interface Config {}

export const Config: Schema<Config> = Schema.object({})

export function apply(ctx: Context): void {
  ctx.effect(() => ctx.commands.register({
    name: 'tree',
    summary: 'Show the Cordis Loader plugin tree.',
    roles: ['person'],
    async handler(): Promise<TableResult> {
      const entries = await readInventory(ctx)
      return {
        columns: ['id', 'name', 'enabled', 'phase', 'error'],
        rows: entries.map(e => [e.id, e.name, e.enabled, e.phase, e.error ?? '']),
      }
    },
  }))
}

export { readInventory, readInventoryFrom } from './read.ts'
export type { InventoryEntry, InventoryPhase, EntryLike } from './read.ts'
