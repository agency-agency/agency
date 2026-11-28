// `agency chat ls` and `agency chat read` on the default profile, with no web bundle. A private 0.1.22 core
// (startTestCore, inside ~/.local/bin/runtime-test) and `bin/agency serve` on a temp profile of the default bundles
// (bundle-core, bundle-base, bundle-chat) and a floor.jsonc whose one recipe runs fake-claude (packages/chat/e2e) as
// `--session-id {sessionId}`. The person says something, the rule admits it, the executor launches the worker through
// the waterfall and the chat plugin binds it; then the CLI itself, `bin/agency chat ls|read --socket <control socket>`,
// lists the worker and reads its turns from its own transcript (the chat-commands rows). No web server listens, no page
// is built.
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { ControlClient } from '@agency/rpc'
import { DEFAULT_BUNDLES } from '../../../boot/src/index.ts'
import { assertPrivateRuntime, type StartedTestCore, startTestCore, type StopReport } from '@factory-floor/hc-client/testing'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../../../..')
const agency = join(repo, 'bin', 'agency')
const fakeClaude = join(repo, 'packages', 'chat', 'e2e', 'fake-claude.mjs')

const root = mkdtempSync(join(tmpdir(), 'ff-chat-floor-'))
let core: StartedTestCore | undefined
let floor: ChildProcess | undefined
let log = ''
let stopped: StopReport | null = null

async function until<T>(label: string, read: () => Promise<T | undefined> | T | undefined, ms = 60_000): Promise<T> {
  const deadline = Date.now() + ms
  for (;;) {
    const value = await read()
    if (value !== undefined) return value
    if (floor?.exitCode !== null && floor?.exitCode !== undefined) throw new Error(`agency exited ${floor.exitCode} while waiting for ${label}:\n${log}`)
    if (Date.now() > deadline) throw new Error(`no ${label} within ${ms} ms:\n${log}`)
    await new Promise((wake) => setTimeout(wake, 100))
  }
}


beforeAll(async () => {
  assertPrivateRuntime()
  core = await startTestCore()
  const profile = join(root, 'profile')
  const work = join(root, 'work')
  for (const dir of [profile, work]) mkdirSync(dir, { recursive: true })
  // The default profile's own bundle list, not a hand-written one: chat is in it, the web bundle is not.
  writeFileSync(join(profile, 'package.json'), JSON.stringify({ private: true, type: 'module', agency: { profile: { bundles: [...DEFAULT_BUNDLES] } } }))
  writeFileSync(join(root, 'floor.jsonc'), JSON.stringify({
    owner: { id: 'tester', name: 'Tester' },
    defaultRecipe: 'fake-claude',
    cwd: work,
    executor: { resumeDelaySeconds: 1 },
    recipes: {
      'fake-claude': {
        harness: 'claude',
        argv: [process.execPath, fakeClaude, '--session-id', '{sessionId}'],
        env: { CLAUDE_CONFIG_DIR: join(root, 'claude-config'), FAKE_CLAUDE_STEP_MS: '100' },
        reportsStatus: true,
      },
    },
  }, null, 2))
  floor = spawn(agency, ['serve', '--profile', profile, '--require', 'chat', '--require', 'chat-commands'], {
    cwd: root,
    env: {
      PATH: process.env['PATH'] ?? '', HOME: root, XDG_RUNTIME_DIR: process.env['XDG_RUNTIME_DIR'] ?? '',
      AGENCY_NODE: process.execPath, AGENCY_FLOOR_HOME: join(root, 'home'),
      AGENCY_FLOOR_STATE_DIR: join(root, 'state'), AGENCY_FLOOR_CONFIG: join(root, 'floor.jsonc'),
      AGENCY_FLOOR_SOCKET: join(root, 'control.sock'), HC_SOCKET: core.socket,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  floor.stdout!.on('data', (chunk: Buffer) => { log += chunk.toString() })
  floor.stderr!.on('data', (chunk: Buffer) => { log += chunk.toString() })
}, 120_000)

afterAll(async () => {
  if (floor && floor.exitCode === null) {
    const exited = new Promise((done) => floor!.once('exit', done))
    floor.kill('SIGTERM')
    await Promise.race([exited, new Promise((wake) => setTimeout(wake, 10_000))])
    if (floor.exitCode === null) floor.kill('SIGKILL')
  }
  if (core) stopped = await core.stop()
  rmSync(root, { recursive: true, force: true })
  expect(stopped).toMatchObject({ killed: [], unproven: [], alive: [], socketGone: true, rootGone: true })
}, 60_000)

/** `bin/agency <args> --socket <control socket>` as a person types it; resolves to its exit code and output. */
function cli(...args: string[]): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((done) => {
    const child = spawn(agency, [...args, '--socket', join(root, 'control.sock')], {
      cwd: root, stdio: ['ignore', 'pipe', 'pipe'],
      env: { PATH: process.env['PATH'] ?? '', HOME: root, XDG_RUNTIME_DIR: process.env['XDG_RUNTIME_DIR'] ?? '', AGENCY_NODE: process.execPath },
    })
    let out = ''
    let err = ''
    child.stdout.on('data', (chunk: Buffer) => { out += chunk.toString() })
    child.stderr.on('data', (chunk: Buffer) => { err += chunk.toString() })
    child.on('close', (code) => { done({ code, out, err }) })
  })
}

it('lists a fake-claude worker with `agency chat ls` and reads its turns with `agency chat read`, with no web bundle', async () => {
  await until('the floor serving', () => (/serving profile profile/.test(log) ? true : undefined))
  expect(log).not.toMatch(/chat page at/)
  const control = await until('the control socket', () => ControlClient.connect(join(root, 'control.sock')).catch(() => undefined))
  try {
    await control.call('hello', {})
    const status = await control.call<{ web: { port: number | null } }>('status')
    expect(status.web.port).toBeNull()
    await control.call('say', { text: 'Run the chat proof: answer in the transcript.' })

    // the worker is up and the plugin labelled it on floor/worker-started, so chat ls names its harness (the transcript binds on the first read)
    let seen = ''
    const worker = await until('a fake-claude worker in `chat ls`', async () => {
      const { out, err, code } = await cli('--json', 'chat', 'ls')
      seen = `exit ${code}: ${out}${err}`
      const table = JSON.parse(out || '{"rows":[]}') as { columns: string[]; rows: unknown[][] }
      const row = table.rows.find((r) => String(r[0]).startsWith('fl-') && r[1] === 'claude')
      return row ? String(row[0]) : undefined
    }).catch((error: unknown) => { throw new Error(`${String(error)}\nthe last \`chat ls\`: ${seen}`) })

    const listed = await cli('chat', 'ls')
    expect(listed.code, listed.err).toBe(0)
    expect(listed.out).toContain(worker)
    expect(listed.out).toMatch(/claude/)

    // type to the worker through the floor's own method, as a person would; fake-claude writes the turn to its transcript
    await control.call('worker.send', { worker, text: 'say hello from the headless chat', wait: true })

    // the worker has answered: `chat read` shows the turns of its own transcript
    let lastRead = ''
    const read = await until('the worker\'s turns in `chat read`', async () => {
      const { code, out, err } = await cli('--json', 'chat', 'read', worker)
      lastRead = `exit ${code}: ${out.slice(0, 1500)}${err}`
      if (code !== 0) return undefined
      const answer = JSON.parse(out) as { worker: string; bound: boolean; source: string; turns: { parts: { text?: string }[] }[] }
      return answer.turns.length >= 2 ? answer : undefined
    }).catch((error: unknown) => { throw new Error(`${String(error)}\nthe last \`chat read\`: ${lastRead}`) })
    expect(read).toMatchObject({ worker, bound: true, source: 'claude-jsonl' })
    expect(JSON.stringify(read.turns)).toContain('hello from the headless chat')

    const missing = await cli('chat', 'read', 'no-such-worker')
    expect(missing.code).not.toBe(0)
    expect(missing.err).toMatch(/no worker named/)
    process.stderr.write(`chat-headless-rt worker=${worker} turns=${read.turns.length} source=${read.source}\n`)
  } finally {
    control.close()
  }
}, 180_000)
