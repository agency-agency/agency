// Derived from devswha/ovis@741a7f1d (MIT), server/push.ts
// Port (C4): only the alert timing of createPushService (DEFAULT_ALERT_TIMING, statusChanged, delayFor, callOff, forget)
// as a class with an injected clock and timer; it emits chat-model's Alert and never delivers anything (no Web Push,
// no VAPID, no subscriptions, no webhook).
//
// An alert waits before it goes out, and a change of the worker's status meanwhile calls it off: a question answered at
// the desk, or a finish followed by the next prompt, never becomes an alert. A question waits `short`; a finish waits
// `long`, and only one after a turn that worked `longTurn` or more is worth it, unless the person asked for every finish
// (which then waits `short`). No alert goes out while `inUse` says a person is looking at that worker; it is asked when
// the alert would go out, so a page opened while the alert waits still holds it back.
import type { Alert, WorkerCard } from '@factory-floor/chat-model/api'
import { alertsAllow, DEFAULT_ALERTS, shouldNotifyStatus, type AlertPrefs } from './notify-policy.ts'

type ShownStatus = WorkerCard['status']

export interface AlertTiming {
  short: number
  long: number
  longTurn: number
}
export const DEFAULT_ALERT_TIMING: AlertTiming = { short: 10_000, long: 60_000, longTurn: 60_000 }

/** Starts a timer; returns its cancel. */
export type SetTimer = (fire: () => void, ms: number) => () => void

export interface AlertSchedulerOptions {
  timing?: Partial<AlertTiming>
  now?: () => number
  setTimer?: SetTimer
  /** The alerts the person wants; a function is asked each time a status changes. */
  prefs?: AlertPrefs | (() => AlertPrefs)
  /** Whether a person looks at this worker now (an open, visible page); asked when an alert would go out. */
  inUse?: (worker: string) => boolean
  /** Where an alert goes. */
  onAlert: (alert: Alert) => void
}

/** What the caller knows of a status change. */
export interface StatusFacts {
  /** the 7501 `kind` of a blocked worker: permission, question or auth */
  blockedKind?: string | null
  /** false for a first reading (a seed or a terminal just created): a turn it shows began before we saw it */
  timed?: boolean
}

const realTimer: SetTimer = (fire, ms) => {
  const timer = setTimeout(fire, ms)
  timer.unref?.()
  return () => clearTimeout(timer)
}

const busy = (status: ShownStatus | undefined): boolean => status === 'working' || status === 'blocked'

export class AlertScheduler {
  readonly #timing: AlertTiming
  readonly #now: () => number
  readonly #setTimer: SetTimer
  readonly #prefs: () => AlertPrefs
  readonly #inUse: ((worker: string) => boolean) | undefined
  readonly #onAlert: (alert: Alert) => void
  readonly #last = new Map<string, ShownStatus>()
  readonly #turnStart = new Map<string, number>()
  readonly #waiting = new Map<string, { cancel: () => void }>()

  constructor(options: AlertSchedulerOptions) {
    this.#timing = { ...DEFAULT_ALERT_TIMING, ...options.timing }
    this.#now = options.now ?? Date.now
    this.#setTimer = options.setTimer ?? realTimer
    const prefs = options.prefs ?? DEFAULT_ALERTS
    this.#prefs = typeof prefs === 'function' ? prefs : () => prefs
    this.#inUse = options.inUse
    this.#onAlert = options.onAlert
  }

  /** The workers with an alert waiting. */
  pending(): string[] {
    return [...this.#waiting.keys()]
  }

  /** Tell the scheduler what a worker shows now. Any change calls its waiting alert off; a change into blocked or done may schedule one. */
  status(worker: string, next: ShownStatus, facts: StatusFacts = {}): void {
    const previous = this.#last.get(worker)
    this.#last.set(worker, next)
    if (previous === next) return
    this.#callOff(worker)
    const timed = facts.timed !== false
    if (timed && busy(next) && previous !== undefined && !busy(previous)) this.#turnStart.set(worker, this.#now())
    let worked: number | null = null
    if (!busy(next)) {
      const start = this.#turnStart.get(worker)
      worked = start === undefined ? null : this.#now() - start
      this.#turnStart.delete(worker)
    }
    if (!shouldNotifyStatus(previous, next)) return
    const prefs = this.#prefs()
    const delay = this.#delayFor(prefs, next, worked, facts.blockedKind)
    if (delay === null) return
    const kind = next === 'blocked' ? 'blocked' : 'done'
    const blockedKind = next === 'blocked' && typeof facts.blockedKind === 'string' && facts.blockedKind !== '' ? facts.blockedKind : undefined
    const entry = { cancel: () => {} }
    this.#waiting.set(worker, entry)
    entry.cancel = this.#setTimer(() => {
      if (this.#waiting.get(worker) !== entry) return
      this.#waiting.delete(worker)
      if (this.#inUse?.(worker) === true) return
      this.#onAlert({ worker, kind, ...(blockedKind !== undefined ? { blockedKind } : {}), at: this.#now() })
    }, delay)
  }

  /** The worker is gone (removed, or out of view): its waiting alert is called off and its history dropped. */
  forget(worker: string): void {
    this.#callOff(worker)
    this.#last.delete(worker)
    this.#turnStart.delete(worker)
  }

  /** Call every waiting alert off. */
  dispose(): void {
    for (const worker of [...this.#waiting.keys()]) this.#callOff(worker)
    this.#last.clear()
    this.#turnStart.clear()
  }

  #callOff(worker: string): void {
    const entry = this.#waiting.get(worker)
    if (!entry) return
    this.#waiting.delete(worker)
    entry.cancel()
  }

  #delayFor(prefs: AlertPrefs, status: ShownStatus, worked: number | null, blockedKind: string | null | undefined): number | null {
    if (!alertsAllow(prefs, status, blockedKind)) return null
    if (status === 'blocked') return this.#timing.short
    if (prefs.done === 'always') return this.#timing.short
    return worked === null || worked >= this.#timing.longTurn ? this.#timing.long : null
  }
}
