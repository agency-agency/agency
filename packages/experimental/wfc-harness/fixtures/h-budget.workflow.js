export const meta = {
  name: 'wfc-h-budget',
  description: 'A run under a token budget: the script reads it and stops on it, then the interpreter refuses a call and a fan-out once it is spent.',
  phases: [{ title: 'Survey' }, { title: 'Notes' }, { title: 'Over' }],
}

const why = (e) => (/budget/i.test(String(e && e.message)) ? 'budget' : `other: ${String(e && e.message)}`)

phase('Survey')
const total = budget.total
const survey = await agent(`Survey the field of ${args.field} in one line.`, { label: 'survey' })

phase('Notes')
const notes = []
for (const topic of args.topics) {
  if (budget.remaining() <= 0) {
    log(`notes: the budget is spent after ${notes.length} notes (${budget.spent()} of ${total})`)
    break
  }
  notes.push(await agent(`Write one note on ${topic}, given this survey:\n${survey}`, { label: `note-${topic}` }))
}

phase('Over')
let refused = 'none'
try {
  await agent(`Write one more note on ${args.topics[0]}.`, { label: 'extra' })
} catch (e) {
  refused = why(e)
}
const late = await parallel(['x', 'y'].map((s) => () => agent(`Run late check ${s}.`, { label: `late-${s}` })))
return { total, spent: budget.spent(), remaining: budget.remaining(), notes: notes.length, refused, late }
