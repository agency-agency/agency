// Approvals on the whole floor (bin/agency-service) against a private 0.1.22 hc core, inside ~/.local/bin/runtime-test: a worker
// whose terminal stops at an approval-shaped prompt (OSC 7501 `blocked:kind=permission` and a numbered dialog on its screen) shows
// in `view needs-me` and `status` with what it asks; a person's `approval.answer` presses the keys through hc (terminal.keys),
// and the worker, reading them from its own terminal, continues and reports. A denial ends it differently. A worker role never
// answers: its socket refuses the method. The worker is a stand-in script, not Claude Code: what real Claude Code's dialog does
// with these keys is not proved here.
import { type ChildProcess, spawn } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ControlClient } from '@agency/rpc'
import { assertPrivateRuntime, type StartedTestCore, startTestCore } from '@factory-floor/hc-client/testing'

const repo = fileURLToPath(new URL('../../../', import.meta.url))
const WAIT_MS = 60_000
const READY = /agency: serving profile floor \((\d+) rows? active/
const ASKED = 'Bash: git push origin main'

async function until<T>(label: string, probe: () => Promise<T | undefined> | T | undefined, ms = WAIT_MS): Promise<T> {
  const deadline = Date.now() + ms
  for (;;) {
    const value = await probe()
    if (value !== undefined) return value
    if (Date.now() > deadline) throw new Error(`no ${label} within ${ms} ms`)
    await new Promise(wake => setTimeout(wake, 200))
  }
}

/** `agency report <state> <summary>` as a worker's terminal does it: `hello` with the terminal id and launch token, then `report`. */
const REPORTER = `import { connect } from 'node:net'
import { readFileSync } from 'node:fs'
const [verb, state, summary] = process.argv.slice(2)
if (verb !== 'report') { console.error('reporter: only report'); process.exit(2) }
const token = readFileSync(process.env.AGENCY_FLOOR_TOKEN_FILE, 'utf8').trim()
const socket = connect(process.env.AGENCY_FLOOR_SOCKET)
let buffer = ''
socket.on('data', chunk => {
  buffer += chunk
  for (let at = buffer.indexOf('\\n'); at >= 0; at = buffer.indexOf('\\n')) {
    const message = JSON.parse(buffer.slice(0, at)); buffer = buffer.slice(at + 1)
    if (message.error) { console.error('reporter:', JSON.stringify(message.error)); process.exit(1) }
    if (message.id === 2) { console.log('reporter: reported', JSON.stringify(message.result)); process.exit(0) }
  }
})
const send = (id, method, params) => socket.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\\n')
send(1, 'hello', { terminal: process.env.HC_TERMINAL_ID, token })
send(2, 'report', { state, summary })
`

/**
 * A worker that stops at a permission dialog: it reports `blocked:kind=permission` over OSC 7501, prints a numbered dialog and
 * reads raw keys from its terminal. `1` approves (Enter after it is ignored), Escape denies. It then reports and rests.
 */
const WORKER = `import { spawnSync } from 'node:child_process'
const osc = body => process.stdout.write('\\x1b]7501;' + body + '\\x1b\\\\')
const b64 = text => Buffer.from(text, 'utf8').toString('base64')
const report = (state, summary) => spawnSync(process.env.AGENCY_BIN, ['report', state, summary], { stdio: 'inherit' }).status === 0
process.stdin.setRawMode?.(true)
process.stdin.resume()
osc('state=working:app=approval-stand-in')
setTimeout(() => {
  process.stdout.write('Do you want to proceed?\\r\\n  1. Yes\\r\\n  2. Yes, and do not ask again\\r\\n  3. No\\r\\n${ASKED}\\r\\n')
  osc('state=blocked:kind=permission:msg=' + b64('${ASKED}'))
}, 300)
let decided = false
process.stdin.on('data', chunk => {
  const keys = chunk.toString('latin1')
  if (decided) return
  const approve = keys.includes('1')
  if (!approve && !keys.includes('\\x1b')) return
  decided = true
  osc('state=working')
  process.stdout.write(approve ? 'APPROVED\\r\\n' : 'DENIED\\r\\n')
  if (report(approve ? 'ready' : 'failed', approve ? 'approved: ran the command' : 'denied: did not run the command')) osc('state=done')
})
setInterval(() => {}, 1000)
`

type Report = { state: string; summary: string }
type Shown = { ticket: { ended?: { outcome: string }; assignments: { report?: Report }[] }; binding?: { name: string; address?: string; lastStatus?: string } }
type NeedsMe = { name: string; columns: string[]; rows: unknown[][] }
type Status = { needsMe: { id: string; why: string[]; ask?: { kind?: string; msg?: string } }[] }

describe('approvals on a private core', () => {
  let core: StartedTestCore
  let dir: string
  let child: ChildProcess
  let output = ''
  let control: ControlClient
  let workerSocket: string

  beforeAll(async () => {
    assertPrivateRuntime()
    core = await startTestCore()
    dir = join(mkdtempSync(join(core.root, 'approval-')), 'host')
    for (const sub of ['state', 'config', 'work', 'home', 'cwd']) mkdirSync(join(dir, sub), { recursive: true, mode: 0o700 })
    const reporter = join(dir, 'reporter.mjs')
    writeFileSync(reporter, `#!${process.execPath}\n${REPORTER}`)
    chmodSync(reporter, 0o755)
    const worker = join(dir, 'worker.mjs')
    writeFileSync(worker, WORKER)
    writeFileSync(join(dir, 'config', 'floor.jsonc'), JSON.stringify({
      owner: { id: 'tom', name: 'Tom' },
      defaultRecipe: 'asks',
      cwd: join(dir, 'cwd'),
      passEnv: ['HOME', 'PATH'],
      executor: { watchSeconds: 2, resumeDelaySeconds: 0 },
      recipes: { asks: { harness: 'claude', argv: [process.execPath, worker, '{brief}'], reportsStatus: true, env: { AGENCY_BIN: reporter },
        use_when: 'specs', caveat: 'stops at a permission prompt' } },
    }, null, 2))
    const socket = join(dir, 'control.sock')
    workerSocket = socket.replace(/\.sock$/, '.worker.sock')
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

  /** The owner's request, admitted by rule, whose worker has stopped at its prompt; returns the Ticket id. */
  async function blocked(text: string): Promise<string> {
    await control.call('say', { text, recipe: 'asks' })
    const ticket = await until(`the Ticket of "${text}"`, async () => (await control.call<{ id: string; title: string }[]>('ticket.ls')).find(item => item.title === text))
    await until('the blocked worker', async () => {
      const shown = await control.call<Shown>('ticket.show', { id: ticket.id })
      return shown.binding?.lastStatus === 'blocked' ? shown : undefined
    })
    return ticket.id
  }
  const show = (id: string) => control.call<Shown>('ticket.show', { id })

  it('shows the worker in needs-me with what it asks, takes a person\'s approval through hc, and the worker continues', async () => {
    const id = await blocked('push the branch')
    const view = await control.call<NeedsMe>('view', { name: 'needs-me' })
    const row = view.rows.find(item => item[view.columns.indexOf('id')] === id)
    expect(row, JSON.stringify(view)).toBeTruthy()
    expect(row![view.columns.indexOf('ask')]).toBe(ASKED)
    expect(String(row![view.columns.indexOf('why')])).toContain('blocked')
    const status = await control.call<Status>('status')
    expect(status.needsMe).toContainEqual(expect.objectContaining({ id, why: ['blocked'], ask: { kind: 'permission', msg: ASKED } }))

    const shown = await show(id)
    const name = shown.binding!.name
    // The screen is the dialog the worker printed: the person can read it before answering.
    expect((await control.call<{ text: string }>('worker.read', { worker: name })).text).toContain('Do you want to proceed?')

    const answered = await control.call<{ keys: string[]; asked: string }>('approval.answer', { worker: name, decision: 'approve' })
    expect(answered).toMatchObject({ keys: ['1', 'enter'], asked: ASKED })
    const done = await until('the approved worker\'s ready report', async () => {
      const now = await show(id)
      return now.ticket.assignments.at(-1)?.report?.state === 'ready' ? now : undefined
    })
    expect(done.ticket.assignments.at(-1)!.report!.summary, output).toBe('approved: ran the command')
    // Answered: no longer waiting on a permission, so it is not in needs-me for that.
    expect((await control.call<Status>('status')).needsMe.filter(item => item.id === id && item.ask)).toEqual([])
    // A second answer finds nothing to answer (the ended worker's terminal may already be removed).
    await expect(control.call('approval.answer', { worker: name, decision: 'approve' })).rejects.toMatchObject({ kind: expect.stringMatching(/conflict|not_found/) })
  })

  it('takes a denial through hc too, and a worker role cannot answer at all', async () => {
    const id = await blocked('delete the branch')
    const name = (await show(id)).binding!.name
    const asWorker = await ControlClient.connect(workerSocket)
    await expect(asWorker.call('approval.answer', { worker: name, decision: 'approve' })).rejects.toMatchObject({ kind: expect.stringMatching(/forbidden|unauthenticated|not_found/) })
    asWorker.close()
    // Refused: the worker is still blocked, nothing was pressed.
    expect((await show(id)).binding!.lastStatus).toBe('blocked')
    expect(await control.call('approval.answer', { worker: name, decision: 'deny' })).toMatchObject({ keys: ['esc'] })
    const done = await until('the denied worker\'s failed report', async () => {
      const now = await show(id)
      return now.ticket.assignments.at(-1)?.report?.state === 'failed' ? now : undefined
    })
    expect(done.ticket.assignments.at(-1)!.report!.summary, output).toBe('denied: did not run the command')
  })
})
