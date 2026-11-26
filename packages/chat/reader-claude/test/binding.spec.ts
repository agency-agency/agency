// Binding against a temp Claude config dir and a fake /proc: project dir names, the PID session record and its
// procStart check, the locate order. Nothing here touches a real Claude store.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  claudeProjectDir, findTranscript, locateClaude, procConfigDir, readSessionFile, stringHash, transcriptPath,
} from '../src/binding.ts'

const SESSION = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
const OTHER = 'ffffffff-eeee-4ddd-8ccc-bbbbbbbbbbbb'
let root: string

/** A fake /proc/<pid>/stat whose field 22 (starttime) is `start`. */
function fakeProc(pid: number, start: string, environ: string[] = []): void {
  const dir = join(root, 'proc', String(pid))
  mkdirSync(dir, { recursive: true })
  // fields after ") ": state ppid pgrp session tty tpgid flags minflt cminflt majflt cmajflt utime stime cutime cstime
  // priority nice threads itrealvalue starttime ...
  const after = ['S', '1', '1', '1', '0', '-1', '0', '0', '0', '0', '0', '0', '0', '0', '0', '20', '0', '1', '0', start, '0']
  writeFileSync(join(dir, 'stat'), `${pid} (claude (2.1.331)) ${after.join(' ')}\n`)
  writeFileSync(join(dir, 'environ'), environ.map(e => `${e}\0`).join(''))
}

function sessionFile(configDir: string, pid: number, rec: Record<string, unknown>): void {
  mkdirSync(join(configDir, 'sessions'), { recursive: true })
  writeFileSync(join(configDir, 'sessions', `${pid}.json`), JSON.stringify(rec))
}

function transcript(configDir: string, cwd: string, id: string): string {
  const path = transcriptPath(configDir, cwd, id)
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, '')
  return path
}

beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'ff-reader-claude-')) })
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

describe('project dir', () => {
  it('replaces every non-alphanumeric character with a dash', () => {
    expect(claudeProjectDir('/home/tom/mecattaf/factory-floor')).toBe('-home-tom-mecattaf-factory-floor')
    expect(claudeProjectDir('/tmp/a b.c_d')).toBe('-tmp-a-b-c-d')
  })

  it('cuts a name over 200 chars and adds the Java hashCode of the cwd in base 36', () => {
    const cwd = `/${'x'.repeat(250)}`
    const name = claudeProjectDir(cwd)
    expect(name.startsWith(`-${'x'.repeat(199)}-`)).toBe(true)
    expect(name).toBe(`${('-' + 'x'.repeat(250)).slice(0, 200)}-${Math.abs(stringHash(cwd)).toString(36)}`)
    expect(stringHash('hello')).toBe(99162322) // Java "hello".hashCode()
  })

  it('builds <configDir>/projects/<projectDir>/<sessionId>.jsonl', () => {
    expect(transcriptPath('/c', '/w/x', SESSION)).toBe(`/c/projects/-w-x/${SESSION}.jsonl`)
  })
})

describe('session file', () => {
  it('accepts a record whose procStart matches the live process', async () => {
    const cfg = join(root, 'cfg')
    fakeProc(4242, '987654')
    sessionFile(cfg, 4242, { pid: 4242, kind: 'interactive', sessionId: SESSION, procStart: '987654', cwd: '/w/x' })
    expect(await readSessionFile(cfg, 4242, join(root, 'proc'))).toEqual({ pid: 4242, kind: 'interactive', sessionId: SESSION, procStart: '987654', cwd: '/w/x' })
  })

  it('refuses a reused pid, a wrong kind, a bad id and a symlinked record', async () => {
    const cfg = join(root, 'cfg')
    fakeProc(4242, '111')
    sessionFile(cfg, 4242, { pid: 4242, kind: 'interactive', sessionId: SESSION, procStart: '987654' })
    expect(await readSessionFile(cfg, 4242, join(root, 'proc'))).toBeNull()
    sessionFile(cfg, 4242, { pid: 4242, kind: 'background', sessionId: SESSION, procStart: '111' })
    expect(await readSessionFile(cfg, 4242, join(root, 'proc'))).toBeNull()
    sessionFile(cfg, 4242, { pid: 4242, kind: 'interactive', sessionId: 'not-a-uuid', procStart: '111' })
    expect(await readSessionFile(cfg, 4242, join(root, 'proc'))).toBeNull()
    fakeProc(5151, '222')
    writeFileSync(join(root, 'elsewhere.json'), JSON.stringify({ pid: 5151, kind: 'interactive', sessionId: SESSION, procStart: '222' }))
    symlinkSync(join(root, 'elsewhere.json'), join(cfg, 'sessions', '5151.json'))
    expect(await readSessionFile(cfg, 5151, join(root, 'proc'))).toBeNull()
    expect(await readSessionFile(cfg, 9999, join(root, 'proc'))).toBeNull()
  })

  it('reads CLAUDE_CONFIG_DIR from a process environment only', async () => {
    fakeProc(77, '1', ['HOME=/home/x', 'CLAUDE_CONFIG_DIR=/home/x/.claude-work'])
    fakeProc(78, '1', ['HOME=/home/x'])
    expect(await procConfigDir(77, join(root, 'proc'))).toBe('/home/x/.claude-work')
    expect(await procConfigDir(78, join(root, 'proc'))).toBeNull()
    expect(await procConfigDir(79, join(root, 'proc'))).toBeNull()
  })
})

describe('locate', () => {
  it('takes the floor\'s labels first, even before the file exists', async () => {
    const cfg = join(root, 'cfg')
    const ref = await locateClaude({ worker: 'w1', id: 't1', cwd: '/w/x', labels: { 'floor.chat.session': SESSION, 'floor.chat.config': cfg } }, { home: root, procRoot: join(root, 'proc') })
    expect(ref).toEqual({ harness: 'claude', path: transcriptPath(cfg, '/w/x', SESSION), sessionId: SESSION, configDir: cfg, cwd: '/w/x' })
  })

  it('finds a labelled session in another project dir when the cwd moved', async () => {
    const cfg = join(root, 'cfg')
    const path = transcript(cfg, '/w/started-here', SESSION)
    const ref = await locateClaude({ worker: 'w1', id: 't1', cwd: '/w/now-here', labels: { 'floor.chat.session': SESSION, 'floor.chat.config': cfg } }, { home: root })
    expect(ref?.path).toBe(path)
  })

  it('falls back to the foreground pid\'s session record under its CLAUDE_CONFIG_DIR', async () => {
    const cfg = join(root, 'work')
    fakeProc(300, '55', [`CLAUDE_CONFIG_DIR=${cfg}`])
    sessionFile(cfg, 300, { pid: 300, kind: 'interactive', sessionId: SESSION, procStart: '55', cwd: '/w/x' })
    const path = transcript(cfg, '/w/x', SESSION)
    const ref = await locateClaude({ worker: 'w1', id: 't1', pid: 300, cwd: '/w/x/sub' }, { home: root, procRoot: join(root, 'proc') })
    expect(ref).toEqual({ harness: 'claude', path, sessionId: SESSION, configDir: cfg, cwd: '/w/x' })
  })

  it('falls back to ~/.claude when the process exported no config dir', async () => {
    const cfg = join(root, '.claude')
    fakeProc(301, '56')
    sessionFile(cfg, 301, { pid: 301, kind: 'interactive', sessionId: OTHER, procStart: '56', cwd: '/w/y' })
    const path = transcript(cfg, '/w/y', OTHER)
    expect((await locateClaude({ worker: 'w2', id: 't2', pid: 301 }, { home: root, procRoot: join(root, 'proc') }))?.path).toBe(path)
  })

  it('answers nothing for an unlabelled worker with no pid or no session record', async () => {
    expect(await locateClaude({ worker: 'w3', id: 't3' }, { home: root })).toBeUndefined()
    fakeProc(302, '57')
    expect(await locateClaude({ worker: 'w3', id: 't3', pid: 302 }, { home: root, procRoot: join(root, 'proc') })).toBeUndefined()
  })

  it('searches every project for a session id when no cwd matches', async () => {
    const cfg = join(root, 'cfg')
    const path = transcript(cfg, '/a/b', SESSION)
    expect(await findTranscript(cfg, SESSION, [undefined, '/nowhere'])).toBe(path)
    expect(await findTranscript(cfg, OTHER, [])).toBeUndefined()
  })
})
