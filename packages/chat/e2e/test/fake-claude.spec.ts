// fake-claude over pipes, with no hc core: its transcript decodes through reader-claude as Claude Code's does, its
// session file passes the binding's /proc check, its hook events have the recorded 2.1.330 shape, and its prompt and
// dialog grammar hold. The run against a real core is run-packages.mjs (under runtime-test, with a private core).
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { JournalWindow, type ContentBlock, type JournalEvent, type JournalEventMap, type JournalEventType } from '@factory-floor/chat-model/journal-contract'
import { ClaudeJsonlDecoder, readSessionFile, transcriptPath } from '@factory-floor/chat-reader-claude'
import { until } from '../src/harness.ts'

const SESSION = '11111111-2222-4333-8444-555555555555'
const FAKE_CLAUDE = join(import.meta.dirname, '..', 'fake-claude.mjs')
const FIXTURE = join(import.meta.dirname, '..', '..', 'approvals', 'fixtures', 'claude-hook-events-2.1.330.jsonl')

// A hook command: records the event it was given, then answers as its first argument says.
const HOOK = String.raw`
import { appendFileSync, readFileSync } from 'node:fs'
const [answer, log] = process.argv.slice(2)
const event = JSON.parse(readFileSync(0, 'utf8'))
appendFileSync(log, JSON.stringify(event) + '\n')
if (event.hook_event_name !== 'PermissionRequest') process.exit(0)
if (answer === 'exit2') { process.stderr.write('no from exit 2'); process.exit(2) }
const decision = answer === 'allow' ? { behavior: 'allow' } : { behavior: 'deny', message: 'no thanks', interrupt: true }
process.stdout.write(answer === 'none' ? '{}' : JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } }))
`

let dir: string
let configDir: string
let cwd: string
let child: ChildProcessWithoutNullStreams | undefined

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ff-fake-claude-'))
  configDir = join(dir, 'config')
  cwd = join(dir, 'proj')
  mkdirSync(cwd, { recursive: true })
  writeFileSync(join(dir, 'hook.mjs'), HOOK)
})

afterEach(() => {
  child?.kill('SIGKILL')
  child = undefined
  rmSync(dir, { recursive: true, force: true })
})

/** A settings file whose PermissionRequest (matcher Bash) and Stop hooks run hook.mjs in exec form. */
function settings(answer: 'allow' | 'deny' | 'none' | 'exit2'): string {
  const hook = { type: 'command', command: process.execPath, args: [join(dir, 'hook.mjs'), answer, join(dir, 'events.jsonl')] }
  const path = join(dir, 'settings.json')
  writeFileSync(path, JSON.stringify({ hooks: { PermissionRequest: [{ matcher: '^(?:Bash)$', hooks: [hook] }], Stop: [{ hooks: [hook] }] } }))
  return path
}

interface Fake { out: () => string; write: (text: string) => void; pid: number }

function start(args: string[]): Fake {
  const proc = spawn(process.execPath, [FAKE_CLAUDE, '--session-id', SESSION, ...args], {
    cwd, env: { ...process.env, CLAUDE_CONFIG_DIR: configDir, FAKE_CLAUDE_STEP_MS: '20' }, stdio: ['pipe', 'pipe', 'pipe'],
  })
  child = proc
  let out = ''
  proc.stdout.setEncoding('utf8').on('data', (d: string) => { out += d })
  proc.stderr.resume()
  return { out: () => out, write: (text) => proc.stdin.write(text), pid: proc.pid! }
}

/** The OSC 7501 root reports the fake printed, as `state[/kind]` words. */
function reports(out: string): string[] {
  return [...out.matchAll(/\u001b\]7501;([^\u001b]*)\u001b\\/g)].map((m) => {
    const fields = Object.fromEntries(m[1]!.split(':').map((f) => f.split('=') as [string, string]))
    expect(fields['app']).toBe('claude-code')
    return fields['kind'] ? `${fields['state']}/${fields['kind']}` : fields['state']!
  })
}

function decode(): { events: JournalEvent[]; of: <K extends JournalEventType>(type: K) => JournalEventMap[K][] } {
  const decoder = new ClaudeJsonlDecoder(`claude:${SESSION}`)
  const window = new JournalWindow()
  const path = transcriptPath(configDir, cwd, SESSION)
  for (const change of [...decoder.feed(readFileSync(path)), ...decoder.finish()]) window.apply(change)
  expect(decoder.stats().malformed).toBe(0)
  const events = window.durable()
  return { events, of: (type) => events.filter((e) => e.type === type).map((e) => e.data as JournalEventMap[typeof type]) }
}

const textOf = (blocks: readonly ContentBlock[]): string => blocks.flatMap((b) => (b.kind === 'text' ? [b.text] : [])).join('\n')
const turnEnds = () => existsSync(transcriptPath(configDir, cwd, SESSION)) ? decode().of('turn/end') : []
const paste = (text: string) => `\u001b[200~${text}\u001b[201~`

describe('fake-claude', () => {
  it('prints its version and writes nothing for --version', () => {
    const run = spawnSync(process.execPath, [FAKE_CLAUDE, '--version'], { env: { ...process.env, CLAUDE_CONFIG_DIR: configDir }, encoding: 'utf8' })
    expect(run.status).toBe(0)
    expect(run.stdout).toBe('2.1.331 (Claude Code)\n')
    expect(existsSync(configDir)).toBe(false)
  })

  it('answers say <text>: a transcript reader-claude decodes, a session file the binding accepts, idle/working/done', async () => {
    const fake = start([])
    await until(() => reports(fake.out()).includes('idle'), 'idle')
    const session = await readSessionFile(configDir, fake.pid)
    expect(session).toMatchObject({ pid: fake.pid, kind: 'interactive', sessionId: SESSION, cwd })
    fake.write(paste('say hello'))
    fake.write('\r')
    await until(() => turnEnds().length === 1, 'turn/end')
    const { of } = decode()
    const [user] = of('user/message')
    expect(textOf(user!.content)).toBe('say hello')
    expect(user).toMatchObject({ placement: 'transcript', origin: 'human' })
    expect(user!.correlation.textKey).toMatch(/^[0-9a-f]{16}$/)
    expect(of('assistant/message').map((m) => textOf(m.content))).toEqual(['hello'])
    expect(of('turn/end')).toMatchObject([{ turn: 1, reason: 'completed' }])
    await until(() => reports(fake.out()).at(-1) === 'done', 'done')
    expect(reports(fake.out())).toEqual(['idle', 'working', 'done'])
  })

  it('keeps a pasted line break inside one prompt, and a paste marker split across reads', async () => {
    const fake = start([])
    await until(() => reports(fake.out()).includes('idle'), 'idle')
    fake.write('\u001b[20')
    fake.write('0~say two\nlines\u001b[2')
    fake.write('01~')
    fake.write('\r')
    await until(() => turnEnds().length === 1, 'turn/end')
    expect(textOf(decode().of('user/message')[0]!.content)).toBe('say two\nlines')
  })

  it('run <cmd>: the PermissionRequest hook gets the 2.1.330 event shape; its allow writes the tool result', async () => {
    const fake = start(['--settings', settings('allow')])
    await until(() => reports(fake.out()).includes('idle'), 'idle')
    fake.write(paste('run echo hi'))
    fake.write('\r')
    await until(() => turnEnds().length === 1, 'turn/end')
    const { of } = decode()
    expect(of('tool/call')).toMatchObject([{ name: 'Bash', input: { command: 'echo hi', description: 'Run echo hi' } }])
    expect(of('tool/result').map((r) => [r.isError, textOf(r.content)])).toEqual([[false, 'ran: echo hi']])
    expect(of('turn/end').at(-1)?.reason).toBe('completed')
    await until(() => reports(fake.out()).at(-1) === 'done', 'done')
    expect(reports(fake.out())).toEqual(['idle', 'working', 'blocked/permission', 'working', 'done'])
    const told = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)
    const asked = told.find((e) => e['hook_event_name'] === 'PermissionRequest')!
    const recorded = readFileSync(FIXTURE, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)
    const permission = recorded.find((e) => e['hook_event_name'] === 'PermissionRequest')!
    const stop = recorded.find((e) => e['hook_event_name'] === 'Stop')!
    expect(Object.keys(asked).sort()).toEqual(Object.keys(permission).sort())
    expect(asked).toMatchObject({ session_id: SESSION, cwd, tool_name: 'Bash', tool_input: { command: 'echo hi' }, transcript_path: transcriptPath(configDir, cwd, SESSION) })
    expect(Object.keys(told.find((e) => e['hook_event_name'] === 'Stop')!).sort()).toEqual(Object.keys(stop).sort())
  })

  it('a hook deny with interrupt writes the denied tool result and the stop mark: the turn ends interrupted', async () => {
    const fake = start(['--settings', settings('deny')])
    await until(() => reports(fake.out()).includes('idle'), 'idle')
    fake.write(paste('run echo bye'))
    fake.write('\r')
    await until(() => turnEnds().length === 1, 'turn/end')
    const { of } = decode()
    expect(of('tool/result').map((r) => [r.isError, textOf(r.content)])).toEqual([[true, 'denied: no thanks']])
    expect(of('turn/end').at(-1)?.reason).toBe('interrupted')
    await until(() => reports(fake.out()).at(-1) === 'idle' && reports(fake.out()).length > 1, 'idle')
    expect(reports(fake.out())).toEqual(['idle', 'working', 'blocked/permission', 'idle'])
  })

  it('a hook that exits 2 is a deny without the interrupt: the turn completes', async () => {
    const fake = start(['--settings', settings('exit2')])
    await until(() => reports(fake.out()).includes('idle'), 'idle')
    fake.write('run echo x\r')
    await until(() => turnEnds().length === 1, 'turn/end')
    const { of } = decode()
    expect(of('tool/result').map((r) => textOf(r.content))).toEqual(['denied: no from exit 2'])
    expect(of('turn/end').at(-1)?.reason).toBe('completed')
  })

  it('no hook decision leaves the dialog standing: y and Enter allows, n and Enter denies', async () => {
    const fake = start(['--settings', settings('none')])
    await until(() => reports(fake.out()).includes('idle'), 'idle')
    fake.write('run echo one\r')
    await until(() => reports(fake.out()).includes('blocked/permission'), 'blocked')
    await until(() => existsSync(join(dir, 'events.jsonl')), 'the hook ran')
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(turnEnds()).toHaveLength(0)
    fake.write('y')
    fake.write('\r')
    await until(() => turnEnds().length === 1, 'turn/end after y')
    await until(() => reports(fake.out()).at(-1) === 'done', 'done')
    fake.write('run echo two\r')
    await until(() => reports(fake.out()).filter((r) => r === 'blocked/permission').length === 2, 'blocked again')
    fake.write('n\r')
    await until(() => turnEnds().length === 2, 'turn/end after n')
    const { of } = decode()
    expect(of('tool/result').map((r) => [r.isError, textOf(r.content)])).toEqual([
      [false, 'ran: echo one'],
      [true, "denied: The user doesn't want to proceed with this tool use."],
    ])
    expect(of('turn/end').map((t) => t.reason)).toEqual(['completed', 'interrupted'])
  })

  it('removes its session file when it is hung up on', async () => {
    const fake = start([])
    await until(() => reports(fake.out()).includes('idle'), 'idle')
    expect(readdirSync(join(configDir, 'sessions'))).toEqual([`${fake.pid}.json`])
    child!.kill('SIGHUP')
    await until(() => child!.exitCode !== null, 'exit')
    expect(child!.exitCode).toBe(0)
    expect(readdirSync(join(configDir, 'sessions'))).toEqual([])
  })
})
