export const meta = {
  name: 'wfc-a-fanout',
  description: 'Fan out four reviewers over one synthetic change, each with a schema-checked verdict, then tally them.',
  phases: [
    { title: 'Review', detail: 'four reviewers in parallel' },
    { title: 'Tally' },
  ],
}

const VERDICT = {
  type: 'object',
  properties: {
    area: { type: 'string' },
    verdict: { type: 'string', enum: ['approve', 'revise'] },
    score: { type: 'integer', minimum: 1, maximum: 5 },
    notes: { type: 'string' },
  },
  required: ['area', 'verdict', 'score', 'notes'],
  additionalProperties: false,
}
const AREAS = ['parser', 'scheduler', 'storage', 'cli']

phase('Review')
const verdicts = await parallel(
  AREAS.map((area) => () =>
    agent(`Review the ${area} module of the synthetic change ${args.change}. Answer with a verdict and a score.`, {
      label: `review-${area}`,
      phase: 'Review',
      schema: VERDICT,
    }),
  ),
)

phase('Tally')
const approvals = verdicts.filter((v) => v !== null && v.verdict === 'approve').length
const total = verdicts.reduce((n, v) => n + (v === null ? 0 : v.score), 0)
log(`approvals ${approvals}/${verdicts.length}, total score ${total}`)
return { change: args.change, approvals, total, verdicts }
