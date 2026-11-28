// Derived from devswha/ovis@741a7f1d (MIT), server/herdr-core/event-stream.ts
// Changed: HcEvent is defined here (Ovis keeps it in core-model.ts); subscribe params and a credit mode can be given; the event's `seq` stays on the event; an optional `heartbeat` handler.
/**
 * hc's event stream, read line by line: each event, and one signal for every reason what was read
 * can no longer be trusted. Its reader decides what a resync means (follow.ts subscribes afresh).
 */

import type { ChannelHandlers, HcConnection } from './connection.ts'
import type { EventsSubscribeParams } from './hc-api.generated.ts'
import { makeLineReader } from './line-reader.ts'
import { isRecord } from './status.ts'

/** A status or layout notification must fit in 4 MiB, even across hc frames. */
export const EVENT_LINE_BYTES = 4 * 1024 * 1024

/**
 * One hc event notification (herdr-core schema/README.md, Events): `created lost restarted keep
 * finished removed status turn title labels size foreground doc`. `machine`: the other machine an
 * event is about (a `doc` there names no terminal); none for this core's own.
 */
export interface HcEvent { type: string; terminal?: string; machine?: string; data?: Record<string, unknown> }

/** The fresh snapshot hc sends with `missed`: its terminals as they are at `seq`, so an event numbered `seq` or lower is already in it. */
export interface MissedSnapshot { seq: number; terminals: unknown[] }

/** What an hc event stream tells its reader. */
export interface EventStreamHandlers {
  /** an event, this core's own or another machine's; `seq` is hc's number for it, null when the line carries none */
  event: (event: HcEvent, seq: number | null) => void
  /**
   * what was read can no longer be trusted (hc says events were `missed`, a line is not JSON, or the
   * stream closed): read the state afresh. `missed` is the snapshot a `missed` notification carried,
   * when it carried one with a numeric `seq` and a list of terminals.
   */
  resync: (missed?: MissedSnapshot) => void
  /** a line passed EVENT_LINE_BYTES: the stream reads nothing more */
  tooLong: () => void
  /** hc's `heartbeat` notification, with its `seq` (the stream is alive and at that number) */
  heartbeat?: (seq: number) => void
  /** a whole line came in, whatever it holds (an event, a heartbeat, `missed`): the stream is alive */
  heard?: () => void
}

/** Opens hc's event stream: its answer carries hc's snapshot (`result.terminals`, `result.seq`) and the stream's channel. */
export function openEventStream(hc: Pick<HcConnection, 'open'>, on: EventStreamHandlers, params: EventsSubscribeParams = {}, credit: ChannelHandlers['credit'] = 'auto') {
  const read = makeLineReader(EVENT_LINE_BYTES, (line) => {
    on.heard?.()
    let message: unknown
    try {
      message = JSON.parse(line)
    } catch {
      on.resync()
      return
    }
    if (!isRecord(message)) return
    const params = message['params']
    if (message['method'] === 'missed') {
      if (isRecord(params) && typeof params['seq'] === 'number' && Array.isArray(params['terminals'])) on.resync({ seq: params['seq'], terminals: params['terminals'] })
      else on.resync()
      return
    }
    if (message['method'] === 'heartbeat') {
      if (isRecord(params) && typeof params['seq'] === 'number') on.heartbeat?.(params['seq'])
      return
    }
    if (message['method'] !== 'event' || !isRecord(params) || typeof params['type'] !== 'string') return
    on.event({ type: params['type'], ...(typeof params['terminal'] === 'string' ? { terminal: params['terminal'] } : {}), ...(typeof params['machine'] === 'string' ? { machine: params['machine'] } : {}), ...(isRecord(params['data']) ? { data: params['data'] } : {}) }, typeof params['seq'] === 'number' ? params['seq'] : null)
  }, () => on.tooLong())
  return hc.open('events.subscribe', params, { onData: read, onClose: () => on.resync(), credit })
}
