export const meta = {
  name: 'wfc-g-content',
  description: 'A 3-stage pipeline with no barrier that finishes out of invocation order, a retryable and a terminal failure, then an index; resumed by content identity.',
  phases: [{ title: 'Outline' }, { title: 'Draft' }, { title: 'Polish' }, { title: 'Index' }],
}

const notes = await pipeline(
  args.topics,
  (topic) => agent(`Outline a short note on ${topic}.`, { label: `outline-${topic}`, phase: 'Outline' }),
  (outline, topic) => agent(`Draft the note on ${topic} from this outline:\n${outline}`, { label: `draft-${topic}`, phase: 'Draft' }),
  (draft, topic) => agent(`Polish this draft on ${topic}:\n${draft}`, { label: `polish-${topic}`, phase: 'Polish' }),
)

phase('Index')
const marks = args.topics.map((topic, i) => `${topic}=${notes[i] === null ? 'missing' : 'ok'}`)
const index = await agent(`Index these notes: ${marks.join(', ')}`, { label: 'index' })
return { notes, index }
