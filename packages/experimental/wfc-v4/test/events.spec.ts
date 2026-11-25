import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import { FakeBackend, fixtureById, loadScript, resolveFixtureWorkflow } from '@factory-floor/wfc-harness'
import { journalPlugin, WfcV4 } from '../src/index.ts'

const spec = fixtureById('d-resume')
const { source } = loadScript(spec)

/** One run of fixture d on a fresh root, with an observer plugin on the step events next to the journal. */
async function observe(backend: FakeBackend, resumeFrom?: string) {
  const lines: object[] = []
  const seen: string[] = []
  const root = new Context()
  root.on('wfc/agent', (call) => backend.run(call))
  await root.plugin(WfcV4)
  await root.plugin(journalPlugin, { journal: { append: (line) => lines.push(line) } })
  const observer = root.plugin((ctx: Context) => {
    ctx.on('wfc/started', (ev) => seen.push(`started ${ev.label ?? '?'}`))
    ctx.on('wfc/result', () => seen.push('result'))
    ctx.on('wfc/failed', () => seen.push('failed'))
  })
  await observer
  let n = 0
  const out = await root.wfc.run(source, { args: spec.args, resumeFrom, resolveWorkflow: resolveFixtureWorkflow, newAgentId: () => `t${++n}` })
  await observer.dispose()
  root.emit('wfc/started', { key: 'v2:x', agentId: 'after-dispose' })
  await root.fiber.dispose()
  return { lines, seen, out }
}

describe('wfc-v4 events', () => {
  it('an observer sees every step, and a resume hit emits nothing', async () => {
    const backend = new FakeBackend(spec.backend)
    const first = await observe(backend)
    expect(first.seen.filter((s) => s.startsWith('started'))).toEqual([
      'started plan', 'started work-w1', 'started work-w2', 'started work-w3', 'started merge',
    ])
    expect(first.seen.filter((s) => s === 'failed')).toHaveLength(1)
    expect(first.lines[0]).toEqual({ type: 'launched' })

    const journal = first.lines.map((l) => `${JSON.stringify(l)}\n`).join('')
    const second = await observe(backend, journal)
    expect(second.seen).toEqual(['started work-w3', 'result', 'started merge', 'result'])
    expect(second.lines[0]).toEqual({ type: 'resumed' })
    expect(second.out.invocations.map((i) => i.state)).toEqual(['cached', 'cached', 'cached', 'done', 'done'])
    expect(second.out.result).toMatchObject({ complete: true })
  })

  it('a call with no backend listener fails to null instead of hanging', async () => {
    const root = new Context()
    const lines: { type: string }[] = []
    await root.plugin(WfcV4)
    await root.plugin(journalPlugin, { journal: { append: (line) => lines.push(line as { type: string }) } })
    const out = await root.wfc.run("export const meta = { name: 'x', description: 'y' }\nreturn await agent('p', { label: 'l' })")
    await root.fiber.dispose()
    expect(out).toMatchObject({ status: 'completed', result: null })
    expect(lines.map((l) => l.type)).toEqual(['launched', 'started', 'failed'])
  })
})
