// Step recipes (F33) on the whole floor as factory-floor.service runs it (bin/agency-service, both bundles, the real
// Cordis Loader) against a private 0.1.22 hc core (startTestCore), inside ~/.local/bin/runtime-test (assertPrivateRuntime);
// the control socket is a file of this test's own directory. The steps are real promoted files, <protocol>/steps/<name>.
//
// It proves what FakeHc cannot: hc's terminal.read of a finished terminal gives the step's output (a line longer than the
// terminal is wide comes back whole), so a step that exits 0 ends its Ticket `ready` with its output tail; a step that
// exits 3 leaves its Ticket open with a `failed` report and the tail; and a workflow node routed to a step recipe gets the
// tail as its answer, parsed as JSON under the call's schema, with no Eval and no brief.
import { type ChildProcess, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ControlClient } from '@factory-floor/control'
import { assertPrivateRuntime, type StartedTestCore, startTestCore } from '@factory-floor/hc-client/testing'

const repo = fileURLToPath(new URL('../../../', import.meta.url))
const WAIT_MS = 60_000
const READY = /agency: serving profile floor \((\d+) rows? active/
/** The step that answers JSON prints one line this long, wider than the terminal. */
const PAD = 300

async function until<T>(label: string, probe: () => Promise<T | undefined> | T | undefined, ms = WAIT_MS): Promise<T> {
  const deadline = Date.now() + ms
  for (;;) {
    const value = await probe()
    if (value !== undefined) return value
    if (Date.now() > deadline) throw new Error(`no ${label} within ${ms} ms`)
    await new Promise(wake => setTimeout(wake, 200))
  }
}

/** A promoted step `<dir>/<protocol>/steps/<name>` with this shell body. */
function step(dir: string, protocol: string, name: string, body: string): string {
  const steps = join(dir, protocol, 'steps')
  mkdirSync(steps, { recursive: true })
  const program = join(steps, name)
  writeFileSync(program, `#!/bin/sh\n# ${protocol}/steps/${name}: an F33 spec step\n${body}\n`)
  chmodSync(program, 0o755)
  return program
}

type Report = { state: string; summary: string }
type Shown = {
  ticket: { ended?: { outcome: string }; assignments: { report?: Report }[] }
  binding?: { state: string; name: string; address?: string; recipe: string; frozen: { argv: string[] }; step?: { program: string; sha256: string };
    ended?: { verdict: string; exitCode?: number }; removedAt?: string }
}

describe('step recipes on a private core', () => {
  let core: StartedTestCore
  let root: string
  let dir: string
  let child: ChildProcess
  let output = ''
  let control: ControlClient
  const programs: Record<string, string> = {}

  beforeAll(async () => {
    assertPrivateRuntime()
    core = await startTestCore()
    root = mkdtempSync(join(core.root, 'step-'))
    dir = join(root, 'host')
    for (const sub of ['state', 'config', 'work', 'home', 'cwd', 'protocols']) mkdirSync(join(dir, sub), { recursive: true, mode: 0o700 })
    const protocols = join(dir, 'protocols')
    programs.hello = step(protocols, 'demo', 'hello', 'echo "hello from $0"\necho "first argument: $1"\necho "line three"\necho "line four"\nexit 0')
    programs.fail = step(protocols, 'demo', 'fail', 'echo "checking"\necho "unlinked: 2" >&2\nexit 3')
    programs.answer = step(protocols, 'demo', 'answer', `printf '{"ok":true,"pad":"%s"}\\n' '${'x'.repeat(PAD)}'`)
    const recipe = (program: string, extra: object = {}) => ({ harness: 'shell', step: true, argv: [program], reportsStatus: false, maxWorkers: 2,
      use_when: 'specs', caveat: 'a spec step', ...extra })
    writeFileSync(join(dir, 'config', 'floor.jsonc'), JSON.stringify({
      owner: { id: 'tom', name: 'Tom' },
      defaultRecipe: 'hello',
      cwd: join(dir, 'cwd'),
      passEnv: ['HOME', 'PATH'],
      executor: { watchSeconds: 2, resumeDelaySeconds: 0 },
      recipes: {
        hello: recipe(programs.hello, { argv: [programs.hello, 'argA'], tailLines: 3 }),
        fail: recipe(programs.fail),
        answer: recipe(programs.answer),
      },
    }, null, 2))
    writeFileSync(join(dir, 'f33-steps.workflow.js'), [
      `export const meta = { name: 'f33-steps', description: 'Two step nodes: one answers text, one JSON', phases: [{ title: 'steps' }] }`,
      `phase('steps')`,
      `const text = await agent('Run the hello step.', { label: 'hello', recipe: 'hello' })`,
      `const answer = await agent('Run the answer step.', { label: 'answer', recipe: 'answer',`,
      `  schema: { type: 'object', required: ['ok', 'pad'], properties: { ok: { type: 'boolean' }, pad: { type: 'string' } } } })`,
      `log('f33 hello=' + JSON.stringify(text) + ' answer.ok=' + JSON.stringify(answer && answer.ok))`,
      `return { text, answer }`,
    ].join('\n'))
    const socket = join(dir, 'control.sock')
    child = spawn(join(repo, 'bin', 'agency-service'), [], {
      env: {
        PATH: process.env['PATH'] ?? '', HOME: join(dir, 'home'), XDG_RUNTIME_DIR: process.env['XDG_RUNTIME_DIR'] ?? '',
        FACTORY_FLOOR_STATE_DIR: join(dir, 'state'), FACTORY_FLOOR_CONFIG_DIR: join(dir, 'config'), FACTORY_FLOOR_WORK_DIR: join(dir, 'work'),
        FACTORY_FLOOR_HOST: '127.0.0.1', FACTORY_FLOOR_PORT: '0', HC_SOCKET: core.socket, AGENCY_FLOOR_SOCKET: socket,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    await new Promise<void>((done, fail) => {
      const take = (chunk: Buffer) => { output += chunk.toString(); if (READY.test(output)) done() }
      child.stdout!.on('data', take)
      child.stderr!.on('data', take)
      child.on('exit', code => { fail(new Error(`the floor exited ${code} before it served:\n${output}`)) })
    })
    control = await ControlClient.connect(socket)
    await control.call('hello', {})
    await until('hc connected', async () => ((await control.call<{ hc: { connected: boolean } }>('status')).hc.connected ? true : undefined))
  })

  afterAll(async () => {
    control?.close()
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = new Promise(done => { child.on('exit', done) })
      child.kill('SIGTERM')
      await exited
    }
    const transcript = process.env['FLOOR_RT_TRANSCRIPT']
    if (transcript) writeFileSync(transcript, output)
    if (core) expect(await core.stop()).toMatchObject({ killed: [], alive: [] })
  })

  /** A person's request accepted under `recipe`; returns its Ticket id. */
  async function accepted(text: string, recipe: string): Promise<string> {
    const said = await control.call<{ trigger: string }>('say', { text })
    const candidate = await until(`the candidate for "${text}"`, async () => {
      const list = await control.call<{ evalId: string; triggers: { id: string }[] }[]>('eval.ls')
      return list.find(item => item.triggers.some(trigger => trigger.id === said.trigger))
    })
    const decision = await control.call<{ ticketId?: string }>('eval.decide', { evalId: candidate.evalId,
      outcome: { kind: 'accept', title: text, scope: 'run one step', reason: 'the owner asked', recipe } })
    expect(decision.ticketId).toBeTruthy()
    return decision.ticketId!
  }
  const show = (id: string) => control.call<Shown>('ticket.show', { id })
  const lastReport = (shown: Shown) => shown.ticket.assignments.at(-1)?.report

  it('ends a step that exits 0 ready with its output tail, runs its exact argv, records its sha256 and removes the terminal', async () => {
    const id = await accepted('run the hello step', 'hello')
    const done = await until('the completed hello Ticket', async () => { const shown = await show(id); return shown.ticket.ended ? shown : undefined })
    expect(done.ticket.ended!.outcome, output).toBe('completed')
    // tailLines 3: the last three of the four lines, as hc read them from the finished terminal.
    expect(lastReport(done)).toMatchObject({ state: 'ready', summary: 'first argument: argA\nline three\nline four' })
    const binding = done.binding!
    expect(binding.frozen.argv).toEqual([programs.hello, 'argA'])
    expect(binding.step).toEqual({ program: programs.hello, sha256: createHash('sha256').update(readFileSync(programs.hello!)).digest('hex') })
    expect(binding.ended).toMatchObject({ verdict: 'completed', exitCode: 0 })
    const hc = core.connect()
    await until('the removed hello terminal', async () => {
      const listed = await hc.call('terminal.list', { all: true })
      return listed.terminals.some(item => item.address === binding.address) ? undefined : true
    })
    hc.close()
  })

  it('leaves the Ticket of a step that exits 3 open, with a failed report carrying the tail', async () => {
    const id = await accepted('run the failing step', 'fail')
    const failed = await until('the failed report', async () => {
      const shown = await show(id)
      return lastReport(shown)?.state === 'failed' ? shown : undefined
    })
    expect(failed.ticket.ended).toBeUndefined()
    expect(lastReport(failed)!.summary).toMatch(/^Step demo\/steps\/fail \(worker fl-[a-z0-9-]+-a1\) exited 3\.\nchecking\nunlinked: 2$/)
    expect(failed.binding!.ended).toMatchObject({ verdict: 'task-failed', exitCode: 3 })
  })

  it('answers a workflow node routed to a step with its tail, as JSON under the call\'s schema, with no candidate', async () => {
    const started = await control.call<{ run_id: string }>('workflow.start', { script: join(dir, 'f33-steps.workflow.js'), cwd: join(dir, 'cwd') })
    expect(started.run_id).toBeTruthy()
    type Run = { state: string; error?: string; nodes: { label?: string; state: string; ticket_id?: string }[] }
    let candidates = 0
    const run = await until('the end of the step run', async () => {
      const evals = await control.call<{ triggers: { source: string }[] }[]>('eval.ls')
      candidates += evals.filter(item => item.triggers.some(trigger => trigger.source === 'workflow')).length
      const { runs } = await control.call<{ runs: Run | Run[] }>('workflow.status', { run: started.run_id })
      const found = Array.isArray(runs) ? runs[0] : runs
      return found && found.state !== 'running' ? found : undefined
    })
    expect(run.state, `${JSON.stringify(run)}\n${output}`).toBe('completed')
    expect(candidates).toBe(0)
    expect(run.nodes.map(node => [node.label, node.state])).toEqual([['hello', 'done'], ['answer', 'done']])
    for (const node of run.nodes) {
      const shown = await show(node.ticket_id!)
      expect(shown.ticket.ended?.outcome).toBe('completed')
      expect(shown.binding!.step!.program).toBe(node.label === 'hello' ? programs.hello : programs.answer)
    }
    const trace = await control.call<{ lines: { type: string; result?: unknown }[] }>('workflow.trace', { run: started.run_id })
    const results = trace.lines.filter(line => line.type === 'result').map(line => line.result)
    expect(results).toContainEqual('first argument: argA\nline three\nline four')
    // One line of 300+ characters on a terminal 120 or 200 wide: hc's read gave it back whole, so it parsed.
    expect(results).toContainEqual({ ok: true, pad: 'x'.repeat(PAD) })
  })
})
