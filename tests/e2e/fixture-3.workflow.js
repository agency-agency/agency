// The end-to-end proof's workflow (tests/e2e/proof.sh, step 6): three nodes in two waves, in the shape of
// packages/workflow/test/fixtures/fixture-3.workflow.js. Each prompt carries the testkit fake worker's FAKE:summary=
// marker on a line of its own, so each node's reply is known: a1 and a2 answer one word each, and b1 answers both as the
// JSON its schema asks for, which proves that a reply reaches the next wave. The floor runs each agent() call as a node
// Ticket admitted by the run, with no Eval of its own.
export const meta = {
  name: 'e2e-fixture-3',
  description: 'Two waves, three nodes: a1 and a2 answer one word each, b1 answers both as JSON',
  phases: [{ title: 'a' }, { title: 'b' }],
}
const tag = args && typeof args.tag === 'string' ? args.tag : 'untagged'
phase('a')
const [a1, a2] = await parallel([
  () => agent(`Answer with one word, and change nothing.\nFAKE:summary=alpha-${tag}\n`, { label: 'a1' }),
  () => agent(`Answer with one word, and change nothing.\nFAKE:summary=beta-${tag}\n`, { label: 'a2' }),
])
phase('b')
const b1 = await agent(
  `Answer with the two words of the first wave as JSON, and change nothing.\nFAKE:summary={"a1":${JSON.stringify(a1)},"a2":${JSON.stringify(a2)}}\n`,
  { label: 'b1', schema: { type: 'object', required: ['a1', 'a2'], properties: { a1: { type: 'string' }, a2: { type: 'string' } } } },
)
log(`e2e-fixture-3 ${tag}: a1=${a1} a2=${a2} b1=${JSON.stringify(b1)}`)
return { a1, a2, b1 }
