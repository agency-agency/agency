// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/app/sessions.ts
// Changed: only `relay`, `notify` and `delivery`, the durable queue in front of the main Session, re-expressed over `Effects` for the brain.
/** The durable queue of messages for the brain: relays that wake it and notices it reads at its next turn. */
import type { Effects } from '@factory-floor/store'

/**
 * What the floor's parts tell the brain. Every message is an `Effects` row written in the caller's transaction, so a
 * recorded report or saved setting always reaches the brain once it is delivered. The `relay` and `notice` handlers that
 * type them into the brain's terminal belong to the brain plugin (F18).
 */
export interface BrainInbox {
  /** Queues a relay that wakes the brain; delivered at most once per `requestId`. */
  relay(requestId: string, text: string): void
  /** Queues a notice for the brain's next turn; a newer notice with the same `name` replaces a waiting one. */
  notify(name: string, value: Record<string, unknown>, summary: string): void
  /** Waits for the runnable notices to settle and says whether notice `name` reached the brain or still waits. */
  delivery(name: string): Promise<'injected' | 'pending'>
}

/** The brain inbox over the effect queue. */
export function effectsInbox(effects: Pick<Effects, 'enqueue' | 'idle' | 'pending'>): BrainInbox {
  return {
    relay: (requestId, text) => { effects.enqueue('relay', requestId, { text }) },
    notify: (name, value, summary) => { effects.enqueue('notice', name, { value, summary }) },
    delivery: async name => {
      await effects.idle('notice')
      return effects.pending('notice', name) ? 'pending' : 'injected'
    },
  }
}
