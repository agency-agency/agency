// Test doubles for chat-send: a FakeHc whose calls the test settles by hand (or by a script), a manual clock with
// timers, and a harness that builds a SendQueue over them.
import type { PendingSend, ShownStatus } from '@factory-floor/chat-model/api'
import type { HcCallError } from '@factory-floor/chat-model/hc-port'
import { SendQueue, type SendQueueOptions, type Timers } from '../src/queue.ts'

export interface FakeCall {
  method: string
  params: Record<string, unknown>
  opts?: { timeoutMs?: number }
  settled: boolean
  /** Clock time of the call and of its settlement (Infinity while open). */
  start: number
  end: number
  resolve(v?: unknown): void
  reject(e: unknown): void
}

export function hcError(kind: string | undefined, uncertain: boolean): HcCallError {
  const e = new Error(kind ?? 'failed') as HcCallError
  if (kind !== undefined) e.kind = kind
  e.uncertain = uncertain
  return e
}

/** How a scripted call ends. `hang` never settles; `throw` throws from call() itself. */
export type Outcome =
  | { kind: 'reply'; result?: unknown }
  | { kind: 'fail'; errKind: string; uncertain?: boolean }
  | { kind: 'timeout' }
  | { kind: 'drop' }
  | { kind: 'odd' }
  | { kind: 'hang' }
  | { kind: 'throw' }

export class FakeHc {
  readonly calls: FakeCall[] = []
  /** When set, each call's outcome; a `delay` settles it after that many ms of the clock. */
  script?: (call: FakeCall) => { outcome: Outcome; delay?: number } | undefined
  clock?: FakeClock
  /** Most terminal.send calls ever unsettled at once, per terminal. */
  readonly maxInFlight = new Map<string, number>()
  readonly #open = new Map<string, number>()

  call<T = unknown>(method: string, params: Record<string, unknown> = {}, opts?: { timeoutMs?: number }): Promise<T> {
    const term = String(params.terminal)
    const start = this.clock?.now() ?? 0
    const planned = this.script?.({ method, params, opts, settled: false, start, end: Infinity, resolve() {}, reject() {} })
    if (planned?.outcome.kind === 'throw') {
      this.calls.push({ method, params, opts, settled: true, start, end: start, resolve() {}, reject() {} })
      throw new TypeError('hc client is not connected')
    }
    return new Promise<T>((resolve, reject) => {
      const rec: FakeCall = {
        method, params, opts, settled: false, start, end: Infinity,
        resolve: (v) => {
          if (rec.settled) return
          rec.settled = true
          rec.end = this.clock?.now() ?? 0
          if (method === 'terminal.send') this.#open.set(term, (this.#open.get(term) ?? 1) - 1)
          resolve(v as T)
        },
        reject: (e) => {
          if (rec.settled) return
          rec.settled = true
          rec.end = this.clock?.now() ?? 0
          if (method === 'terminal.send') this.#open.set(term, (this.#open.get(term) ?? 1) - 1)
          reject(e)
        },
      }
      this.calls.push(rec)
      if (method === 'terminal.send') {
        const n = (this.#open.get(term) ?? 0) + 1
        this.#open.set(term, n)
        this.maxInFlight.set(term, Math.max(this.maxInFlight.get(term) ?? 0, n))
      }
      if (!planned) return
      const run = () => settleWith(rec, planned.outcome)
      if (planned.delay && this.clock) this.clock.set(run, planned.delay)
      else queueMicrotask(run)
    })
  }

  sends(): FakeCall[] {
    return this.calls.filter((c) => c.method === 'terminal.send')
  }

  /** The n-th terminal.send (0-based; the last one by default). */
  send(n = -1): FakeCall {
    const s = this.sends()
    const c = s.at(n)
    if (!c) throw new Error(`no terminal.send #${n} (have ${s.length})`)
    return c
  }
}

export function settleWith(c: FakeCall, o: Outcome): void {
  switch (o.kind) {
    case 'reply': return c.resolve(o.result ?? { turn: 1, status: 'idle', started: true })
    case 'fail': return c.reject(hcError(o.errKind, o.uncertain ?? false))
    case 'timeout': return c.reject(hcError('timeout', true))
    case 'drop': return c.reject(hcError('disconnected', true))
    case 'odd': return c.reject(new Error('socket hang up'))
    case 'hang': case 'throw': return
  }
}

export class FakeClock implements Timers {
  t = 1_000_000
  #seq = 0
  readonly #due = new Map<number, { at: number; fn: () => void }>()
  now = (): number => this.t
  set(fn: () => void, ms: number): unknown {
    const id = ++this.#seq
    this.#due.set(id, { at: this.t + ms, fn })
    return id
  }
  clear(handle: unknown): void {
    this.#due.delete(handle as number)
  }
  /** Moves time forward, running each timer that falls due, in order. */
  advance(ms: number): void {
    const end = this.t + ms
    for (;;) {
      let next: [number, { at: number; fn: () => void }] | undefined
      for (const e of this.#due) if (e[1].at <= end && (!next || e[1].at < next[1].at)) next = e
      if (!next) break
      this.#due.delete(next[0])
      this.t = next[1].at
      next[1].fn()
    }
    this.t = end
  }
  pending(): number {
    return this.#due.size
  }
}

/** Lets settled promises run their handlers. */
export const flush = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await new Promise<void>((r) => setImmediate(r))
}

export function harness(over: Partial<SendQueueOptions> = {}) {
  const hc = new FakeHc()
  const clock = new FakeClock()
  hc.clock = clock
  const status = new Map<string, ShownStatus>()
  const harnesses = new Map<string, string>()
  const changes: { worker: string; pending: PendingSend[] }[] = []
  const q = new SendQueue({
    hc,
    now: clock.now,
    timers: clock,
    statusOf: (w) => status.get(w) ?? 'idle',
    harnessOf: (w) => harnesses.get(w) ?? 'claude',
    ...over,
  })
  q.onChange((worker, pending) => changes.push({ worker, pending }))
  /** Sets a worker's status the way ChatService does: model first, then the evidence. */
  const setStatus = (worker: string, s: ShownStatus) => {
    status.set(worker, s)
    q.observe(worker, { kind: 'status', status: s })
  }
  const stateOf = (worker: string, clientId: string) => q.list(worker).find((p) => p.clientId === clientId)?.state
  return { q, hc, clock, status, harnesses, changes, setStatus, stateOf }
}

/** mulberry32: a small seeded PRNG, so a failing seed can be replayed. */
export function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
