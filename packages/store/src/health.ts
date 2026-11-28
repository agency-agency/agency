// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/infra/health.ts
// Changed: the Health shape is declared here (the donor imported it from sources/host.ts); a health code is a string, or the floor's own codes through the type parameter; the doc
// comment names this floor's claimants in place of the donor's Sessions and DshExecutor; the code type is a parameter, so the floor's
// board is typed by its own codes (K3).
/** Component health registry displayed in the overview and source status panels. */
/** A component's health; `code` names a template the panel localizes, filled from `values`. */
export type Health<Code extends string = string> =
  { state: 'starting' | 'ready' | 'paused' | 'error'; detail: string; at?: string; code?: Code; values?: Record<string, string> }

export interface HealthEntry<Code extends string = string> {
  get(): Health<Code> | undefined
  set(health: Health<Code>): void
  /** Unregisters the entry from the board (such as when a Source kind unregisters); subsequent `set` calls become no-ops. */
  release(): void
}

/**
 * Central registry of component health entries, enforcing single-writer ownership per entry name.
 * Claimed by the floor's composition (runtime, evals, worker), Effects, Settings and SourceRegistry, and read by `agency status` and the panel.
 */
export class HealthBoard<Code extends string = string> {
  private readonly entries: Record<string, Health<Code>> = {}
  private readonly claimed = new Set<string>()
  claim(name: string, initial?: Health<Code>): HealthEntry<Code> {
    if (this.claimed.has(name)) throw new Error(`The health entry ${name} is reported by another part`)
    this.claimed.add(name)
    if (initial) this.entries[name] = initial
    let held = true
    return {
      get: () => this.entries[name],
      set: health => { if (held) this.entries[name] = health },
      release: () => {
        if (!held) return
        held = false
        this.claimed.delete(name)
        delete this.entries[name]
      },
    }
  }
  get all(): Readonly<Record<string, Health<Code>>> { return this.entries }
}
