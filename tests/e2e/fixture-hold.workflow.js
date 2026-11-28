// The workflow of tests/e2e/drills/workflow-hold.sh: three nodes in sequence. `n1` runs on the recipe `gated`, so it works until
// the drill opens its Ticket's gate, which lets the drill hold the run while n1 runs. `n2` carries n1's answer and `n3` n2's,
// each on the recipe `fake`; each prompt names its answer with the testkit fake worker's FAKE:summary= marker on a line of its own.
export const meta = {
  name: 'e2e-fixture-hold',
  description: 'n1 (gated), then n2, then n3, each after the one before it',
  phases: [{ title: 'one' }, { title: 'two' }, { title: 'three' }],
}
phase('one')
const n1 = await agent('Answer with one word, and change nothing.\nFAKE:summary=first\n', { label: 'n1', recipe: 'gated' })
phase('two')
const n2 = await agent(`Answer with one word, and change nothing. You were told ${n1}.\nFAKE:summary=second\n`, { label: 'n2', recipe: 'fake' })
phase('three')
const n3 = await agent(`Answer with one word, and change nothing. You were told ${n2}.\nFAKE:summary=third\n`, { label: 'n3', recipe: 'fake' })
return { n1, n2, n3 }
