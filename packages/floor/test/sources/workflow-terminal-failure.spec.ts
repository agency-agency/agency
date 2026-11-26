// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), tests/workflow-terminal-failure.spec.ts
// Changed: on `workflow-host.ts`; the relay is the brain inbox's `relay` effect (`RunsHooks.relayFailure`); formatted to the house style.
// A run that fails tells the brain once, in the transaction that records the failure, and with no raw error or task text.
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { newDirectory } from '../fixture.ts'
import { workflowHost, type WorkflowHost } from './workflow-host.ts'

const hosts: WorkflowHost[] = [], directories: string[] = []
afterEach(async () => {
  for (const h of hosts.splice(0)) await h.stop().catch(() => {})
  for (const d of directories.splice(0)) rmSync(d, { recursive: true, force: true })
})
const until = async (check: () => unknown) => vi.waitFor(() => expect(check()).toBeTruthy(), { timeout: 3000, interval: 5 })
async function start(body: string, directory = newDirectory()) {
  if (!directories.includes(directory)) directories.push(directory)
  const h = workflowHost(directory); hosts.push(h); await h.started
  const script = join(directory, 'terminal.workflow.js')
  writeFileSync(script, `export const meta={name:'terminal',description:'literal test'};\n${body}`)
  return { h, directory, id: h.runs.startRun({ script, cwd: directory }).run_id }
}

describe('actionable workflow terminal failure relay', () => {
  it('commits one stable run-ID relay with terminal failure, without raw error or task content', async () => {
    const { h, id } = await start("throw new Error('PRIVATE PAPER OR TOKEN MUST NEVER BE RELAYED');")
    await until(() => h.run(id)?.state === 'failed')
    expect(h.run(id)?.failureRelayQueued).toBe(true)
    expect(h.relayFailure).toHaveBeenCalledTimes(1)
    const [key, text] = h.relayFailure.mock.calls[0]!
    expect(key).toBe(`workflow-terminal-failure:${id}`)
    expect(JSON.parse(text)).toMatchObject({ kind: 'workflow-terminal-failure', run_id: id, error_code: 'workflow-failed', last_node: null })
    expect(text).not.toContain('PRIVATE')
    expect(text.length).toBeLessThan(1600)
    expect(h.effects.pending('relay', key)).toBe(true)
    expect(h.runs.status(id)[0]?.state).toBe('failed')
  })
  it('does not re-enqueue on restart/replay and leaves a failed delivery durable', async () => {
    const { h: first, id, directory } = await start("throw new Error('literal');")
    await until(() => first.run(id)?.state === 'failed')
    first.effects.handle('relay', async () => { throw Error('temporary transport') }, { retry: [60000, 60000] })
    await first.effects.idle('relay')
    expect(first.effects.pending('relay')).toBe(true)
    await first.stop(); hosts.splice(hosts.indexOf(first), 1)
    const second = workflowHost(directory); hosts.push(second); await second.started
    expect(second.relayFailure).not.toHaveBeenCalled()
    expect(second.effects.pending('relay')).toBe(true)
    expect(second.store.db.prepare("SELECT COUNT(*) AS n FROM effect WHERE kind='relay'").get()?.n).toBe(1)
    expect(second.run(id)?.state).toBe('failed')
  })
  it('normal completion and parking a running workflow remain quiet', async () => {
    const complete = await start('return {finished:true};')
    await until(() => complete.h.run(complete.id)?.state === 'completed')
    expect(complete.h.relayFailure).not.toHaveBeenCalled()
    const parked = await start("await agent('wait',{label:'wait'});")
    await until(() => parked.h.receive.mock.calls.length)
    await parked.h.stop(); hosts.splice(hosts.indexOf(parked.h), 1)
    expect(parked.h.relayFailure).not.toHaveBeenCalled()
  })
  it('rolls back terminal bookkeeping if relay enqueue fails, preserving retriable failure visibility', async () => {
    const { h, id } = await start("await agent('one',{label:'one'}); throw new Error('after');")
    await until(() => h.receive.mock.calls.length)
    h.relayFailure.mockImplementation(() => { throw Error('cannot enqueue') })
    await h.report('one', 'ok')
    await until(() => h.board.all.workflow?.state === 'error')
    expect(h.run(id)?.state).toBe('running')
    expect(h.run(id)?.failureRelayQueued).toBeUndefined()
  })
})
