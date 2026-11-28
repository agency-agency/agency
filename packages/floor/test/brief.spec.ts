// The worker's brief: prompts/brief.md filled from a Ticket (a lane brief with the goal in the requester's words, where to
// work, what done means, how to report and what to do when blocked).
import { describe, expect, it } from 'vitest'
import type { Ticket, Trigger } from '@factory-floor/core'
import { composeBrief, DEFAULT_DONE, doneMeans, inputMessage, type BriefFacts } from '../src/executor/brief.ts'

const trigger = (text: string, overrides: Partial<Trigger> = {}): Trigger => ({ id: 't1', source: 'direct', threads: [], actor: { id: 'tom', source: 'direct' }, human: true,
  at: '2026-11-28T00:00:00.000Z', text, meta: {}, ...overrides })
const ticket = (overrides: Partial<Ticket> = {}): Ticket => ({ id: 'tk-1', title: 'Tidy the changelog', assignments: [], inputs: [], undelivered: [],
  execution: { name: 'tidy-changelog', directory: '/work/tidy-changelog', assignment: '' }, ...overrides } as unknown as Ticket)
/** The facts of a first attempt with nothing waiting, started in the Ticket's own directory. */
const facts = (origin: Trigger | undefined, more: Partial<BriefFacts> = {}): BriefFacts =>
  ({ origin, batch: [], inputs: [], earlier: [], directory: '/work/tidy-changelog', ...more })

describe('composeBrief', () => {
  it('opens with the Ticket, quotes the requester\'s words, and names the directory, Done means, report and blocked sections', () => {
    const brief = composeBrief(ticket(), 1, facts(trigger('Please\nwrite one sentence to notes.txt')))
    expect(brief.startsWith('# Tidy the changelog\n')).toBe(true)
    expect(brief).toContain('Ticket tk-1 (attempt 1)')
    // The requester, when they wrote and the Trigger's id (which orchestrator_ack and reply_to_trigger_id take), then the words.
    expect(brief).toContain('## Goal\ntom wrote on 2026-11-28T00:00:00.000Z (trigger t1):\n> Please\n> write one sentence to notes.txt\n')
    expect(brief).toContain('- Work in /work/tidy-changelog, the directory you were started in.')
    expect(brief).toContain(`## Done means\n${DEFAULT_DONE}`)
    // How to report: ready with a summary, the pull-request number for a code change, and the tool's own name.
    expect(brief).toContain('`orchestrator_report`')
    expect(brief).toMatch(/state `ready`, with a summary/)
    expect(brief).toMatch(/pull request.*`pr_number`/)
    // What to do when blocked: report blocked, with the question as human_action.
    expect(brief).toMatch(/## When you are blocked[\s\S]*state `blocked`[\s\S]*`human_action` holds the one question/)
    // No template placeholder is left, and the lineage comment is not part of the text.
    expect(brief).not.toMatch(/\{\w+\}/)
    expect(brief).not.toContain('<!--')
  })

  it('tells a code change what the pull-request claim accepts: a branch ending in the Ticket\'s name, and its number by either report', () => {
    const brief = composeBrief(ticket(), 1, facts(trigger('Fix the build')))
    // claimPull binds a pull request by the floor's account only from a branch whose last path segment is AGENCY_TICKET_NAME.
    expect(brief).toMatch(/a branch whose last path segment is `\$AGENCY_TICKET_NAME` \(for example `agent\/\$AGENCY_TICKET_NAME`\)/)
    // The number goes with the ready report: the tool's pr_number, or the CLI's --pr.
    expect(brief).toMatch(/`pr_number`[^\n]*`agency report ready "<summary>" --pr <number>`/)
  })

  it('names the directory the worker is started in, which a Trigger\'s or a recipe\'s cwd may make another than the Ticket\'s', () => {
    const brief = composeBrief(ticket(), 1, facts(trigger('x'), { directory: '/srv/checkout' }))
    expect(brief).toContain('- Work in /srv/checkout, the directory you were started in.')
    expect(brief).not.toContain('/work/tidy-changelog')
  })

  it('takes Done means from the request when it has that section, up to the next heading', () => {
    const request = '# Fix the date\n\nIt prints UTC.\n\n## Done means\n\n- `pnpm test` passes\n- the date shows local time\n\n## Notes\nx'
    expect(doneMeans(request)).toBe('- `pnpm test` passes\n- the date shows local time')
    expect(doneMeans('## Done means\nthe file exists')).toBe('the file exists')
    expect(doneMeans('no section here')).toBe(DEFAULT_DONE)
    expect(doneMeans(undefined)).toBe(DEFAULT_DONE)
    expect(composeBrief(ticket(), 1, facts(trigger(request)))).toContain('## Done means\n- `pnpm test` passes\n- the date shows local time\n\n## Report')
  })

  it('reads Done means as the intent Source does, so an Intent it offers as scoped brings its own Done means to the brief', () => {
    // The intent Source offers a file whose heading ends in a colon or sits indented, and none whose heading is in a code fence.
    expect(doneMeans('# Fix\n\n## Done means:\n- it builds\n')).toBe('- it builds')
    expect(doneMeans('# Fix\n\n  ### DONE MEANS\nthe file exists\n')).toBe('the file exists')
    expect(doneMeans('# Fix\n\n```md\n## Done means\nquoted\n```\n')).toBe(DEFAULT_DONE)
  })

  it('closes with the floor\'s standing instructions and their prompt revision, and has no such section without them', () => {
    const brief = composeBrief(ticket(), 1, facts(trigger('x'), { instructions: { revision: 3, text: 'Shared rules.\n\n## work\nWork rules.' } }))
    expect(brief).toMatch(/## When you are blocked\n[^\n]+\n\n# Standing instructions \(prompt revision 3\)\nShared rules\.\n\n## work\nWork rules\.$/)
    expect(composeBrief(ticket(), 1, facts(trigger('x')))).not.toContain('Standing instructions')
  })

  it('gives a note on the Ticket as context from nobody in particular', () => {
    expect(inputMessage({ id: 'n1', kind: 'note', text: 'The other ticket found the cause.', at: '2026-11-28T00:00:00.000Z' }))
      .toBe('A note on this Ticket, for context only: The other ticket found the cause.')
  })

  it('does not read a placeholder in the request or the title as one of the template\'s', () => {
    const brief = composeBrief(ticket({ title: 'Rename {ticket}' }), 1, facts(trigger('write {directory} and {done} literally')))
    expect(brief.startsWith('# Rename {ticket}\n')).toBe(true)
    expect(brief).toContain('> write {directory} and {done} literally')
  })

  it('falls back to the title as the goal when the Ticket has no origin Trigger', () => {
    expect(composeBrief(ticket(), 1, facts(undefined))).toContain(`## Goal\nTidy the changelog\n\n## Boundaries`)
  })

  it('carries the assignment note, the batch, waiting and earlier Inputs, and a retry after the goal', () => {
    const t = ticket({ assignments: [{ id: 'a1', endedReason: 'retried' }, { id: 'a2' }] as unknown as Ticket['assignments'],
      execution: { name: 'n', directory: '/work/n', assignment: 'Routing note: small' } })
    const batch = [trigger('and this', { id: 't2', at: '2026-11-28T00:01:00.000Z', actor: { id: 'ann', source: 'direct' } })]
    const brief = composeBrief(t, 2, facts(trigger('do it'), { batch, inputs: ['{"waiting":1}'], earlier: ['{"earlier":1}'], directory: '/work/n' }))
    expect(brief).toContain('(attempt 2)')
    const goal = brief.indexOf('## Goal'), more = brief.indexOf('### Assignment'), boundaries = brief.indexOf('## Boundaries')
    expect(goal).toBeLessThan(more)
    expect(more).toBeLessThan(boundaries)
    expect(brief).toContain('### Assignment\nRouting note: small')
    expect(brief).toContain('### Other messages of this request\nann wrote on 2026-11-28T00:01:00.000Z (trigger t2):\n> and this')
    expect(brief).toContain('### Messages waiting for you\n{"waiting":1}')
    expect(brief).toContain('### Earlier attempts of this Ticket were given\n{"earlier":1}')
    expect(brief).toContain('### Retried\nA person retried this ticket.')
  })

  it('has no extra sections for a first attempt with nothing else', () => {
    expect(composeBrief(ticket(), 1, facts(trigger('x')))).not.toContain('###')
  })
})
