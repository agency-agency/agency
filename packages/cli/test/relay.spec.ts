// `agency relay [--watch]` (F31) against F12's real control server and handlers over the F5 fixture floor and FakeHc: the
// frames it prints, how a watch ends (its reader goes, or the floor goes), and, through bin/agency as a child process, the
// stop a reader such as Imagine uses (it closes the relay's stdin pipe).
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { sessionIdOf, type RelayFrame } from '@factory-floor/control'
import { controlFloor, type ControlFixture } from '../../control/test/floor.ts'
import { runVerbs, type CliIo } from '../src/cli.ts'
import { usage } from '../src/help.ts'
import { VERBS } from '../src/verbs.ts'

const REPO = fileURLToPath(new URL('../../..', import.meta.url))
let f: ControlFixture

beforeEach(async () => { f = await controlFloor() })
afterEach(async () => { await f.close() })

/** Runs agency in-process; `gone()` plays the reader going away. */
function agency(argv: string[], env: Record<string, string> = {}) {
  let out = ''
  let err = ''
  let leave: (() => void) | undefined
  let disposed = false
  const io: CliIo = { env: { AGENCY_FLOOR_SOCKET: f.control.path, ...env }, cwd: '/', out: text => { out += text }, err: text => { err += text },
    run: () => ({ status: 0, signal: null }),
    watchReader: onGone => { leave = onGone; return () => { disposed = true } } }
  const done = runVerbs(argv, io, VERBS, usage(VERBS))
  const frames = (): RelayFrame[] => out.split('\n').filter(line => line !== '').map(line => JSON.parse(line) as RelayFrame)
  return { done, frames, out: () => out, err: () => err, gone: () => { leave?.() }, disposed: () => disposed, watching: () => leave !== undefined }
}

describe('agency relay', () => {
  it('prints the snapshot and stops; with --watch prints a frame per change until its reader goes', async () => {
    const job = await f.ticket('tidy the docs', 'tidy-docs')
    const w = await f.worker(job)
    const once = agency(['relay'])
    expect(await once.done).toBe(0)
    expect(once.err()).toBe('')
    expect(once.watching()).toBe(false)
    const [snapshot, ...rest] = once.frames()
    expect(rest).toEqual([])
    expect(snapshot).toMatchObject({ version: 1, type: 'snapshot', sessions: { [sessionIdOf(w.name)]: { worker: w.name, status: 'idle', title: 'tidy the docs' } } })

    const watch = agency(['relay', '--watch'])
    await expect.poll(() => watch.frames().length).toBe(1)
    f.fake.reportStatus(w.address, 'blocked', { kind: 'question' })
    await expect.poll(() => watch.frames().length).toBe(2)
    const [first, upsert] = watch.frames()
    expect(upsert).toMatchObject({ type: 'upsert', epoch: first!.epoch, seq: first!.seq + 1, session: { status: 'needs-answer', why: ['question'] } })
    watch.gone()
    expect(await watch.done).toBe(0)
    expect(watch.disposed()).toBe(true)
    expect(watch.err()).toBe('')
    expect(f.errors).toEqual([])
  })

  it('exits 5 when the floor closes the stream, and when no floor listens', async () => {
    const watch = agency(['relay', '--watch'])
    await expect.poll(() => watch.frames().length).toBe(1)
    await f.control.close()
    expect(await watch.done).toBe(5)
    expect(watch.err()).toMatch(/^agency relay: unavailable: the floor closed the relay stream/)
    expect(watch.disposed()).toBe(true)
    const none = agency(['relay'], { AGENCY_FLOOR_SOCKET: join(f.directory, 'no-floor.sock') })
    expect(await none.done).toBe(5)
  })

  it('bin/agency relay --watch ends with exit 0 once its stdin pipe closes', async () => {
    const child = spawn(join(REPO, 'bin/agency'), ['relay', '--watch'], {
      env: { ...process.env, AGENCY_NODE: process.execPath, AGENCY_FLOOR_SOCKET: f.control.path }, stdio: ['pipe', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    child.stdout.on('data', (chunk: Buffer) => { out += chunk.toString('utf8') })
    child.stderr.on('data', (chunk: Buffer) => { err += chunk.toString('utf8') })
    const exited = new Promise<number | null>(resolve => child.once('exit', code => { resolve(code) }))
    await expect.poll(() => out.includes('\n'), { timeout: 20_000 }).toBe(true)
    expect(JSON.parse(out.split('\n')[0]!)).toMatchObject({ version: 1, type: 'snapshot', seq: 0, sessions: {} })
    child.stdin.end()
    expect(await exited).toBe(0)
    expect(err).toBe('')
  }, 30_000)
})
