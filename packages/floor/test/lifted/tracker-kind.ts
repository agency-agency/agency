// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), src/sources/github.ts
// Changed: a network-free tracker-shaped test kind for the lifted Policy and registry specs: its config defaults, receiving scopes, admission rows, search and Policy part only; no accounts, polling, reader, channel or environment.
/**
 * A tracker-shaped Source kind for specs: an issue tracker that receives what addresses the agent, and observes new
 * issues, new pulls, comments and the default branch's CI where its switches are on. Accounts are plain names, compared
 * without case; a bot's name may end in `[bot]`. A CI event names a `branch` (the default branch's) or a `number` (a
 * pull's), and only the branch's has a receiving scope.
 */
import { z } from 'zod'
import type { SourceKind } from '../../src/sources/kind.ts'

export const TRACKER_SOURCE = 'tracker'

const TrackerConfigSchema = z.object({ pollSeconds: z.number().int().min(60).max(3600).default(60),
  failuresBeforeError: z.number().int().min(1).max(20).default(3),
  observeIssues: z.boolean().default(false), observePulls: z.boolean().default(false), observeComments: z.boolean().default(false),
  observeCi: z.boolean().default(false) }).strict()
export type TrackerConfig = z.infer<typeof TrackerConfigSchema>
const OBSERVED = { issues: 'observeIssues', pulls: 'observePulls', comments: 'observeComments', ci: 'observeCi' } as const
type Scope = keyof typeof OBSERVED
function scopeOf(meta: Record<string, unknown>): Scope | undefined {
  if (meta.ci === true) return typeof meta.branch === 'string' ? 'ci' : undefined
  if (meta.kind === 'issue') return 'issues'
  if (meta.kind === 'pull') return 'pulls'
  return meta.kind === 'conversation' || meta.kind === 'inline' || meta.kind === 'review' ? 'comments' : undefined
}

export const trackerKind: SourceKind<TrackerConfig> = {
  kind: TRACKER_SOURCE,
  title: { zh: 'tracker', en: 'Tracker' },
  description: { zh: '', en: 'Receives what addresses the agent in an issue tracker, and what its switches observe.' },
  schema: TrackerConfigSchema,
  fields: [
    { key: 'pollSeconds', type: 'number', advanced: true, min: 60, max: 3600, label: { zh: 'poll', en: 'Polling interval / seconds' } },
    { key: 'failuresBeforeError', type: 'number', advanced: true, min: 1, max: 20, label: { zh: 'failures', en: 'Failed polls before reporting an error' } },
    { key: 'observeIssues', type: 'switch', label: { zh: 'issues', en: 'Receive new issues' } },
    { key: 'observePulls', type: 'switch', label: { zh: 'pulls', en: 'Receive new pulls' } },
    { key: 'observeComments', type: 'switch', label: { zh: 'comments', en: 'Receive comments' } },
    { key: 'observeCi', type: 'switch', label: { zh: 'ci', en: 'Receive the default branch\'s CI' } }],
  // What the Source observes across the tracker it receives in full; elsewhere, only what addresses the agent.
  scope: ({ meta }, config) => {
    const row = scopeOf(meta)
    return { listened: true, observed: row !== undefined && config[OBSERVED[row]], ...row ? { row } : {} }
  },
  health: ['tracker'],
  // `#12`, `12`, or the page of an issue or pull names Thread 12.
  find: query => {
    const number = (/^#?(\d+)$/.exec(query.trim()) ?? /tracker\.test\/[^/]+\/(?:pull|issues)\/(\d+)/.exec(query))?.[1]
    return { threads: number ? [`${TRACKER_SOURCE}:${number}`] : [], terms: [] }
  },
  policy: {
    schema: z.object({ allowed: z.array(z.object({ id: z.string().regex(/^[A-Za-z0-9-]+$/) }).strict()).default([]),
      bots: z.array(z.object({ id: z.string().regex(/^[A-Za-z0-9-]+(\[bot\])?$/) }).strict()).optional() }).strict(),
    fields: [{ key: 'allowed', type: 'rows', label: { zh: 'allowed', en: 'Accounts that may originate work' },
      columns: [{ key: 'id', type: 'text', label: { zh: 'account', en: 'Account' }, pattern: '[A-Za-z0-9\\-]+' }] },
    { key: 'bots', type: 'rows', label: { zh: 'bots', en: 'Bots whose comments may become candidates' },
      columns: [{ key: 'id', type: 'text', label: { zh: 'account', en: 'Account' }, pattern: '[A-Za-z0-9\\-]+(\\[bot\\])?' }] }],
    explicit: { zh: '', en: 'An account on the list mentions the agent\'s account in an issue or a comment.' },
    rows(stored) {
      const config = TrackerConfigSchema.partial().parse(stored)
      const note = (observed: boolean | undefined) => observed ? { zh: 'all', en: 'All' } : { zh: '@', en: '@ only' }
      const row = (id: Scope, label: { zh: string; en: string }) => ({ id, label, note: note(config[OBSERVED[id]]),
        cells: { listedUnaddressed: !!config[OBSERVED[id]], unlistedAddressed: true, unlistedUnaddressed: !!config[OBSERVED[id]] } })
      return [row('issues', { zh: 'issues', en: 'New issues' }), row('pulls', { zh: 'pulls', en: 'New pulls' }),
        row('comments', { zh: 'comments', en: 'Comments' }),
        // CI has no sender, so only the cell of a sender off the list who does not address the agent applies.
        { id: 'ci', label: { zh: 'ci', en: 'Default branch CI' }, note: config.observeCi ? { zh: 'yes', en: 'Received' } : { zh: 'no', en: 'Not received' },
          cells: { listedUnaddressed: false, unlistedAddressed: false, unlistedUnaddressed: !!config.observeCi } }]
    },
  },
}
