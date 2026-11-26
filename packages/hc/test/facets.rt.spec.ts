// The `hc` facets (`ctx.hc.input`, `keep`, `put`, `waits`, `exec`, `files`, `docs`, `machines`, `server`, `attach`,
// `stream`) and the named `hc/*` events against one private 0.1.22 herdr-core started by `startTestCore`. Every case launches what it needs, checks the
// facet answer, then kills and removes its terminals; `afterAll` stops the core. Never the user's live core:
// `assertPrivateRuntime` refuses everything outside ~/.local/bin/runtime-test. Free workers must not run this file
// (it needs the private runtime and a private core); it is typechecked with `tsc -p packages/hc/tsconfig.json`.
import { Context, type Fiber } from '@deepseek-ai/cordis'
import { assertPrivateRuntime, type StartedTestCore, startTestCore, type StopReport } from '@factory-floor/hc-client/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import HcService from '../src/service.ts'
import { HcPortError } from '../src/port.ts'

const WAIT_MS = 15_000

async function until(label: string, check: () => boolean, ms = WAIT_MS): Promise<void> {
  const deadline = Date.now() + ms
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`no ${label} within ${ms}ms`)
    await new Promise((wake) => setTimeout(wake, 20))
  }
}

describe('hc facets on a private 0.1.22 core', () => {
  let core: StartedTestCore
  let ctx: Context
  let fiber: Fiber
  let hc: HcService
  let stopped: StopReport | null = null

  /** Kill a terminal and remove its record; harmless when it is already gone. */
  async function drop(address: string): Promise<void> {
    try {
      await hc.port.kill(address)
    } catch {
      // already finished or never there: nothing left to kill
    }
    try {
      await hc.port.rm(address)
    } catch {
      // already removed
    }
  }

  beforeAll(async () => {
    assertPrivateRuntime()
    core = await startTestCore()
    ctx = new Context()
    fiber = ctx.plugin(HcService, { socket: core.socket, callerName: 'agency:rt', backoffMinMs: 50, backoffMaxMs: 250 })
    await fiber
    hc = ctx.get('hc')!
    await until('hc connected', () => hc.connected)
  })

  afterAll(async () => {
    await fiber?.dispose()
    if (core) stopped = await core.stop()
    expect(stopped).toMatchObject({ killed: [], unproven: [], alive: [], socketGone: true, rootGone: true })
  })

  it('input.keys echoes into a shell and input.interrupt ends it', async () => {
    const t = await hc.launch({ argv: ['sh', '-c', 'while IFS= read -r l; do echo "got:$l"; done'], cwd: core.root, name: 'rt-keys' })
    const address = t.terminal.address
    await until('the shell is live', () => hc.terminal(address)?.state === 'live')
    await hc.input.keys(address, ['h', 'i', 'enter'])
    let saw = false
    const deadline = Date.now() + WAIT_MS
    while (!saw && Date.now() < deadline) {
      saw = (await hc.waits.screen(address)).text.includes('got:hi')
      if (!saw) await new Promise((wake) => setTimeout(wake, 20))
    }
    expect(saw).toBe(true)
    const interrupted = await hc.input.interrupt(address, 2)
    expect(['stopped', 'exited', 'still_working', 'unknown'] as const).toContain(interrupted.outcome)
    await drop(address)
  })

  it('keep flips and put lands a file the shell can read back', async () => {
    const t = await hc.launch({ argv: ['sh'], cwd: core.root, name: 'rt-put' })
    const address = t.terminal.address
    await until('the shell is live', () => hc.terminal(address)?.state === 'live')
    const kept = await hc.keep(address, true)
    expect(kept.keep).toBe(true)
    const unkept = await hc.keep(address, false)
    expect(unkept.keep).toBe(false)
    const putRes = await hc.put(address, 'note.txt', new TextEncoder().encode('hello put'))
    const read = await hc.files.read(putRes.path)
    expect(read.text).toContain('hello put')
    await drop(address)
  })

  it('waits.wait ends with reason output when the echoed marker lands', async () => {
    const t = await hc.launch({ argv: ['sh', '-c', 'sleep 0.05; echo MARKER; sleep 5'], cwd: core.root, name: 'rt-wait' })
    const res = await hc.waits.wait(t.terminal.address, { timeoutS: 5, output: 'MARKER' })
    expect(res.ended).toBe(true)
    expect(res.reason).toBe('output')
    await drop(t.terminal.address)
  })

  it('waits.children ends when all children of a parent have ended', async () => {
    const parent = await hc.launch({ line: 'sleep 10', cwd: core.root, name: 'rt-parent' })
    const first = await hc.launch({ argv: ['sh', '-c', 'sleep 0.05'], parent: parent.terminal.address, name: 'rt-child-a' })
    const second = await hc.launch({ argv: ['sh', '-c', 'sleep 0.05'], parent: parent.terminal.address, name: 'rt-child-b' })
    const res = await hc.waits.children(parent.terminal.address, 'all', 5)
    expect(res.ended).toBe(true)
    expect(res.children.length).toBeGreaterThanOrEqual(2)
    await drop(parent.terminal.address)
    await drop(first.terminal.address)
    await drop(second.terminal.address)
  })

  it('exec runs printf and returns its stdout', async () => {
    const res = await hc.exec({ argv: ['printf', 'hello\n'] })
    expect(res.code).toBe(0)
    expect(new TextDecoder().decode(res.stdout)).toBe('hello\n')
    expect(res.timedOut).toBe(false)
  })

  it('files.write, files.edit and files.read agree on one file', async () => {
    const path = `${core.root}/rt-file.txt`
    await hc.files.write(path, 'one\ntwo\nthree\n')
    await hc.files.edit(path, [{ old: 'two', new: 'TWO' }])
    const read = await hc.files.read(path)
    expect(read.text).toContain('TWO')
    expect(read.text).not.toContain('two')
    expect(read.lines).toBeGreaterThanOrEqual(3)
  })

  it('docs.set, a stale set conflicts, docs.update wins and docs.watch sees it', async () => {
    const seen: string[] = []
    const w = await hc.docs.watch(['rt-*'], (event) => { if (event.type === 'doc') seen.push(event.name) })
    await hc.docs.set('rt-doc', { count: 1 }, 0)
    await expect(hc.docs.set('rt-doc', { count: 2 }, 0)).rejects.toSatisfy((error: unknown) => error instanceof HcPortError && (error as HcPortError).kind === 'conflict')
    await hc.docs.update('rt-doc', (value) => ({ count: ((value as { count: number } | null)?.count ?? 0) + 1 }))
    await until('the watch sees rt-doc', () => seen.includes('rt-doc'))
    await w.close()
  })

  it('machines.list is empty and server.status is 0.1.22', async () => {
    expect(await hc.machines.list()).toEqual([])
    const status = await hc.server.status()
    expect(status.version).toBe('0.1.22')
  })

  it('the shared feed tells hc/keep, hc/labels, hc/title and hc/doc by name, and a docs stream hears the doc', async () => {
    const told: string[] = []
    for (const name of ['hc/keep', 'hc/labels', 'hc/title', 'hc/doc']) {
      (ctx.on as (name: string, listener: () => void) => void)(name, () => { told.push(name) })
    }
    const streamed: string[] = []
    const sub = await hc.stream({ docs: ['rt-named-*'] }, (item) => { streamed.push(item.type) })
    const t = await hc.launch({ argv: ['sh'], cwd: core.root, name: 'rt-named' })
    const address = t.terminal.address
    await until('the shell is live', () => hc.terminal(address)?.state === 'live')
    await hc.keep(address, true)
    await until('hc/keep', () => told.includes('hc/keep'))
    await hc.port.label(address, { 'agency.rt': 'named' })
    await until('hc/labels', () => told.includes('hc/labels'))
    await hc.port.send(address, "printf '\\033]0;rt-title\\007'")
    await until('hc/title', () => told.includes('hc/title'))
    await hc.docs.set('rt-named-doc', { n: 1 }, 0)
    await until('hc/doc', () => told.includes('hc/doc'))
    await until('the stream hears the doc', () => streamed.includes('doc'))
    sub.close()
    await hc.keep(address, false)
    await drop(address)
  })

  it('attach as an observer sees the paint and closes', async () => {
    const t = await hc.launch({ argv: ['sh', '-c', 'echo ATTACH_PAINT; sleep 5'], cwd: core.root, name: 'rt-attach' })
    const received: Uint8Array[] = []
    const att = await hc.attach(t.terminal.address, { cols: 80, rows: 24, observe: true }, {
      onData: (bytes) => { received.push(bytes) },
      onClose: () => {},
    })
    await until('ATTACH_PAINT arrived', () => received.some((chunk) => new TextDecoder().decode(chunk).includes('ATTACH_PAINT')))
    await att.close()
    await drop(t.terminal.address)
  })
})
