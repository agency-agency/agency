/**
 * The removal of a terminal the floor has just killed, one way for each caller: the hc executor clearing a worker hc never
 * typed its brief into or fencing a stray at its start, and `agency down` and `agency up` stopping a standing worker or a
 * duplicate of one.
 */
import { HcNotFound, type HcPort, type HcTerminal } from '@factory-floor/hc'

/**
 * Removes a killed terminal from hc. herdr-core's `terminal.kill` escalates HUP, TERM and KILL and answers when its last
 * wait runs out, so the terminal it returns can still be live, and hc refuses to remove a live terminal: that one is left
 * in hc for the caller to say. A terminal hc no longer has counts as removed.
 * @param hc - the port the kill went through.
 * @param killed - the terminal as `terminal.kill` answered it.
 * @returns `removed` when hc holds the terminal no more; `live` when its program still ran, so it stays in hc.
 * @throws HcPortError when hc refuses the removal of a finished terminal.
 */
export async function removeKilled(hc: Pick<HcPort, 'rm'>, killed: Pick<HcTerminal, 'address' | 'state'>): Promise<'removed' | 'live'> {
  if (killed.state === 'live') return 'live'
  try { await hc.rm(killed.address) } catch (error) { if (!(error instanceof HcNotFound)) throw error }
  return 'removed'
}
