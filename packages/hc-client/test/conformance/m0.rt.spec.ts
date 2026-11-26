// Derived from herdrdev/herdr-core@v0.1.22 (Apache-2.0), crates/herdr-core/tests/m0.rs
// Changed: vitest against a private core of the pinned binary (session.ts); the schema case compares the vendored schema/hc.openrpc.json with what the binary prints and serves; CLI help, licence and autostart-race cases left out (listed at the end).
/**
 * The wire protocol the floor's client is built on, as the pinned herdr-core speaks it: plain
 * JSON-RPC lines, the hello that switches to frames, `connect` over stdio, the schema the generated
 * types come from, and the stable error shapes.
 */
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { FRAME_DATA, encodeFrame, makeFrameReader, type Frame } from '../../src/connection.ts'
import { isolationProblem, corePids, pidAlive } from '../../src/testing.ts'
import { SCHEMA_PATH } from '../../scripts/gen-types.ts'
import { openFramed } from './framed.ts'
import { type Json, sessions, waitUntil } from './session.ts'

const session = sessions()

describe('m0: the protocol', () => {
  it('discoverable errors use their wire codes', async () => {
    const s = await session()
    const doc = await s.json(['schema'])
    for (const [name, kind, code] of [
      ['terminal.send', 'cancelled', -32000],
      ['server.restart', 'invalid_params', -32602],
      ['terminal.put_begin', 'internal', -32603],
      ['terminal.put_chunk', 'internal', -32603],
      ['terminal.put_finish', 'internal', -32603],
    ] as const) {
      const method = (doc.methods as Json[]).find((m) => m.name === name)
      expect((method.errors as Json[]).some((e) => e.data.kind === kind && e.code === code), name).toBe(true)
    }
  })

  it('keeps its identity across restarts', async () => {
    const s = await session()
    const first = await s.json(['server', 'status'])
    const id = first.core.id as string
    expect(id).toHaveLength(32)
    expect(first.core.name).not.toBe('')
    const pid = first.pid as number

    await s.json(['server', 'stop'])
    await waitUntil('core exit', () => !pidAlive(pid))
    expect(existsSync(s.core.socket)).toBe(false)
    // `server status` starts a core when none runs: the same state folder gives it the same id
    const second = await s.json(['server', 'status'])
    expect(second.core.id).toBe(id)
    expect(second.pid).not.toBe(pid)
    // the restarted core and its holder are this session's to stop
    s.core.pids = await corePids(s.core.bin, s.core.env)
  })

  it('plain mode speaks JSON-RPC lines', async () => {
    const s = await session()
    const conn = await s.plain()

    const hello = await conn.call(1, 'hello', {})
    const result = hello.result
    expect(hello.id).toBe(1)
    expect(result.generation).toBe(1)
    expect(result.core.id).toHaveLength(32)

    const discover = await conn.call(2, 'rpc.discover', {})
    const discovered = (discover.result.methods as Json[]).map((m) => m.name as string)
    expect(discovered).toEqual(result.methods)
    for (const name of ['hello', 'server.status', 'server.stop', 'rpc.discover']) expect(discovered, `${name} missing`).toContain(name)
    for (const m of discover.result.methods as Json[]) {
      expect(m.description, m.name).not.toBe('')
      expect(Array.isArray(m.params) && typeof m.result.schema === 'object' && m.result.schema !== null, m.name).toBe(true)
    }

    const unknown = await conn.call(3, 'no.such', {})
    expect(unknown.error.code).toBe(-32601)
    expect(unknown.error.data.kind).toBe('unknown_method')

    const bad = await conn.call(4, 'hello', { framed: 'yes' })
    expect(bad.error.code).toBe(-32602)
    expect(bad.error.data.kind).toBe('invalid_params')

    conn.write('not json')
    const parse = await conn.read()
    expect(parse.error.code).toBe(-32700)
  })

  it('a list without machines still has them', async () => {
    const s = await session()
    // the schema says `machines` is required: no machines is an empty list
    const list = await (await s.plain()).call(1, 'terminal.list', {})
    expect(list.result.machines).toEqual([])
    // hc ls stays short for agents: no empty key there
    const ls = await s.json(['ls'])
    expect(ls).not.toHaveProperty('machines')
  })

  it('the schema is OpenRPC and the vendored file matches what the binary prints and serves', async () => {
    const s = await session()
    const full = await s.json(['schema'])
    expect(full.openrpc).toMatch(/^1\./)
    const text = JSON.stringify(full)
    const defs = full.components.schemas as Record<string, unknown>
    expect(defs).toHaveProperty('Terminal')
    // every reference resolves, and the terminal record appears once
    expect(text).not.toContain('#/$defs/')
    for (const ref of text.split('"$ref":"#/components/schemas/').slice(1)) {
      const name = ref.slice(0, ref.indexOf('"'))
      expect(defs, `dangling $ref ${name}`).toHaveProperty(name)
    }
    expect(text.split('"first_message"').length - 1, 'RunResult and retained Terminal failure').toBe(2)
    const run = (full.methods as Json[]).find((m) => m.name === 'terminal.run')
    const argv = (run.params as Json[]).find((p) => p.name === 'argv')
    expect(argv.required, "none: that machine's own shell").toBe(false)

    // The vendored schema is the binary's: a core with another API is a visible failure here.
    const vendored = JSON.parse(readFileSync(SCHEMA_PATH, 'utf8')) as unknown
    expect(full).toEqual(vendored)
    // and the core serves the same document
    const served = await s.api.call('rpc.discover')
    expect(served).toEqual(full)
  })

  it('hello switches to framed mode', async () => {
    const s = await session()
    const conn = await openFramed(s.core.socket)
    s.closeLater(conn.close)
    expect((conn.hello['result'] as Json).framed).toBe(true)

    conn.send(0, FRAME_DATA, JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'server.status' }))
    const frame = await conn.read()
    expect(frame).not.toBeNull()
    expect([frame!.channel, frame!.kind]).toEqual([0, FRAME_DATA])
    const reply = JSON.parse(Buffer.from(frame!.payload).toString('utf8')) as Json
    expect(reply.id).toBe(2)
    expect(typeof reply.result.pid).toBe('number')
  })

  it('connect carries the protocol over stdio', async () => {
    const s = await session()
    // `connect` starts a core when none runs: only ever in this session's own environment
    expect(isolationProblem(s.core.env, s.root)).toBeNull()
    const child = spawn(s.core.bin, ['connect'], { env: s.core.env, stdio: ['pipe', 'pipe', 'inherit'] })
    s.closeLater(() => child.kill('SIGKILL'))
    let head: Buffer | null = Buffer.alloc(0)
    let hello: Json = null
    const frames: Frame[] = []
    const reader = makeFrameReader((frame) => void frames.push(frame), (reason) => {
      throw new Error(reason)
    })
    child.stdout.on('data', (chunk: Buffer) => {
      if (head === null) return reader(chunk)
      head = Buffer.concat([head, chunk])
      const end = head.indexOf(0x0a)
      if (end < 0) return
      hello = JSON.parse(head.subarray(0, end).toString('utf8'))
      const rest = head.subarray(end + 1)
      head = null
      if (rest.length > 0) reader(rest)
    })
    const exited = new Promise<number | null>((done) => child.on('exit', (code) => done(code)))

    child.stdin.write('{"jsonrpc":"2.0","id":1,"method":"hello","params":{"framed":true}}\n')
    await waitUntil('the hello line', () => hello !== null)
    expect(hello.result.framed).toBe(true)

    child.stdin.write(encodeFrame(0, FRAME_DATA, JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'server.status' })))
    await waitUntil('a frame', () => frames.length > 0)
    const reply = JSON.parse(Buffer.from(frames[0]!.payload).toString('utf8')) as Json
    expect(reply.result.core).toEqual(hello.result.core)

    child.stdin.end()
    expect(await exited).toBe(0)
  })

  it('piped errors are JSON with stable exit codes', async () => {
    const s = await session()
    const { code, error } = await s.err(['no-such-command'])
    expect(code).toBe(2)
    expect(error.error.kind).toBe('usage')
    // what is missing, not just that something is
    const send = await s.err(['send', 't1'])
    expect(send.error.error.message).toContain('<TEXT>')
  })
})

// Dropped: 'invalid_utf8_arguments_are_usage_errors_not_panics': node's spawn passes argv as UTF-8 strings, so it cannot hand hc invalid UTF-8; the floor never builds argv from bytes.
// Dropped: 'autostarts_and_keeps_its_identity_across_restarts' (autostart half): startTestCore starts the core first and the floor never starts one; the identity half is 'keeps its identity across restarts'.
// Dropped: 'concurrent_commands_start_one_core': needs a session with no core running, and the floor never starts a core (P2 §3).
// Dropped: 'help_is_for_people_and_points_agents_to_their_own': the CLI's help text and skill, not the protocol the floor speaks.
// Dropped: 'hc_carries_the_license_of_everything_it_includes': needs herdr-core's source tree (Cargo.lock, distribution/notices).
