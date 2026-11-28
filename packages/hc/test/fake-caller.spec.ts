// FakeHcCaller against every facet H01..H08: input, lifecycle, waits, exec, files, docs, machines, server, launch.
import { describe, expect, it } from 'vitest'
import { HcReplyError } from '@factory-floor/hc-client'
import type { ExecResult, MachineView, Terminal } from '@factory-floor/hc-client'
import type { HcDocWatchEvent } from '../src/facets/docs.ts'
import { FakeHcCaller } from '../src/fake-caller.ts'
import { createHcDocs } from '../src/facets/docs.ts'
import { createHcExec } from '../src/facets/exec.ts'
import { createHcFiles } from '../src/facets/files.ts'
import { createHcInput } from '../src/facets/input.ts'
import { createHcLaunch } from '../src/facets/launch.ts'
import { createHcLifecycle } from '../src/facets/lifecycle.ts'
import { createHcMachines, createHcServer } from '../src/facets/fleet.ts'
import { createHcWaits } from '../src/facets/wait.ts'

const execOk: ExecResult = {
  code: 0,
  ms: 3,
  signal: null,
  stderr: '',
  stdout: Buffer.from('hi\n').toString('base64'),
  timed_out: false,
  truncated: false,
}

function logged(caller: FakeHcCaller, method: string): boolean {
  return caller.log.some((entry) => entry.method === method)
}

describe('FakeHcCaller', () => {
  it('says hello like a core', async () => {
    const caller = new FakeHcCaller()
    const hello = await caller.hello()
    expect(hello).toMatchObject({ version: '0.1.22', core: { id: 'fake-core', name: 'fake-core' } })
    expect(Array.isArray(hello.methods) && hello.methods.length > 0).toBe(true)
  })

  it('docs: get unwritten, set, conflict on stale version, update retries', async () => {
    const caller = new FakeHcCaller()
    const docs = createHcDocs(caller)
    expect(await docs.get('notes')).toEqual({ value: null, version: 0 })
    expect(await docs.set('notes', { text: 'a' }, 0)).toEqual({ version: 1 })
    expect(await docs.get('notes')).toEqual({ value: { text: 'a' }, version: 1 })
    await expect(docs.set('notes', { text: 'stale' }, 0)).rejects.toMatchObject({ kind: 'conflict' })

    let bumped = false
    const result = await docs.update('notes', async (value) => {
      if (!bumped) {
        bumped = true
        await caller.call('doc.set', { name: 'notes', value: { text: 'other' }, version: 1 })
      }
      return { ...(value as Record<string, unknown>), text: 'b' }
    })
    expect(result).toEqual({ version: 3 })
    expect(await docs.get('notes')).toEqual({ value: { text: 'b' }, version: 3 })
    await expect(docs.set('notes', { text: 'stale' }, 0)).rejects.toMatchObject({
      kind: 'conflict',
      message: 'version conflict: have 3, got 0',
    } as HcReplyError)
  })

  it('docs: watch delivers doc events through events.subscribe', async () => {
    const caller = new FakeHcCaller()
    const docs = createHcDocs(caller)
    const events: HcDocWatchEvent[] = []
    const watch = await docs.watch(['notes'], (event) => events.push(event))
    await docs.set('notes', { text: 'a' }, 0)
    expect(events[0]).toMatchObject({ type: 'doc', name: 'notes', version: 1 })
    await watch.close()
  })

  it('files: read, write, not_found and edit_failed through createHcFiles', async () => {
    const caller = new FakeHcCaller()
    const files = createHcFiles(caller)
    caller.setFile('notes.txt', 'line one\nline two\nline three\n')
    expect(await files.read('notes.txt')).toEqual({ text: 'line one\nline two\nline three', first: 1, last: 3, lines: 3 })
    expect(await files.read('notes.txt', { offset: 2, limit: 1 })).toEqual({ text: 'line two', first: 2, last: 2, lines: 3 })
    caller.setFile('empty.txt', '')
    expect(await files.read('empty.txt')).toEqual({ text: '', first: 1, last: 0, lines: 0 })
    await expect(files.read('missing.txt')).rejects.toMatchObject({ kind: 'not_found' })

    expect(await files.write('notes.txt', 'replaced\n')).toEqual({ bytes: 9, path: 'notes.txt' })
    expect(caller.getFile('notes.txt')).toEqual(new TextEncoder().encode('replaced\n'))
    expect(await files.read('notes.txt')).toMatchObject({ text: 'replaced', lines: 1 })

    caller.setFile('edit.txt', 'one\ntwo\none\n')
    await expect(files.edit('edit.txt', [{ old: 'one', new: '1' }])).rejects.toMatchObject({ kind: 'edit_failed' })
    await expect(files.edit('gone.txt', [{ old: 'x', new: 'y' }])).rejects.toMatchObject({ kind: 'not_found' })
    caller.setFile('edit.txt', 'one\ntwo\n')
    expect(await files.edit('edit.txt', [{ old: 'one', new: '1' }])).toEqual({ bytes: 6, path: 'edit.txt' })
    expect(caller.getFile('edit.txt')).toEqual(new TextEncoder().encode('1\ntwo\n'))
  })

  it('exec: configured handlers match, anything else is spawn_failed', async () => {
    const caller = new FakeHcCaller()
    const exec = createHcExec(caller)
    caller.setExec('echo hi', execOk)
    const result = await exec({ line: 'echo hi' })
    expect(result.stdout).toEqual(new Uint8Array(Buffer.from('hi\n')))
    expect(result.code).toBe(0)

    caller.setExec(
      (params) => Array.isArray(params.argv) && params.argv[0] === 'true',
      () => ({ ...execOk, code: 0, stdout: '' }),
    )
    expect((await exec({ argv: ['true'] })).code).toBe(0)
    await expect(exec({ line: 'nope' })).rejects.toMatchObject({ kind: 'spawn_failed' })
    expect(logged(caller, 'machine.exec')).toBe(true)
  })

  it('machines: list and connect through createHcMachines', async () => {
    const caller = new FakeHcCaller()
    caller.setMachines([
      { host: 'h1', id: 'm1', name: 'one', state: 'pending', target: 'ssh://h1', version: '0.1.22' },
      { host: 'h2', id: 'm2', name: 'two', state: 'connected', target: 'ssh://h2', version: '0.1.22' },
    ])
    const machines = createHcMachines(caller)
    const listed = await machines.list()
    expect(listed).toEqual([
      { id: 'm1', name: 'one', connected: false, why: 'pending' },
      { id: 'm2', name: 'two', connected: true, why: null },
    ])
    const connected = await machines.connect('one')
    expect(connected).toMatchObject({ id: 'm1', name: 'one', connected: true, why: null })
    await expect(machines.connect('nope')).rejects.toMatchObject({ kind: 'machine_unknown' })
  })

  it('server: status and discover through createHcServer, server.stop is unavailable', async () => {
    const caller = new FakeHcCaller()
    const server = createHcServer(caller)
    const status = await server.status()
    expect(status).toMatchObject({ version: '0.1.22', core: { id: 'fake-core', name: 'fake-core' }, live: 0, finished: 0, holders: [] })
    expect(typeof status.pid).toBe('number')
    expect(typeof status.uptime_ms).toBe('number')
    const schema = await server.discover()
    expect(typeof schema).toBe('object')
    const methodNames = (schema as { methods: unknown[] }).methods.map((m) => (m as { name: unknown }).name)
    expect(methodNames).toContain('terminal.run')
    expect(methodNames).toContain('doc.set')
    await expect(caller.call('server.stop', {})).rejects.toMatchObject({
      kind: 'unavailable',
      message: 'server.stop is unavailable',
    } as HcReplyError)
    await expect(caller.call('machine.add', { name: 'm1' })).rejects.toMatchObject({ kind: 'unavailable' })
  })

  it('input: keys and interrupt through createHcInput, recorded in the log', async () => {
    const caller = new FakeHcCaller()
    const input = createHcInput(caller)
    const reported = caller.addTerminal({ address: 't1', name: 'one', state: 'live', turn: 3, reported: true })
    expect(await input.keys('t1', ['Enter'])).toEqual({ turn: 3 })
    expect(await input.interrupt('t1')).toEqual({ key: 'esc', outcome: 'stopped' })
    expect(await input.interrupt(reported.address)).toEqual({ key: 'esc', outcome: 'stopped' })

    const plain = caller.addTerminal({ address: 't2', state: 'live' })
    expect(await input.interrupt(plain.address)).toEqual({ key: 'ctrl+c', outcome: 'stopped' })

    caller.addTerminal({ address: 't3', state: 'finished' })
    await expect(input.keys('t3', ['x'])).rejects.toMatchObject({ kind: 'finished' })
    await expect(input.keys('t9', ['x'])).rejects.toMatchObject({ kind: 'not_found' })
    await expect(input.keys('t1', [])).rejects.toMatchObject({ kind: 'invalid_params' })

    expect(logged(caller, 'terminal.keys')).toBe(true)
    expect(logged(caller, 'terminal.interrupt')).toBe(true)
  })

  it('lifecycle: keep and put through createHcLifecycle, recorded in the log', async () => {
    const caller = new FakeHcCaller()
    const lifecycle = createHcLifecycle(caller)
    const terminal = caller.addTerminal({ address: 't1' })
    expect((await lifecycle.keep('t1', true)).keep).toBe(true)
    expect((await lifecycle.put('t1', 'note.txt', new TextEncoder().encode('hello')))).toEqual({ bytes: 5, path: '/tmp/t1/note.txt' })
    expect(terminal.keep).toBe(true)

    await expect(lifecycle.keep('nope', true)).rejects.toMatchObject({ kind: 'not_found' })
    await expect(lifecycle.put('nope', 'x', new Uint8Array(0))).rejects.toMatchObject({ kind: 'not_found' })
    expect(logged(caller, 'terminal.keep')).toBe(true)
    expect(logged(caller, 'terminal.put')).toBe(true)
  })

  it('waits: wait, children and screen through createHcWaits', async () => {
    const caller = new FakeHcCaller()
    const waits = createHcWaits(caller)
    const record = caller.addTerminal({ address: 't1', state: 'live', turn: 2 })
    caller.setScreen('t1', 'first line\nsecond line')
    // the record's `screen` is hc's word for how exact a read is, never the text
    expect(record.screen).toBe('exact')
    const result = await waits.wait('t1')
    expect(result).toMatchObject({ terminal: 't1', ended: true, turn: 2, children: [], from: null, reason: 'exit' })
    const kids = await waits.children(undefined, 'any')
    expect(kids).toMatchObject({ ended: true, children: [], from: null })
    expect(await waits.screen('t1')).toEqual({ text: 'first line\nsecond line', complete: true, how: 'history' })
    await expect(caller.call('terminal.wait', {})).rejects.toMatchObject({ kind: 'needs_target' })
  })

  it('launch: terminal.run through createHcLaunch, with name validation and wait output', async () => {
    const caller = new FakeHcCaller()
    const launch = createHcLaunch(caller)
    const result = await launch({ argv: ['sh'], cwd: '/tmp', name: 'one', wait: true })
    expect(result.terminal).toMatchObject({ address: 't1', name: 'one', state: 'live', turn: 0 })
    expect(result.output).toBe('')
    expect(result.wait).toMatchObject({ ended: true, terminal: 't1' })
    const again = await launch({ argv: ['sh'], cwd: '/tmp' })
    expect(again.terminal.address).toBe('t2')
    await expect(launch({ argv: ['sh'], name: 'Bad!' })).rejects.toMatchObject({ kind: 'invalid_params' })
    await expect(launch({ argv: [], name: 'ok' })).rejects.toMatchObject({ kind: 'invalid_params' })
    caller.addTerminal({ address: 't9', name: 'taken', state: 'live' })
    await expect(launch({ argv: ['sh'], name: 'taken' })).rejects.toMatchObject({ kind: 'name_taken' })
    expect(logged(caller, 'terminal.run')).toBe(true)
  })

  it('open: events.subscribe opens a channel; anything else is unavailable', async () => {
    const caller = new FakeHcCaller()
    const handlers = { onData: () => {}, onClose: () => {} }
    const opened = await caller.open('events.subscribe', { docs: ['notes'] }, handlers)
    expect(opened.result).toMatchObject({ seq: 0, terminals: [] })
    expect(typeof opened.channel.id).toBe('number')
    expect(typeof opened.channel.close).toBe('function')
    await expect(caller.open('terminal.attach', { terminal: 't1', cols: 80, rows: 24 }, handlers)).rejects.toMatchObject({
      kind: 'unavailable',
    } as HcReplyError)
  })

  it('call: every call appends { method, params } to the log', async () => {
    const caller = new FakeHcCaller()
    await caller.call('doc.get', { name: 'notes' })
    await caller.call('server.status', {})
    expect(caller.log).toContainEqual({ method: 'doc.get', params: { name: 'notes' } })
    expect(caller.log).toContainEqual({ method: 'server.status', params: {} })
    await expect(caller.call('terminal.send', { terminal: 't1', text: 'hi' })).rejects.toMatchObject({ kind: 'unavailable' })
  })
})
