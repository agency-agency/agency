/**
 * The agency of a Ticket: the agency its origin Trigger named in `meta.agency` (the intent Source names it by its id, the
 * scheduled Source by the producer's namespace), else the master agency's. A Ticket stored before the field existed has none
 * and reads as the master agency's too.
 */
import { MASTER } from '@agency/agencies'
import type { Ticket, Trigger } from '@factory-floor/core'

/** The agency a Trigger came from: its `meta.agency` when that is a non-empty string, else the master agency's. */
export function triggerAgency(trigger: Pick<Trigger, 'meta'> | undefined): string {
  const agency = trigger?.meta.agency
  return typeof agency === 'string' && agency !== '' ? agency : MASTER
}

/** The agency a Ticket belongs to: the one recorded on it, else the master agency's (a worker with no Ticket is the master agency's too). */
export const ticketAgency = (ticket: Pick<Ticket, 'agency'> | undefined): string => ticket?.agency ?? MASTER
