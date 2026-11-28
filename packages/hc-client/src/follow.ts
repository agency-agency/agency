// Following hc's event stream across gaps (S2 §6, §15.2): one subscription that hands its reader a snapshot,
// then the events after it, and after any doubt (a `missed` without a snapshot, a line that is not JSON, the
// channel closing, a line too long, 45 s of silence, the core gone) says the stream was lost, subscribes again
// with backoff, and hands a fresh snapshot. It never patches state forward across a gap.

import type { HcConnection, HelloInfo } from './connection.ts'
import { HcError } from './errors.ts'
import { EventLines } from './event-lines.ts'
import { type HcEvent, openEventStream } from './events.ts'
import type { EventsSubscribeParams, Terminal } from './hc-api.generated.ts'

/** No event and no heartbeat for this long: the stream is treated as dead (hc's heartbeat is 15 s). */
export const EVENT_SILENCE_MS = 45_000

export interface FollowHandlers {
  /**
   * The terminals as they are at `seq` (a subscribe's answer, or the snapshot of a `missed`): replace
   * everything known with them. `hello` says which core it is (its id changes when the core is a new one).
   */
  snapshot: (terminals: Terminal[], seq: number, hello: HelloInfo) => void
  /** an event after the last snapshot, in order; events not newer than it are dropped here */
  event: (event: HcEvent, seq: number | null) => void
  /** the stream is gone (why: `missed`, `resync`, `closed`, `too_long`, `silent`, or an HcError kind); a fresh snapshot follows once it is back */
  lost?: (why: string) => void
}

export interface FollowOptions {
  params?: EventsSubscribeParams
  silenceMs?: number
  /** first and longest wait before subscribing again (doubling in between) */
  backoffMs?: { min: number; max: number }
}

export interface Follower {
  /** the terminals as the stream has them now (EventLines), null while no snapshot is in */
  readonly table: EventLines | null
  /** whether a snapshot is in and no gap opened since */
  readonly following: boolean
  stop(): void
}

/** Follows hc's events on `hc` until `stop()`. It never starts a core: with none, it retries with backoff. */
export function followEvents(hc: HcConnection, on: FollowHandlers, options: FollowOptions = {}): Follower {
  const silenceMs = options.silenceMs ?? EVENT_SILENCE_MS
  const backoff = options.backoffMs ?? { min: 250, max: 5_000 }
  let delay = backoff.min
  let stopped = false
  let generation = 0
  let table: EventLines | null = null
  let following = false
  let close: (() => Promise<void>) | null = null
  let watchdog: ReturnType<typeof setTimeout> | null = null
  let retry: ReturnType<typeof setTimeout> | null = null

  const clearWatchdog = () => {
    if (watchdog) clearTimeout(watchdog)
    watchdog = null
  }

  const start = () => {
    retry = null
    if (stopped) return
    const mine = ++generation
    const current = () => mine === generation && !stopped
    /** events that came before the subscribe's answer (hc may send a stream's first frames first) */
    let early: { event: HcEvent; seq: number | null }[] | null = []
    let hello: HelloInfo | null = null
    let gapped = false

    const gap = (why: string) => {
      if (!current() || gapped) return
      gapped = true
      following = false
      clearWatchdog()
      const closing = close
      close = null
      if (closing) void closing().catch(() => {})
      on.lost?.(why)
      retry = setTimeout(start, delay)
      delay = Math.min(delay * 2, backoff.max)
    }
    const alive = () => {
      if (!current() || gapped) return
      clearWatchdog()
      watchdog = setTimeout(() => gap('silent'), silenceMs)
    }
    const deliver = (event: HcEvent, seq: number | null) => {
      if (!table) return
      if (seq !== null && seq <= table.lastSeq) return
      table.message({ method: 'event', params: { ...event, ...(seq !== null ? { seq } : {}) } })
      on.event(event, seq)
    }

    alive()
    openEventStream(hc, {
      event: (event, seq) => {
        if (!current() || gapped) return
        if (early) early.push({ event, seq })
        else deliver(event, seq)
      },
      resync: (missed) => {
        if (!current() || gapped) return
        if (!missed || !hello) {
          gap(missed ? 'missed' : 'resync')
          return
        }
        table = new EventLines(missed)
        on.snapshot(missed.terminals as Terminal[], missed.seq, hello)
      },
      tooLong: () => gap('too_long'),
      heard: alive,
    }, options.params ?? {}).then(async ({ result, channel }) => {
      if (!current() || gapped) {
        void channel.close().catch(() => {})
        return
      }
      close = channel.close
      try {
        hello = await hc.hello()
      } catch (error) {
        // hello fails once the line has ended: a gap, so the follower subscribes again and the rejection is heard
        gap(error instanceof HcError ? error.kind : 'closed')
        return
      }
      if (!current() || gapped) return
      table = new EventLines(result)
      following = true
      delay = backoff.min
      on.snapshot(result.terminals, result.seq, hello)
      const waiting = early ?? []
      early = null
      for (const { event, seq } of waiting) deliver(event, seq)
    }, (error: unknown) => {
      gap(error instanceof HcError ? error.kind : 'closed')
    })
  }

  start()
  return {
    get table() {
      return table
    },
    get following() {
      return following
    },
    stop() {
      if (stopped) return
      stopped = true
      following = false
      clearWatchdog()
      if (retry) clearTimeout(retry)
      const closing = close
      close = null
      if (closing) void closing().catch(() => {})
    },
  }
}
