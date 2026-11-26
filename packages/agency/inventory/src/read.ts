// Derived from deepseek-ai/deepseek-harness@4b399c3 (MIT), packages/host/plugin-inventory/src/index.ts
// Changed: Mapped fiber states with plain numeric constants (0..5, no cordis const enum); state 4 and a missing fiber are both 'disposed'; failed fibers are awaited for their error; input is the structural EntryLike; dropped the typert gateway, preset compositions, and the remote service class.
import type { Context } from '@deepseek-ai/cordis'
// Importing the Loader plugin applies its Context augmentation, exposing `ctx.loader.entries()`.
import type { Entry } from '@deepseek-ai/cordis-plugin-loader'

export type InventoryPhase = 'pending' | 'loading' | 'active' | 'failed' | 'disposed' | 'unloading' | 'unknown'

export interface InventoryEntry {
  id: string
  name: string
  enabled: boolean
  phase: InventoryPhase
  error?: string
}

export interface EntryLike {
  id: string
  disabled?: boolean
  options: { id?: string; name: string; group?: boolean }
  fiber?: { state: number; await(): Promise<unknown> } | undefined
}

const PHASE_MAP: Record<number, InventoryPhase> = {
  0: 'pending',
  1: 'loading',
  2: 'active',
  3: 'failed',
  4: 'disposed',
  5: 'unloading',
}

export async function readInventoryFrom(entries: Iterable<EntryLike>): Promise<InventoryEntry[]> {
  const result: InventoryEntry[] = []
  for (const entry of entries) {
    if (entry.options.group) continue
    const fiber = entry.fiber
    const phase: InventoryPhase = fiber === undefined
      ? 'disposed'
      : (PHASE_MAP[fiber.state] ?? 'unknown')
    let error: string | undefined
    if (phase === 'failed' && fiber !== undefined) {
      try {
        await fiber.await()
      } catch (err) {
        error = err instanceof Error ? err.message : String(err)
      }
    }
    result.push({
      id: entry.options.id ?? entry.id,
      name: entry.options.name,
      enabled: !entry.disabled,
      phase,
      ...(error !== undefined ? { error } : {}),
    })
  }
  return result
}

export async function readInventory(ctx: Context): Promise<InventoryEntry[]> {
  // Loader's Entry.options.group is `boolean | null`; EntryLike declares `boolean | undefined`.
  return readInventoryFrom(ctx.loader.entries() as unknown as Iterable<EntryLike>)
}
