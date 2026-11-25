export const meta = {
  name: 'wfc-e-nested',
  description: 'A brief, a nested child workflow one level down (research fan-out and summary), then a schema-checked report.',
  phases: [{ title: 'Brief' }, { title: 'Research' }, { title: 'Report' }],
}

const REPORT = {
  type: 'object',
  properties: {
    headline: { type: 'string' },
    confidence: { type: 'string', enum: ['low', 'medium', 'high'] },
    sections: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 2 },
  },
  required: ['headline', 'confidence', 'sections'],
}

phase('Brief')
const brief = await agent(`Write a two-line brief on the synthetic topic ${args.topic}.`, { label: 'brief' })

phase('Research')
const research = await workflow('e-child', { topic: args.topic, brief })

phase('Report')
const report = await agent(`Write the report on ${args.topic} from this research:\n${JSON.stringify(research)}`, {
  label: 'report',
  schema: REPORT,
})
return { brief, research, report }
