// A node whose Ticket followed a pull request and ended merged, after its worker reported ready, is an answer, not an error.
import { describe, expect, it } from 'vitest'
import type { Ticket } from '@factory-floor/core'
import { settle } from '../../src/sources/workflow-backend.ts'
import { openTicket } from './github-host.ts'

const ended = (outcome: string, state: 'ready' | 'failed'): Ticket => ({ ...openTicket('n1'),
  assignments: [{ id: 'a1', state: 'ended', createdAt: '', report: { state, summary: 'Opened PR 5 with the change.', at: '2026-11-28T00:00:00.000Z' } }],
  ended: { by: 'executor', outcome, at: '2026-11-28T01:00:00.000Z' } } as unknown as Ticket)

describe('a workflow node whose Ticket ended on its pull request', () => {
  it('answers with the ready report\'s summary when the Ticket ended merged', () => {
    expect(settle(ended('merged', 'ready'), false)).toEqual({ text: 'Opened PR 5 with the change.', agentId: 'n1' })
  })
  it('is still an error when the pull request closed unmerged, or the worker did not report ready', () => {
    expect(settle(ended('closed', 'ready'), false)).toMatchObject({ error: expect.stringContaining('workflow node closed') })
    expect(settle(ended('merged', 'failed'), false)).toMatchObject({ error: expect.stringContaining('workflow node merged') })
  })
})
