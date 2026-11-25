import { describe, expect, it } from 'vitest'
import { fixtureById, scoreFixture, type VariantRunner } from '@factory-floor/wfc-harness'
import { defineWorkflow } from '../src/index.ts'
import { runOnCordis } from '../src/wfc-runner.ts'
import { AREAS, VERDICT } from './steps.ts'

/** Fixture a-fanout written in TypeScript with typed steps: the labels are catalogued, the verdicts are typed. */
const typedFanout = defineWorkflow<{ change: string }>(
  {
    name: 'wfc-a-fanout',
    description: 'Fan out four reviewers over one synthetic change, each with a schema-checked verdict, then tally them.',
    phases: [{ title: 'Review', detail: 'four reviewers in parallel' }, { title: 'Tally' }],
  },
  async ({ args, step, parallel, phase, log }) => {
    phase('Review')
    const verdicts = await parallel(
      AREAS.map((area) => () =>
        step(`review-${area}`, `Review the ${area} module of the synthetic change ${args.change}. Answer with a verdict and a score.`, {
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
  },
)

const typedRunner: VariantRunner = {
  name: 'wfc-v4 typed a-fanout',
  run: (req) => runOnCordis(req, (wfc, options) => wfc.runTyped(typedFanout, options)),
}

describe('wfc-v4 typed authoring', () => {
  it('the TypeScript form of fixture a gives the golden result, journal and calls', async () => {
    const score = await scoreFixture(typedRunner, fixtureById('a-fanout'))
    expect(score.pass, JSON.stringify(score)).toBe(true)
  })
})
