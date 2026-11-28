// The fake core's `terminal.wait` calls in flight: each settles when its terminal ends or stops working, answers
// `ended: false` when its time is up, and fails when the connection or the core goes.

import type { HcTerminal, HcWaitResult } from './port.ts'
import { clone } from './fake-types.ts'

interface Waiter {
  address: string
  settle(result: HcWaitResult): void
  fail(error: Error): void
}

/** What hc's wait answers for this terminal now. */
export function waitResult(t: HcTerminal, ended: boolean, reason: HcWaitResult['reason']): HcWaitResult {
  return {
    terminal: t.address,
    ended,
    reason,
    status: t.status?.state ?? null,
    exit_code: t.exit_code,
    signal: t.signal,
    turn: t.turn,
  }
}

/** A wait that can answer at once: the program has ended, or it reports and is not working. */
export function waitResultNow(t: HcTerminal): HcWaitResult | undefined {
  if (t.state === 'finished') return waitResult(t, true, 'exit')
  if (t.reported && t.status !== null && t.status.state !== 'working') return waitResult(t, true, 'status')
  return undefined
}

export class FakeWaiters {
  private readonly waiters = new Set<Waiter>()

  /** Settles when the program stops working or ends (`settle`); `ended: false` after `timeoutS`. */
  wait(t: HcTerminal, timeoutS: number): Promise<HcWaitResult> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters.delete(waiter)
        resolve(waitResult(t, false, 'timeout'))
      }, timeoutS * 1000)
      const waiter: Waiter = {
        address: t.address,
        settle: (result) => {
          clearTimeout(timer)
          resolve(result)
        },
        fail: (error) => {
          clearTimeout(timer)
          reject(error)
        },
      }
      this.waiters.add(waiter)
    })
  }

  /** Every wait on this terminal answers `result`. */
  settle(address: string, result: HcWaitResult): void {
    for (const waiter of [...this.waiters]) {
      if (waiter.address !== address) continue
      this.waiters.delete(waiter)
      waiter.settle(clone(result))
    }
  }

  failAll(error: Error): void {
    for (const waiter of [...this.waiters]) {
      this.waiters.delete(waiter)
      waiter.fail(error)
    }
  }
}
