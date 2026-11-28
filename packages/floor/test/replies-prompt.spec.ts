// What the worker's replies section tells it about acknowledging: only a request written in a Source's conversation,
// since the core refuses orchestrator_ack for a Trigger with no channel (a typed `say`, an Intent file, a scheduled record).
import { describe, expect, it } from 'vitest'
import { guides } from '../src/app/context.ts'

describe('the replies section', () => {
  const replies = guides.replies!

  it('tells a worker not to acknowledge a request that has no conversation to reply in, so it never makes the refused call', () => {
    expect(replies).toMatch(/typed to the floor \(`agency say`\)[^\n]*no conversation to reply in[^\n]*orchestrator_ack refuses it[^\n]*no call/)
  })

  it('still asks for the acknowledgement of a request written in a Source\'s conversation', () => {
    expect(replies).toMatch(/Acknowledge only a request that someone wrote in a Source's conversation/)
    expect(replies).toMatch(/call orchestrator_ack with that original trigger_id/)
  })
})
