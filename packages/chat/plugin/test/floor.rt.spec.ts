// C9 step 6: the floor launches a Claude worker and its page has turns. A private 0.1.22 core (startTestCore, inside
// ~/.local/bin/runtime-test), `bin/agency serve` on a temp profile of bundle-base, bundle-web and bundle-chat, and a
// floor.jsonc whose one recipe runs fake-claude (packages/chat/e2e) as `--session-id {sessionId}`. The person says
// something and accepts it over the control socket; the executor runs the worker through the `floor/worker-launch`
// waterfall, the chat plugin binds it on `floor/worker-started`, and the page API sends it `say hello` and shows the
// answer. No real agent, no credentials, the web server on an ephemeral loopback port.
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { ControlClient } from '@factory-floor/control'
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
  writeFileSync(join(profile, 'package.json'), JSON.stringify({
    private: true, type: 'module',
    agency: { profile: { bundles: ['@agency/bundle-core', '@factory-floor/bundle-base', '@factory-floor/bundle-web', '@factory-floor/bundle-chat'] } },
  }))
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
  floor = spawn(agency, ['serve', '--profile', profile, '--require', 'chat'], {
    cwd: root,
    env: {
      PATH: process.env['PATH'] ?? '', HOME: root, XDG_RUNTIME_DIR: process.env['XDG_RUNTIME_DIR'] ?? '',
      AGENCY_NODE: process.execPath, AGENCY_FLOOR_HOME: join(root, 'home'),
      AGENCY_FLOOR_STATE_DIR: join(root, 'state'), AGENCY_FLOOR_CONFIG: join(root, 'floor.jsonc'),
      AGENCY_FLOOR_SOCKET: join(root, 'control.sock'), HC_SOCKET: core.socket,
      AGENCY_FLOOR_WEB_HOST: '127.0.0.1', AGENCY_FLOOR_WEB_PORT: '0',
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

it('launches fake-claude through the waterfall, binds it, and the page sends it a prompt and shows the turn', async () => {
  await until('the floor serving', () => (/serving profile profile/.test(log) && /chat page at \/chat\//.test(log) ? true : undefined))
  const control = await until('the control socket', () => ControlClient.connect(join(root, 'control.sock')).catch(() => undefined))
  try {
    await control.call('hello', {})
    const status = await control.call<{ web: { port: number | null } }>('status')
    expect(status.web.port).toBeGreaterThan(0)
    const base = `http://127.0.0.1:${status.web.port}`

    await control.call('say', { text: 'Run the chat proof: answer the page.' })
    const candidate = await until('a candidate', async () => (await control.call<{ evalId: string }[]>('eval.ls'))[0])
    await control.call('eval.decide', {
      evalId: candidate.evalId,
      outcome: { kind: 'accept', title: 'chat proof', scope: 'Answer the chat page once.', reason: 'the C9 floor proof', recipe: 'fake-claude' },
    })

    type Card = { worker: string; id: string; bound: boolean; harness?: string; status: string }
    const card = await until('a bound fake-claude worker on the page', async () => {
      const cards = await (await fetch(`${base}/chat/api/workers`)).json() as Card[]
      return cards.find((c) => c.worker.startsWith('fl-') && c.status === 'idle')
    })
    const worker = card.worker

    // the plugin bound it on floor/worker-started: the chat labels are on the terminal, with the session of the launch
    const hc = core!.connect()
    const terminal = await hc.call('terminal.get', { terminal: card.id } as never) as { labels: Record<string, string>; argv: string[] }
    hc.close()
    const session = Object.entries(terminal.labels).find(([key]) => key.endsWith('.chat.session'))?.[1]
    expect(session).toMatch(/^[0-9a-f-]{36}$/)
    expect(terminal.argv).toContain(session)
    expect(terminal.argv).not.toContain('{sessionId}')
    // the launch's binding reached the floor's worker binding: ps shows the session and its transcript
    const rows = await control.call<Record<string, unknown>[]>('ps')
    const row = rows.find((r) => r['worker'] === worker)
    expect(JSON.stringify(row)).toContain(session)
    expect(JSON.stringify(row)).toContain(`${session}.jsonl`)
    const labelKeys = Object.keys(terminal.labels).filter((key) => key.includes('.chat.')).sort()

    const sent = await fetch(`${base}/chat/api/${encodeURIComponent(worker)}/send`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-ff-chat': '1' },
      body: JSON.stringify({ text: 'say hello from the page', clientId: 'c9-proof-1' }),
    })
    expect(sent.status).toBeLessThan(300)
    type Snapshot = { worker: Card; conversation: { turns: unknown[] }; pending: { clientId: string; state: string }[] }
    const shown = await until('the answer on the page', async () => {
      const snapshot = await (await fetch(`${base}/chat/api/${encodeURIComponent(worker)}/snapshot`)).json() as Snapshot
      return JSON.stringify(snapshot.conversation.turns).includes('hello from the page') && snapshot.pending.every((p) => p.state === 'delivered')
        ? snapshot : undefined
    })
    expect(shown.worker.bound).toBe(true)
    expect(shown.conversation.turns.length).toBeGreaterThanOrEqual(1)
    process.stderr.write(`C9-STEP6 worker=${worker} address=${card.id} session=${session} labels=${labelKeys.join(',')} ps=${JSON.stringify(row)} turns=${shown.conversation.turns.length} pending=${JSON.stringify(shown.pending)}\n`)
  } finally {
    control.close()
  }
}, 180_000)
