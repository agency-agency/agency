// The run's token budget on the engine's start request (L2): it reaches the provider unchanged, and a provider that hands it to
// the vendored interpreter as `RunOptions.budgetTotal` gets the interpreter's refusals, on the wfc `h-budget` fixture's shape.
import { Context } from '@deepseek-ai/cordis'
import { runWorkflow, type Backend } from '@factory-floor/workflow'
import { expect, it } from 'vitest'
import { engineMeta, engineSink, WorkflowEngine, type WorkflowProvider, type WorkflowStartRequest } from '../src/index.ts'

// packages/experimental/wfc-harness/fixtures/h-budget.workflow.js, restated: this package does not depend on the harness.
const H_BUDGET = `export const meta = {
  name: 'wfc-h-budget',
  description: 'A run under a token budget: the script reads it and stops on it, then the interpreter refuses a call and a fan-out once it is spent.',
  phases: [{ title: 'Survey' }, { title: 'Notes' }, { title: 'Over' }],
}
const why = (e) => (/budget/i.test(String(e && e.message)) ? 'budget' : 'other: ' + String(e && e.message))
phase('Survey')
const total = budget.total
const survey = await agent('Survey the field of ' + args.field + ' in one line.', { label: 'survey' })
phase('Notes')
const notes = []
for (const topic of args.topics) {
  if (budget.remaining() <= 0) {
    log('notes: the budget is spent after ' + notes.length + ' notes (' + budget.spent() + ' of ' + total + ')')
    break
  }
  notes.push(await agent('Write one note on ' + topic + ', given this survey:\\n' + survey, { label: 'note-' + topic }))
}
phase('Over')
let refused = 'none'
try {
  await agent('Write one more note on ' + args.topics[0] + '.', { label: 'extra' })
} catch (e) {
  refused = why(e)
}
const late = await parallel(['x', 'y'].map((s) => () => agent('Run late check ' + s + '.', { label: 'late-' + s })))
return { total, spent: budget.spent(), remaining: budget.remaining(), notes: notes.length, refused, late }
`
const ARGS = { field: 'tide gauges', topics: ['floats', 'wells', 'datums', 'drift', 'silt'] }

/** Every answer reports 10 output tokens, as the fixture's backend does (`backend: { usage: true }`). */
function tenTokens(): Backend & { labels: (string | undefined)[] } {
  const labels: (string | undefined)[] = []
  return {
    name: 'ten-tokens',
    labels,
    run: async call => {
      labels.push(call.opts.label)
      return { text: `answer ${call.index}`, usage: { inputTokens: 3, outputTokens: 10 } }
    },
  }
}

/** The engine with a provider that runs the interpreter, as the floor's Workflow Source does, recording each start request. */
async function engineWith(backend: Backend) {
  const root = new Context()
  await root.plugin(WorkflowEngine)
  const requests: (WorkflowStartRequest & { id: string })[] = []
  const provider: WorkflowProvider = {
    name: 'workflow',
    start(request, emit) {
      requests.push(request)
      const result = runWorkflow(request.script, {
        backend, runId: request.id, concurrency: 1, events: engineSink({ id: request.id, meta: request.meta }, emit),
        ...request.args !== undefined && { args: request.args },
        ...request.budgetTotal !== undefined && { budgetTotal: request.budgetTotal },
      }).then(r => r.status === 'completed'
        ? { value: r.result ?? null, stopReason: 'completed' as const }
        : { value: null, stopReason: 'error' as const, errorCode: 'RUN_FAILED' as const, ...r.error !== undefined && { error: r.error } })
      return { result, cancel() {} }
    },
  }
  root.workflowEngine.registerProvider(provider, root)
  return { root, requests }
}

it('hands the budget to the provider unchanged, and the interpreter stops the h-budget run on it', async () => {
  const backend = tenTokens()
  const { root, requests } = await engineWith(backend)
  try {
    const run = root.workflowEngine.start({ id: 'wf-budget', script: H_BUDGET, meta: engineMeta(H_BUDGET), args: ARGS, parent: {}, budgetTotal: 40 })
    const result = await run.result
    expect(requests).toHaveLength(1)
    expect(requests[0]!.budgetTotal).toBe(40)
    expect(result.stopReason).toBe('completed')
    // As the fixture's golden: the survey and three notes spend 40, the extra call and the 2-way fan-out are refused.
    expect(result.value).toEqual({ total: 40, spent: 40, remaining: 0, notes: 3, refused: 'budget', late: [null, null] })
    expect(result.agentsStarted).toBe(4)
    expect(backend.labels).toEqual(['survey', 'note-floats', 'note-wells', 'note-datums'])
  } finally {
    await root.fiber.dispose()
  }
})

it('starts a run with no budget as before: no ceiling, every call runs', async () => {
  const backend = tenTokens()
  const { root, requests } = await engineWith(backend)
  try {
    const run = root.workflowEngine.start({ id: 'wf-unbounded', script: H_BUDGET, meta: engineMeta(H_BUDGET), args: ARGS, parent: {} })
    const result = await run.result
    expect('budgetTotal' in requests[0]!).toBe(false)
    expect(result.stopReason).toBe('completed')
    expect(result.value).toMatchObject({ total: null, spent: 90, notes: 5, refused: 'none' })
    expect(backend.labels).toEqual(['survey', 'note-floats', 'note-wells', 'note-datums', 'note-drift', 'note-silt', 'extra', 'late-x', 'late-y'])
  } finally {
    await root.fiber.dispose()
  }
})
