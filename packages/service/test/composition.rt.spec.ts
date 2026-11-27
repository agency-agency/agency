// The whole floor as factory-floor.service runs it: bin/agency-service, the default profile (the core's bundle and the
// floor's, no web bundle), under the real Cordis Loader,
// against a private 0.1.22 hc core (startTestCore), inside ~/.local/bin/runtime-test (assertPrivateRuntime), so the
// live cores, the live state dir and port 3082 are never touched. The control socket is the profile's default one,
// in the sandbox's own $XDG_RUNTIME_DIR.
//
// It proves the composition F17 wires: every required row active; hc followed; `say` on a fresh state dir becomes a
// candidate with no settings seeded (withOwner); a person's accept launches the testkit fake worker as an hc terminal
// through HcExecutor, the worker reports over the control socket with its launch token (as `agency report` does), the
// Ticket completes and the terminal goes; SIGTERM exits 0 and removes the socket; with no core the floor still serves
// and says so; a broken floor.jsonc exits 78.
import { type ChildProcess, spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ControlClient, type StatusResult } from '@factory-floor/control'
import { assertPrivateRuntime, type StartedTestCore, startTestCore } from '@factory-floor/hc-client/testing'
import { fakeWorkerPath } from '@factory-floor/testkit'

const repo = fileURLToPath(new URL('../../../', import.meta.url))
const WAIT_MS = 30_000
const READY = /agency: serving profile floor \((\d+) rows? active/

async function until<T>(label: string, probe: () => Promise<T | undefined> | T | undefined, ms = WAIT_MS): Promise<T> {
  const deadline = Date.now() + ms
  for (;;) {
    const value = await probe()
    if (value !== undefined) return value
    if (Date.now() > deadline) throw new Error(`no ${label} within ${ms} ms`)
    await new Promise(wake => setTimeout(wake, 100))
  }
}

/**
 * What `agency report <state> <summary>` does inside a worker's terminal (F15 owns the verb): `hello` with the terminal id
 * hc set and the launch token, then `report`. Plain JS on the floor's own node, so the worker needs no build.
 */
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

interface Floor { child: ChildProcess; stderr: () => string; exit: Promise<number | null>; ready: Promise<number> }

describe('the floor composed by its bundles on a private core', () => {
  let core: StartedTestCore
  let root: string
  const floors: Floor[] = []

  /** A fresh host: state, config and work dirs, floor.jsonc with the fake recipe, and the reporter as AGENCY_BIN. */
  function host(name: string, config?: string) {
    const dir = join(root, name)
    for (const sub of ['state', 'config', 'work', 'home', 'cwd']) mkdirSync(join(dir, sub), { recursive: true, mode: 0o700 })
    const reporter = join(dir, 'reporter.mjs')
    writeFileSync(reporter, `#!${process.execPath}\n${REPORTER}`)
    chmodSync(reporter, 0o755)
    writeFileSync(join(dir, 'config', 'floor.jsonc'), config ?? JSON.stringify({
      owner: { id: 'tom', name: 'Tom' },
      defaultRecipe: 'fake',
      cwd: join(dir, 'cwd'),
      passEnv: ['HOME', 'PATH'],
      executor: { watchSeconds: 2, resumeDelaySeconds: 0 },
      recipes: {
        fake: { harness: 'fake', argv: [process.execPath, fakeWorkerPath, '{brief}'], reportsStatus: true, maxWorkers: 2,
          env: { AGENCY_BIN: reporter, AGENCY_NODE: process.execPath, FAKE_WORKER_STEP_MS: '100' }, use_when: 'specs', caveat: 'does no work' },
      },
    }, null, 2))
    return dir
  }

  /** Runs bin/agency-service as the unit does: FACTORY_FLOOR_* only, plus the core it follows. */
  function serve(dir: string, env: Record<string, string> = {}): Floor {
    const child = spawn(join(repo, 'bin', 'agency-service'), [], {
      env: {
        PATH: process.env['PATH'] ?? '', HOME: join(dir, 'home'), XDG_RUNTIME_DIR: process.env['XDG_RUNTIME_DIR'] ?? '',
        FACTORY_FLOOR_STATE_DIR: join(dir, 'state'), FACTORY_FLOOR_CONFIG_DIR: join(dir, 'config'), FACTORY_FLOOR_WORK_DIR: join(dir, 'work'),
        FACTORY_FLOOR_HOST: '127.0.0.1', FACTORY_FLOOR_PORT: '0', HC_SOCKET: core.socket, ...env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    // The launcher writes its lines to stderr, the rows' Cordis logger to stdout: the journal gets both, and so does this.
    let err = ''
    const ready = new Promise<number>((done, fail) => {
      const take = (chunk: Buffer) => {
        err += chunk.toString()
        const matched = READY.exec(err)
        if (matched) done(Number(matched[1]))
      }
      child.stdout!.on('data', take)
      child.stderr!.on('data', take)
      child.on('exit', code => { fail(new Error(`the floor exited ${code} before it served:\n${err}`)) })
    })
    ready.catch(() => {})
    const exit = new Promise<number | null>(done => { child.on('exit', code => { done(code) }) })
    const floor = { child, stderr: () => err, exit, ready }
    floors.push(floor)
    return floor
  }

  beforeAll(async () => {
    assertPrivateRuntime()
    core = await startTestCore()
    root = mkdtempSync(join(core.root, 'floor-'))
  })

  afterAll(async () => {
    for (const floor of floors) if (floor.child.exitCode === null && floor.child.signalCode === null) floor.child.kill('SIGKILL')
    // FLOOR_RT_TRANSCRIPT=<file>: what each floor printed, for a receipt.
    const transcript = process.env['FLOOR_RT_TRANSCRIPT']
    if (transcript) writeFileSync(transcript, floors.map((floor, k) => `===== floor ${k + 1}\n${floor.stderr()}`).join('\n'))
    if (core) {
      const stopped = await core.stop()
      expect(stopped).toMatchObject({ killed: [], alive: [] })
    }
  })

  describe('one floor through bin/agency-service', () => {
    let dir: string
    let floor: Floor
    let control: ControlClient
    const socket = () => join(process.env['XDG_RUNTIME_DIR']!, 'agency-floor', 'floor.sock')

    beforeAll(async () => {
      dir = host('main')
      floor = serve(dir)
      await floor.ready
      control = await ControlClient.connect(socket())
      await control.call('hello', {})
    })

    it('activates every required row of both bundles, creates the named profile and follows the private core', async () => {
      const err = floor.stderr()
      expect(err).not.toMatch(/start_failed/)
      for (const id of ['commands', 'commands-socket', 'store', 'hc', 'orchestrator', 'control', 'brain', 'source-direct', 'workflow-engine', 'source-workflow']) {
        expect(err, id).not.toMatch(new RegExp(`warning: row ${id} `))
      }
      const manifest = join(dir, 'work', 'profiles', 'floor', 'package.json')
      expect(JSON.parse(readFileSync(manifest, 'utf8')).agency.profile.bundles).toEqual(['@agency/bundle-core', '@factory-floor/bundle-base'])
      expect(existsSync(join(dir, 'state', 'orchestrator.sqlite'))).toBe(true)
      const status = await until('hc connected', async () => {
        const answer = await control.call<StatusResult>('status')
        return answer.hc.connected ? answer : undefined
      })
      expect(status.hc).toMatchObject({ connected: true, version: '0.1.22' })
      expect(status.paused).toBe(false)
      // No web bundle by default: no panel listens, and status says so.
      expect(status.web.port).toBeNull()
    })

    it('makes `say hi` a candidate on a fresh state dir with no settings seeded', async () => {
      const said = await control.call<{ trigger: string; thread: string }>('say', { text: 'hi' })
      expect(said.trigger).toBeTruthy()
      const candidates = await until('the candidate', async () => {
        const list = await control.call<{ evalId: string; strength: string; triggers: { id: string; text: string }[] }[]>('eval.ls')
        return list.some(item => item.triggers.some(trigger => trigger.id === said.trigger)) ? list : undefined
      })
      const candidate = candidates.find(item => item.triggers.some(trigger => trigger.id === said.trigger))!
      expect(candidate.strength).toBe('explicit')
      expect(candidate.triggers[0]!.text).toBe('hi')
    })

    it('runs an accepted Ticket as an hc terminal on the private core until its worker reports, then removes it', async () => {
      const said = await control.call<{ trigger: string }>('say', { text: 'write the hello file' })
      const candidate = await until('the second candidate', async () => {
        const list = await control.call<{ evalId: string; triggers: { id: string }[] }[]>('eval.ls')
        return list.find(item => item.triggers.some(trigger => trigger.id === said.trigger))
      })
      const decision = await control.call<{ ticketId?: string }>('eval.decide', { evalId: candidate.evalId,
        outcome: { kind: 'accept', title: 'Write the hello file', scope: 'one file', reason: 'the owner asked', recipe: 'fake' } })
      const ticketId = decision.ticketId!
      expect(ticketId).toBeTruthy()

      type Shown = { ticket: { ended?: { outcome: string } }; binding?: { state: string; name: string; address?: string; recipe: string; core: string } }
      const running = await until('a running worker', async () => {
        const shown = await control.call<Shown>('ticket.show', { id: ticketId })
        return shown.binding?.state === 'running' || shown.ticket.ended ? shown : undefined
      })
      expect(running.ticket.ended, floor.stderr()).toBeUndefined()
      const binding = running.binding!
      expect(binding).toMatchObject({ recipe: 'fake' })
      expect(binding.name).toMatch(/^fl-[a-z0-9-]+-a1$/)

      // hc's own view of the terminal: the floor's labels and name, on this private core.
      const hc = core.connect()
      const terminal = await hc.call('terminal.get', { terminal: binding.address! }) as { name: string; labels: Record<string, string> }
      expect(terminal.name).toBe(binding.name)
      expect(terminal.labels).toMatchObject({ 'floor.ticket': ticketId, 'floor.recipe': 'fake', 'floor.worker': binding.name, 'floor.role': 'worker' })

      const ended = await until('the completed Ticket', async () => {
        const shown = await control.call<Shown>('ticket.show', { id: ticketId })
        return shown.ticket.ended ? shown : undefined
      })
      expect(ended.ticket.ended!.outcome, floor.stderr()).toBe('completed')
      await until('the removed terminal', async () => {
        const listed = await hc.call('terminal.list', { all: true })
        return listed.terminals.some(item => item.address === binding.address) ? undefined : true
      })
      hc.close()
    })

    it('exits 0 on SIGTERM and removes its control socket', async () => {
      control.close()
      floor.child.kill('SIGTERM')
      expect(await floor.exit).toBe(0)
      expect(existsSync(socket())).toBe(false)
    })
  })

  it('serves with no core and says it follows none', async () => {
    const dir = host('no-core')
    const path = join(dir, 'control.sock')
    const floor = serve(dir, { HC_SOCKET: join(dir, 'no-core.sock'), AGENCY_FLOOR_SOCKET: path })
    await floor.ready
    const control = await ControlClient.connect(path)
    const status = await control.call<StatusResult>('status')
    expect(status.hc.connected).toBe(false)
    control.close()
    floor.child.kill('SIGTERM')
    expect(await floor.exit).toBe(0)
  })

  it('exits 78 on a floor.jsonc that is not a floor config, which the unit does not restart', async () => {
    const dir = host('broken', '{ "owner": { "id": "tom" }, "recipes": {}, "defaultRecipe": "fake" }')
    const floor = serve(dir, { AGENCY_FLOOR_SOCKET: join(dir, 'control.sock') })
    expect(await floor.exit).toBe(78)
    expect(floor.stderr()).toMatch(/start_failed: .*recipes: At least one recipe/)
  })
})
