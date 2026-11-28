// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/infra/health.ts
// Changed: the Health shape is declared here (the donor imported it from sources/host.ts); a health code is any string; the doc
// comment names this floor's claimants in place of the donor's Sessions and DshExecutor.
/** Component health registry displayed in the overview and source status panels. */
/** A component's health; `code` names a template the panel localizes, filled from `values`. */
export type Health = { state: 'starting' | 'ready' | 'paused' | 'error'; detail: string; at?: string; code?: string; values?: Record<string, string> }

export interface HealthEntry {
  get(): Health | undefined
  set(health: Health): void
  /** Unregisters the entry from the board (such as when a Source kind unregisters); subsequent `set` calls become no-ops. */
  release(): void
}

/**
 * Central registry of component health entries, enforcing single-writer ownership per entry name.
 * Claimed by the floor's composition (runtime, evals, worker), Effects, Settings and SourceRegistry, and read by `agency status` and the panel.
 */
export class HealthBoard {
  private readonly entries: Record<string, Health> = {}
  private readonly claimed = new Set<string>()
  claim(name: string, initial?: Health): HealthEntry {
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
  get all(): Readonly<Record<string, Health>> { return this.entries }
}
