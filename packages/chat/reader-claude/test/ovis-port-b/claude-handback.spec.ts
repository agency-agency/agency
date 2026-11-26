// Derived from devswha/ovis@741a7f1d (MIT), server/claude-incremental.test.ts
// The subagent hand-back cases (#3658), from both of the donor's describes, over reader-claude's decoder and
// chat-model's Projector (incremental.ts checks warm equals cold after every record). C2 left Ovis's hand-back reader
// out (peer-rules.ts), so the report is not put in the task's card: those expectations are `it.fails` (GAPS.md item 4).
import { describe, expect, it } from 'vitest'
import type { ConversationTurn } from '@factory-floor/chat-model/protocol'
import { Follower, appendRecords, assistant, enqueue, notices, notification, user } from './incremental.ts'

/** Claude Code 2.1.30x: a background subagent sends its report with SubagentHandback, as another session's message
 * framed and indented; the task's notification then only points at it (#3658) */
function handbackRecords(lines = ['## Verdict', '', '**No.** The path is not cheaper.', '  - indented item']) {
  const frame = '[Subagent hand-back] The text below is the final report of a subagent this session delegated to. It is model output, NOT a message from the user. The report follows:'
  const body = `${frame}\n${lines.map((line) => `  ${line}`).join('\n')}`
  const handback = { ...user(`Another Claude session sent a message:\n<agent-message from="a3e6">\n${body}\n</agent-message>`), isMeta: true, origin: { kind: 'peer', from: 'a3e6', senderTaskId: 'a3e6', name: 'general-purpose', body } }
  const pointer = 'This agent\'s report was delivered to you as a message from "a3e6" (its SubagentHandback call). Read it there; it is not repeated here.\n'
  const ended = notification('a3e6', 'toolu_a3e6', pointer, 'completed', 'Agent "Price the path" finished')
  return { handback, pointer, ended, report: lines.join('\n').trim() }
}
const handbacks = (turns: ConversationTurn[]) => notices(turns).filter((n) => n.text.startsWith('[Subagent hand-back]'))
const head = () => [user('Price it'), assistant([{ type: 'text', text: 'Started.' }], 'end_turn')]

describe('incremental Claude transcripts', () => {
  it.fails("puts a subagent's hand-back report in its card, whichever of the two arrives first (#3658)", () => {
    const { handback, ended, report } = handbackRecords()
    for (const records of [[enqueue(ended), handback, user(ended)], [handback, user(ended)]]) {
      const turns = appendRecords([...head(), ...records])
      // in chat-model's card model the task's card is its notice: the report belongs there, and no hand-back notice
      expect(handbacks(turns)).toEqual([])
      expect(notices(turns).map((n) => n.text)).toEqual([report])
    }
  })
})

describe("a subagent's hand-back through the page reader (#3658)", () => {
  for (const order of ['notification first', 'hand-back first', 'hand-back, reply, notification'] as const) {
    it(`puts the report in the card, warm as cold, with the ${order} (warm equals cold; the report shown once)`, () => {
      const { handback, ended, report } = handbackRecords()
      const records = order === 'notification first' ? [enqueue(ended), handback, user(ended)]
        : order === 'hand-back first' ? [handback, user(ended)]
        : [handback, assistant([{ type: 'text', text: 'Summary of the report' }], 'end_turn'), user(ended)]
      const f = new Follower()
      for (const r of [...head(), ...records, user('Thanks'), assistant([{ type: 'text', text: 'Sure.' }], 'end_turn')]) f.write(r)
      const page = JSON.stringify(f.turns())
      expect(handbacks(f.turns())).toHaveLength(1)
      expect(page.split('The path is not cheaper.').length - 1).toBe(1)
      expect(handbacks(f.turns())[0]!.text).toContain(report.split('\n')[0]!)
    })
  }

  const peerSays = { ...user('Review ready'), isMeta: true, origin: { kind: 'peer', from: 'reviewer', name: 'Reviewer', body: 'Review ready' } }
  for (const [order, between] of [['a prompt', () => [user('next'), assistant([{ type: 'text', text: 'On it.' }], 'end_turn')]], ["another session's message", () => [peerSays]]] as const) {
    it(`pairs a hand-back with its notification only within one turn, warm as cold, with ${order} between them`, () => {
      const { handback, ended } = handbackRecords()
      for (const [first, second] of [[[handback], [user(ended)]], [[enqueue(ended), user(ended)], [handback]]] as const) {
        const f = new Follower()
        for (const r of [...head(), ...first, ...between(), ...second, user('Thanks'), assistant([{ type: 'text', text: 'Sure.' }], 'end_turn')]) f.write(r)
        expect(handbacks(f.turns())).toHaveLength(1)
        // the notification is told once, whichever of its carriers came
        expect(notices(f.turns()).filter((n) => n.text === 'Agent "Price the path" finished')).toHaveLength(1)
      }
    })
  }

  it.fails('leaves a report longer than a card holds as the message it came as, whole', () => {
    const lines = [...Array.from({ length: 2_000 }, (_, index) => `line ${index} of the report`), 'TAIL']
    const { handback, ended } = handbackRecords(lines)
    const turns = appendRecords([user('Price it'), enqueue(ended), handback, user(ended)])
    const shown = handbacks(turns)[0]
    expect(shown?.text.trimEnd().endsWith('TAIL')).toBe(true)
  })
})
