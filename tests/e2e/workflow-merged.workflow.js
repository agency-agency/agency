// The workflow of tests/e2e/drills/proof-workflow-merged.sh: three nodes in sequence. `a` answers at once. `b` runs on the
// recipe `prgated`, whose worker names a pull request in its report, so its Ticket stays open on that pull request and ends
// merged when the drill merges it; the node still succeeds and its reply is the worker's report summary. `c` is asked after
// `b` and carries b's reply, which proves the run went on after a merged node.
export const meta = {
  name: 'e2e-workflow-merged',
  description: 'a, then b (its Ticket ends merged), then c carrying b\'s reply',
  phases: [{ title: 'a' }, { title: 'b' }, { title: 'c' }],
}
phase('a')
const a = await agent('Answer with one word, and change nothing.\nFAKE:summary=alpha-merged\n', { label: 'a', recipe: 'fake' })
phase('b')
const b = await agent(`Open the pull request, and change nothing. You were told ${a}.\nFAKE:summary=beta-merged-by-pull-request\n`, { label: 'b', recipe: 'prgated' })
phase('c')
const c = await agent(`Answer with one word, and change nothing. The pull request answered ${b}.\nFAKE:summary=gamma-after-${b.length}\n`, { label: 'c', recipe: 'fake' })
return { a, b, c }
