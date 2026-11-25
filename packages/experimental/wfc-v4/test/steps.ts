/**
 * The step catalogue the specs declare, in one place: declaration merging adds these labels to `WfcSteps`, and
 * two declarations of the same label must agree, so every spec imports its schemas from here.
 */
export const VERDICT = {
  type: 'object',
  properties: {
    area: { type: 'string' },
    verdict: { type: 'string', enum: ['approve', 'revise'] },
    score: { type: 'integer', minimum: 1, maximum: 5 },
    notes: { type: 'string' },
  },
  required: ['area', 'verdict', 'score', 'notes'],
  additionalProperties: false,
} as const

export const AREAS = ['parser', 'scheduler', 'storage', 'cli'] as const
export type Area = (typeof AREAS)[number]

declare module '../src/types.ts' {
  interface WfcSteps {
    'review-parser': { schema: typeof VERDICT }
    'review-scheduler': { schema: typeof VERDICT }
    'review-storage': { schema: typeof VERDICT }
    'review-cli': { schema: typeof VERDICT }
    'outline-tides': { note: 'a text step: no schema' }
  }
}
