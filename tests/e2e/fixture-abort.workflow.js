// The lifecycle proof's workflow (tests/e2e/lifecycle.sh, step 6): two waves, where the first never finishes on its own. Each
// node of wave a carries the testkit fake worker's FAKE:silent marker, so its worker runs and never reports; the run waits on
// both until a person aborts it. Wave b's node must then never start: no Ticket, no terminal.
export const meta = {
  name: 'e2e-fixture-abort',
  description: 'Two silent nodes in wave a that only an abort ends, then one node in wave b that must never start',
  phases: [{ title: 'a' }, { title: 'b' }],
}
const tag = args && typeof args.tag === 'string' ? args.tag : 'untagged'
phase('a')
const [a1, a2] = await parallel([
  () => agent(`Hold this terminal and never report.\nFAKE:silent until the run is aborted (${tag})\n`, { label: 'a1' }),
  () => agent(`Hold this terminal and never report.\nFAKE:silent until the run is aborted (${tag})\n`, { label: 'a2' }),
])
phase('b')
const b1 = await agent(`This node runs only after wave a, which an abort ends first.\nFAKE:summary=never-${tag}\n`, { label: 'b1' })
return { a1, a2, b1 }
