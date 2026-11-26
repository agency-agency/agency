// Derived from devswha/ovis@741a7f1d (MIT), server/pi.test.ts
// pi's own record shapes, as reader-pi's spec restates them, in one small synthetic conversation for the invariants.
const jsonl = (rows: unknown[]) => rows.map((r) => `${JSON.stringify(r)}\n`).join('')

const T = (s: number) => `2026-09-30T00:00:${String(s).padStart(2, '0')}.000Z`
export const PI_CONVERSATION = jsonl([
  { type: 'session', version: 3, id: 'sess-synthetic', parentId: null, timestamp: T(0) },
  { type: 'model_change', id: 'm1', parentId: 'sess-synthetic', timestamp: T(0), provider: 'test', modelId: 'qwen-test' },
  { type: 'thinking_level_change', id: 't1', parentId: 'm1', timestamp: T(0), thinkingLevel: 'medium' },
  { type: 'message', id: 'u1', parentId: 't1', timestamp: T(2), message: { role: 'user', content: [{ type: 'text', text: 'fix the crash' }] } },
  { type: 'message', id: 'a1', parentId: 'u1', timestamp: T(3), message: {
    role: 'assistant', model: 'qwen-test', provider: 'test', stopReason: 'toolUse', usage: { input: 100, output: 20, totalTokens: 120 },
    content: [{ type: 'thinking', thinking: 'the null check is missing' }, { type: 'text', text: "I'll add the guard." }, { type: 'toolCall', id: 'c1', name: 'read', arguments: { path: 'src/app.ts' } }],
  } },
  { type: 'message', id: 'r1', parentId: 'a1', timestamp: T(4), message: { role: 'toolResult', toolCallId: 'c1', toolName: 'read', content: [{ type: 'text', text: 'export const app = null;' }] } },
  { type: 'message', id: 'a2', parentId: 'r1', timestamp: T(5), message: { role: 'assistant', model: 'qwen-test', provider: 'test', stopReason: 'stop', content: [{ type: 'text', text: 'Guarded.' }] } },
  { type: 'message', id: 'u2', parentId: 'a2', timestamp: T(6), message: { role: 'user', content: [{ type: 'text', text: 'and the test?' }] } },
  { type: 'message', id: 'a3', parentId: 'u2', timestamp: T(7), message: { role: 'assistant', model: 'qwen-test', provider: 'test', stopReason: 'stop', content: [{ type: 'text', text: 'Added one.' }] } },
])

