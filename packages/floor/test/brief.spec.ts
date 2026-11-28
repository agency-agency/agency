// The worker's brief: prompts/brief.md filled from a Ticket (a lane brief with the goal in the requester's words, where to
// work, what done means, how to report and what to do when blocked).
import { describe, expect, it } from 'vitest'
import type { Ticket, Trigger } from '@factory-floor/core'
import { composeBrief, DEFAULT_DONE, doneMeans } from '../src/executor/brief.ts'

const trigger = (text: string, overrides: Partial<Trigger> = {}): Trigger => ({ id: 't1', source: 'direct', threads: [], actor: { id: 'tom', source: 'direct' }, human: true,
  at: '2026-11-28T00:00:00.000Z', text, meta: {}, ...overrides })
const ticket = (overrides: Partial<Ticket> = {}): Ticket => ({ id: 'tk-1', title: 'Tidy the changelog', assignments: [], inputs: [], undelivered: [],
  execution: { name: 'tidy-changelog', directory: '/work/tidy-changelog', assignment: '' }, ...overrides } as unknown as Ticket)

describe('composeBrief', () => {
  it('opens with the Ticket, quotes the requester\'s words, and names the directory, Done means, report and blocked sections', () => {
    const brief = composeBrief(ticket(), 1, trigger('Please\nwrite one sentence to notes.txt'), [], [])
    expect(brief.startsWith('# Tidy the changelog\n')).toBe(true)
    expect(brief).toContain('Ticket tk-1 (attempt 1)')
    expect(brief).toContain('## Goal\ntom wrote:\n> Please\n> write one sentence to notes.txt\n')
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

  it('takes Done means from the request when it has that section, up to the next heading', () => {
    const request = '# Fix the date\n\nIt prints UTC.\n\n## Done means\n\n- `pnpm test` passes\n- the date shows local time\n\n## Notes\nx'
    expect(doneMeans(request)).toBe('- `pnpm test` passes\n- the date shows local time')
    expect(doneMeans('## Done means\nthe file exists')).toBe('the file exists')
    expect(doneMeans('no section here')).toBe(DEFAULT_DONE)
    expect(doneMeans(undefined)).toBe(DEFAULT_DONE)
    expect(composeBrief(ticket(), 1, trigger(request), [], [])).toContain('## Done means\n- `pnpm test` passes\n- the date shows local time\n\n## Report')
  })

  it('does not read a placeholder in the request as one of the template\'s', () => {
    const brief = composeBrief(ticket(), 1, trigger('write {directory} and {done} literally'), [], [])
    expect(brief).toContain('> write {directory} and {done} literally')
  })

  it('carries the assignment note, the batch, waiting and earlier Inputs, and a retry after the goal', () => {
    const t = ticket({ assignments: [{ id: 'a1', endedReason: 'retried' }, { id: 'a2' }] as unknown as Ticket['assignments'],
      execution: { name: 'n', directory: '/work/n', assignment: 'Routing note: small' } })
    const brief = composeBrief(t, 2, trigger('do it'), [trigger('and this', { id: 't2', actor: { id: 'ann', source: 'direct' } })], ['{"waiting":1}'], ['{"earlier":1}'])
    expect(brief).toContain('(attempt 2)')
    const goal = brief.indexOf('## Goal'), more = brief.indexOf('### Assignment'), boundaries = brief.indexOf('## Boundaries')
    expect(goal).toBeLessThan(more)
    expect(more).toBeLessThan(boundaries)
    expect(brief).toContain('### Assignment\nRouting note: small')
    expect(brief).toContain('### Other messages of this request\nann wrote:\n> and this')
    expect(brief).toContain('### Messages waiting for you\n{"waiting":1}')
    expect(brief).toContain('### Earlier attempts of this Ticket were given\n{"earlier":1}')
    expect(brief).toContain('### Retried\nA person retried this ticket.')
  })

  it('has no extra sections for a first attempt with nothing else', () => {
    expect(composeBrief(ticket(), 1, trigger('x'), [], [])).not.toContain('###')
  })
})
