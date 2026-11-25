export const meta = {
  name: 'wfc-c-dedup',
  description: 'Four finders behind a barrier, a dedup in plain code, then a second fan-out over the unique findings.',
  phases: [{ title: 'Find' }, { title: 'Dedup' }, { title: 'Fix' }],
}

const FINDINGS = {
  type: 'object',
  properties: { defects: { type: 'array', items: { type: 'string' } } },
  required: ['defects'],
}

phase('Find')
const found = await parallel(
  args.sources.map((source) => () =>
    agent(`List the defects in the synthetic source file ${source}.`, { label: `find-${source}`, schema: FINDINGS }),
  ),
)

phase('Dedup')
const unique = [...new Set(found.flatMap((f) => (f === null ? [] : f.defects)))].sort()
log(`${unique.length} unique defects from ${found.length} finders`)

phase('Fix')
const fixes = await parallel(
  unique.map((defect) => () => agent(`Propose a one-line fix for the defect "${defect}".`, { label: `fix-${defect}` })),
)
return { unique, fixes: Object.fromEntries(unique.map((d, i) => [d, fixes[i]])) }
