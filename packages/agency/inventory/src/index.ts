// Donors: agency-agency/agency@0c1631b (nov-spike) packages/agency/inventory/src/index.ts (the function-plugin shape: name, inject, an empty Config, apply, no default export, and the registered `tree` command); deepseek-ai/deepseek-harness@841f76d3 packages/host/plugin-inventory/src/index.ts `readPluginInventory` (the entries, their fiber phase and the failed fiber's diagnostic), packages/boot/app-boot/src/index.ts `importFailure` (1055-1063) and its `failed to import` label (1121-1125) for the cause of an entry that never got a fiber, and packages/boot/plugin-manager/src/index.ts `listPlugins` (494) for finding the Loader entry by id.
// Changed: roles gone; the prototype's own reader (read.ts) is replaced by DSH's `readPluginInventory`; the columns are DSH's `PluginInventoryEntry` field names; an enabled entry with no phase (its import failed, so it has no fiber, or only a disposed one) gets `failed to import` and the import's own message, by the same three lines `importFailure` has (the function is not exported from app-boot). A row whose `disabled` expression throws no longer fails the whole `tree`: `readPluginInventory` guards each row as app-boot's startup report does (VENDORED.md P29), and the row is shown as failed with the expression's message.
import type { Context } from '@deepseek-ai/cordis'
import type { Entry } from '@deepseek-ai/cordis-plugin-loader'
import Schema from '@deepseek-ai/schemastery'
import type { TableResult } from '@agency-agency/commands'
import { readPluginInventory } from '@agency-agency/host-plugin-inventory'

export const name = 'inventory'
export const inject = ['commands', 'loader']

export interface Config {}

export const Config: Schema<Config> = Schema.object({})

/** The columns of `tree`: DSH's `PluginInventoryEntry` field names. */
export const TREE_COLUMNS = ['entryId', 'moduleName', 'enabled', 'fiberPhase', 'diagnostic'] as const

/** The error importing an entry's module raises now, which Node returns from its cache for a module that failed before (app-boot `importFailure`). */
async function importFailure(entry: Entry): Promise<unknown> {
  try {
    await entry.parent.tree.import(entry.options.name)
    return undefined
  } catch (error) {
    return error
  }
}

/**
 * What is loaded, one row per non-group Loader entry. A failed fiber keeps `readPluginInventory`'s phase and message. An
 * enabled entry with no phase has no live fiber: its import failed, so the module is imported once more for the cause.
 * @param ctx Context with the Loader.
 * @returns The table `tree` answers with.
 */
export async function readTree(ctx: Context): Promise<TableResult> {
  const { entries } = await readPluginInventory(ctx)
  const rows: unknown[][] = []
  for (const entry of entries) {
    let { fiberPhase, diagnostic } = entry as { fiberPhase: string | null; diagnostic?: string | undefined }
    if (entry.enabled && fiberPhase === null) {
      const loaderEntry = [...ctx.loader.entries()].find(row => row.id === entry.entryId)
      const error = loaderEntry === undefined ? undefined : await importFailure(loaderEntry)
      fiberPhase = 'failed to import'
      diagnostic = error === undefined ? undefined : error instanceof Error ? error.message : String(error)
    }
    rows.push([entry.entryId, entry.moduleName, entry.enabled, fiberPhase, diagnostic ?? ''])
  }
  return { columns: [...TREE_COLUMNS], rows }
}

export function apply(ctx: Context): void {
  ctx.commands.register({
    name: 'tree',
    summary: 'Show what is loaded, and what failed to load with its cause.',
    handler: () => readTree(ctx),
  })
}
