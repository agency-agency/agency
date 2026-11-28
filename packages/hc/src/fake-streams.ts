// The fake core's event streams: every subscriber, what is queued for it, the sequence number, and the two ways a
// subscriber stops hearing (a stalled one falls behind and gets `missed`; a closed one gets `closed`). The terminal
// table is the owner's: the streams ask it for the records a filter matches.

import type { HcEventData, HcEventType, HcStreamItem, HcSubscribeFilter, HcSubscription, HcTerminal } from './port.ts'
import { clone, labelsMatch } from './fake-types.ts'

interface Sub {
  filter: HcSubscribeFilter
  on: (item: HcStreamItem) => void
  /** Takes new items (false once its `closed` item is queued). */
  open: boolean
  /** The consumer called `close()`: nothing more reaches it. */
  unsubscribed: boolean
  behind: boolean
}

export class FakeStreams {
  private readonly subs = new Set<Sub>()
  private readonly queue: Array<() => void> = []
  private seqNo = 0
  private stalled = false
  private draining = false

  /** @param terminals - the records of every terminal the core holds now. */
  constructor(private readonly terminals: () => Iterable<HcTerminal>) {}

  /** The sequence number of the last event. */
  get seq(): number {
    return this.seqNo
  }

  /** A new core process: `seq` starts again. Close the streams first. */
  restart(): void {
    this.seqNo = 0
  }

  /** A subscription's snapshot now, and its `close()`. Items follow through `on`, asynchronously and in order. */
  add(filter: HcSubscribeFilter, on: (item: HcStreamItem) => void): HcSubscription {
    const sub: Sub = { filter: clone(filter), on, open: true, unsubscribed: false, behind: false }
    this.subs.add(sub)
    return {
      seq: this.seqNo,
      terminals: this.snapshot(sub),
      close: () => {
        sub.unsubscribed = true
        sub.open = false
        this.subs.delete(sub)
      },
    }
  }

  /** One event: the next `seq`, to every subscriber whose filter matches the terminal now or matched it `before`. */
  emit<K extends HcEventType>(t: HcTerminal, type: K, data: HcEventData[K], before?: HcTerminal): void {
    this.seqNo += 1
    const seq = this.seqNo
    for (const sub of this.subs) {
      const now = this.matches(sub, t)
      const was = before ? this.matches(sub, before) : now
      if (!now && !was) continue
      let payload: unknown = data
      if (type === 'labels' && now && !was) payload = { ...(data as HcEventData['labels']), record: clone(t) }
      this.deliver(sub, { type, seq, terminal: t.address, data: clone(payload) } as HcStreamItem)
    }
  }

  /** An idle stream's heartbeat. */
  heartbeat(): void {
    for (const sub of this.subs) this.deliver(sub, { type: 'heartbeat', seq: this.seqNo })
  }

  /** Subscribers stop receiving: they fall behind, as a reader that does not read does. */
  stall(): void {
    this.stalled = true
  }

  /** Stalled subscribers that missed events get one `missed` snapshot instead of the backlog. */
  release(): void {
    this.stalled = false
    for (const sub of this.subs) {
      if (!sub.behind) continue
      sub.behind = false
      this.deliver(sub, { type: 'missed', seq: this.seqNo, terminals: this.snapshot(sub) })
    }
  }

  /** Every stream ends with one `closed` item. */
  closeAll(why: string): void {
    for (const sub of [...this.subs]) this.deliver(sub, { type: 'closed', why })
  }

  /** Resolves once every stream item queued so far has been delivered. */
  flush(): Promise<void> {
    return new Promise((resolve) => {
      this.queue.push(resolve)
      this.schedule()
    })
  }

  private matches(sub: Sub, t: HcTerminal): boolean {
    const f = sub.filter
    if (f.terminal !== undefined && f.terminal !== t.address && f.terminal !== t.name) return false
    return labelsMatch(t.labels, f.labels)
  }

  private snapshot(sub: Sub): HcTerminal[] {
    return [...this.terminals()].filter((t) => this.matches(sub, t)).map((t) => clone(t))
  }

  private deliver(sub: Sub, item: HcStreamItem): void {
    if (!sub.open) return
    if (this.stalled && item.type !== 'closed') {
      sub.behind = true
      return
    }
    if (item.type === 'closed') {
      sub.open = false
      this.subs.delete(sub)
    }
    this.queue.push(() => {
      if (!sub.unsubscribed) sub.on(item)
    })
    this.schedule()
  }

  private schedule(): void {
    if (this.draining) return
    this.draining = true
    queueMicrotask(() => {
      while (this.queue.length > 0) {
        const next = this.queue.shift()!
        try {
          next()
        } catch (error) {
          // A listener's failure is the spec's failure: surface it as an uncaught error, keep delivering.
          queueMicrotask(() => {
            throw error
          })
        }
      }
      this.draining = false
    })
  }
}
