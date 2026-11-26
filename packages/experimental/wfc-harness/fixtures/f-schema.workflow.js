export const meta = {
  name: 'wfc-f-schema',
  description: 'Four schema-checked reviews where the fake backend breaks the schema: one answer heals on the retry, one never does.',
  phases: [
    { title: 'Review', detail: 'four reviewers in parallel' },
    { title: 'Tally' },
  ],
}

const VERDICT = {
  type: 'object',
  properties: {
    verdict: { enum: ['approve', 'revise', 'reject'] },
    score: { type: 'integer', minimum: 1, maximum: 5 },
  },
  required: ['verdict', 'score'],
  additionalProperties: false,
}

phase('Review')
const parts = ['parser', 'lexer', 'printer', 'linker']
const reviews = await parallel(
  parts.map((part) => () =>
    agent(`Review the ${part} of change ${args.change}. Answer with a verdict and a score from 1 to 5.`, {
      label: `review-${part}`,
      schema: VERDICT,
    }),
  ),
)

phase('Tally')
const scored = reviews.filter((r) => r !== null)
const missing = parts.filter((_, i) => reviews[i] === null)
if (missing.length > 0) log(`no valid verdict: ${missing.join(', ')}`)
return { reviews, missing, total: scored.reduce((n, r) => n + r.score, 0) }
