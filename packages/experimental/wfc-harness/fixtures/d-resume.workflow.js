export const meta = {
  name: 'wfc-d-resume',
  description: 'Plan, three work items in parallel (the fake backend fails the third once), then merge; resumed after the failure.',
  phases: [{ title: 'Plan' }, { title: 'Work' }, { title: 'Merge' }],
}

phase('Plan')
const plan = await agent(`Plan three synthetic work items for the goal: ${args.goal}.`, { label: 'plan' })

phase('Work')
const items = ['w1', 'w2', 'w3']
const done = await parallel(
  items.map((item) => () => agent(`Do work item ${item} of this plan:\n${plan}`, { label: `work-${item}` })),
)

phase('Merge')
const merged = await agent(`Merge these work results into one summary: ${JSON.stringify(done)}`, { label: 'merge' })
const missing = items.filter((_, i) => done[i] === null)
if (missing.length > 0) log(`incomplete: ${missing.join(', ')}`)
return { plan, done, merged, complete: missing.length === 0 }
