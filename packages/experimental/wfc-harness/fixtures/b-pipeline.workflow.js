export const meta = {
  name: 'wfc-b-pipeline',
  description: 'A three-stage pipeline (outline, draft, polish) over three synthetic topics, with no barrier between stages.',
  phases: [{ title: 'Write', model: 'haiku' }],
}

const NOTE = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    words: { type: 'integer', minimum: 50, maximum: 400 },
    final: { type: 'boolean' },
  },
  required: ['title', 'words', 'final'],
}

phase('Write')
const notes = await pipeline(
  args.topics,
  (topic) => agent(`Outline a short note about ${topic}.`, { label: `outline-${topic}` }),
  (outline, topic) => agent(`Draft the note about ${topic} from this outline:\n${outline}`, { label: `draft-${topic}` }),
  (draft, topic, index) =>
    agent(`Polish note ${index + 1} of ${args.topics.length}, about ${topic}:\n${draft}`, {
      label: `polish-${topic}`,
      model: 'sonnet',
      schema: NOTE,
    }),
)
log(`polished ${notes.filter((n) => n !== null).length} notes`)
return { notes }
