/**
 * The event log: every DomainEvent the Engine emits, and the floor's own events (`hc.cut`, `hc.nudge`, …), one row each in
 * the `event` table, written in the transaction of the change it reports. Views and `events.watch` read it; a daily prune
 * keeps it bounded (OpenRig's transition log needed an archive; this one is pruned instead).
 */
import type { DomainEvent } from '@factory-floor/core'

/** One event: its type, when it happened, the Ticket, Thread and workflow run it is about, and its data. */
export interface FloorEvent { type: string; at: string; ticket?: string; thread?: string; run?: string; data: unknown }
/** A stored event with its position in the log. */
export interface EventRow extends FloorEvent { seq: number }

/** The event row of a core DomainEvent: its Ticket from `ticketId`, its Thread from `threadKey` or the first of `threads`. */
export function domainEventRow(event: DomainEvent): FloorEvent {
  const data = event.data as { ticketId?: string; threadKey?: string; threads?: string[] }
  const thread = data.threadKey ?? data.threads?.[0]
  return { type: event.type, at: event.at, ...data.ticketId ? { ticket: data.ticketId } : {}, ...thread ? { thread } : {}, data: event.data }
}
