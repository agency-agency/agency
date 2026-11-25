export const meta = {
  name: 'wfc-e-child',
  description: 'The child of fixture e: two research calls in parallel and a summary, under its own phase.',
  phases: [{ title: 'Collect' }, { title: 'Summarize' }],
}

phase('Collect')
const facts = await parallel(
  ['history', 'status'].map((aspect) => () =>
    agent(`Collect the ${aspect} facts about ${args.topic}. Brief:\n${args.brief}`, { label: `child-${aspect}` }),
  ),
)

phase('Summarize')
const summary = await agent(`Summarize these facts in one paragraph: ${facts.join(' | ')}`, { label: 'child-summary' })
return { topic: args.topic, facts, summary }
