export const meta = {
  name: 'wfc-i-cancel',
  description: 'A brief, three steps in parallel (the third is slow), then a join; the harness cancels the first run while the third step is in flight, and the second run resumes it.',
  phases: [{ title: 'Brief' }, { title: 'Steps' }, { title: 'Join' }],
}

phase('Brief')
const brief = await agent(`Write a brief for: ${args.goal}.`, { label: 'brief' })

phase('Steps')
const steps = ['s1', 's2', 's3']
const done = await parallel(steps.map((step) => () => agent(`Carry out step ${step} of this brief:\n${brief}`, { label: `step-${step}` })))

phase('Join')
const joined = await agent(`Join these step results: ${JSON.stringify(done)}`, { label: 'join' })
return { brief, done, joined, complete: done.every((d) => d !== null) }
