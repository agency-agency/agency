// Derived from devswha/ovis@741a7f1d (MIT), server/opencode.test.ts
// opencode's row-stream shapes, as reader-opencode's spec restates them, in a small synthetic export for the invariants.
const T0 = Date.parse('2026-10-07T09:00:00Z')
type Row = [id: string, type: string, data: Record<string, unknown>]
function ndjson(...rows: (Row | string)[]): string {
  const seqs = new Map<string, number>()
  return rows.map((r) => {
    if (typeof r === 'string') return `${r}\n`
    const [id, type, data] = r
    if (!seqs.has(id)) seqs.set(id, 4 + 2 * seqs.size)
    return `${JSON.stringify({ id, seq: seqs.get(id), type, data })}\n`
  }).join('')
}
const user = (id: string, text: string): Row => [id, 'user', { time: { created: T0 }, text, files: [], agents: [] }]
const step = (id: string, content: unknown[], extra: Record<string, unknown> = {}): Row =>
  [id, 'assistant', { time: { created: T0 + 10, completed: T0 + 20 }, agent: 'build', content, finish: 'tool-calls', ...extra }]
const tool = (name: string, state: Record<string, unknown>, callID: string) => ({ type: 'tool', tool: name, callID, state })
const ROWS: (Row | string)[] = [
  user('msg_u1', 'Create hello.txt'),
  step('msg_a1', [{ type: 'reasoning', text: 'Write it.' }, tool('write', { status: 'running', input: { path: 'hello.txt' } }, 'call_w')], { modelID: 'm' }),
  step('msg_a1', [{ type: 'reasoning', text: 'Write it.' }, tool('write', { status: 'completed', input: { path: 'hello.txt' }, content: [{ type: 'text', text: 'Created' }] }, 'call_w')], { modelID: 'm' }),
  step('msg_a2', [{ type: 'text', text: 'It says hi.' }], { finish: 'stop' }),
  ['msg_i1', 'idle', { time: { created: T0 + 30 }, outcome: 'succeeded' }],
  ['msg_sh1', 'shell', { time: { created: T0 + 40 }, command: 'ls', status: 'running' }],
  ['msg_sh1', 'shell', { time: { created: T0 + 40 }, command: 'ls', status: 'exited', output: { output: 'hello.txt\n' } }],
  ['msg_c1', 'compaction', { time: { created: T0 + 70 }, status: 'completed', summary: 'Summary.' }],
  user('msg_u2', 'again'),
  ['msg_ab', 'assistant', { time: { created: T0 + 80 }, content: [{ type: 'text', text: 'partial' }], error: { type: 'aborted' } }],
]
export const OPENCODE_ROWS = ndjson(...ROWS)
/** The same rows with a row type opencode's reader does not know: `stats().unknown` may be more than 0. */
export const OPENCODE_UNKNOWN_ROW = ndjson(...ROWS, ['msg_x1', 'hologram', { time: { created: T0 + 51 } }], 'this line is not JSON')
