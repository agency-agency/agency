// Test helpers: a fake clock with timers, and hc-shaped terminal records and events (v0.1.22 field names).
import type { HcEventLike, HcStatus, HcTerminalLike } from '@factory-floor/chat-model/hc-port'

export class FakeClock {
  t = 1_000_000
  #timers: { at: number; fire: () => void; live: boolean }[] = []
  now = (): number => this.t
  setTimer = (fire: () => void, ms: number): (() => void) => {
    const timer = { at: this.t + ms, fire, live: true }
    this.#timers.push(timer)
    return () => {
      timer.live = false
    }
  }
  /** Move time forward, firing every due timer in order. */
  advance(ms: number): void {
    const end = this.t + ms
    for (;;) {
      const due = this.#timers.filter((timer) => timer.live && timer.at <= end).sort((a, b) => a.at - b.at)[0]
      if (!due) break
      this.t = due.at
      due.live = false
      due.fire()
    }
    this.t = end
  }
  live(): number {
    return this.#timers.filter((timer) => timer.live).length
  }
}

export function term(address: string, extra: Partial<HcTerminalLike> = {}): HcTerminalLike {
  return { address, name: null, cwd: '/work', argv: ['sh'], state: 'live', labels: {}, turn: 0, status: null, ...extra }
}

let seq = 0
/** An event with the next seq (call resetSeq() at the start of a test that seeds at seq 0). */
export function ev(type: string, terminal: string | undefined, data?: unknown, more: Partial<HcEventLike> = {}): HcEventLike {
  seq += 1
  return { type, seq, ...(terminal !== undefined ? { terminal } : {}), ...(data !== undefined ? { data } : {}), ...more }
}
export function resetSeq(to = 0): void {
  seq = to
}

export const st = (state: string, more: Partial<HcStatus> = {}): HcStatus => ({ state, ...more })
export const statusEv = (terminal: string, status: HcStatus | null) => ev('status', terminal, { status, records: {}, reported: true })
export const turnEv = (terminal: string, turn: number, state = 'done') => ev('turn', terminal, { turn, state })
