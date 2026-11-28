// The dsh binding: Ovis's server/dsh.test.ts (@741a7f1d) store, lock and launcher specs, ported from bun:test to
// vitest. Every store is a temp dir; the probes read this test process's own descriptors (it opens the locks), and its
// environment is injected so no spec ever looks at ~/.dsh.
import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { mkdir, mkdtemp, open, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  authorizeDshTranscript, completeDshFrames, DshNotStarted, DshTranscriptUnavailable, dshDecoderFor, dshSessionsDirectory,
  forgetDshProcesses, isDshProcess, locateDsh, procProbes, readDshLog, resolveDshTranscript,
} from '../src/index.ts'
import type { DshProbes } from '../src/index.ts'
import { processStartTicks } from '@factory-floor/chat-model/proc'
import { ofType, oneShot, replay } from './helpers.ts'

let home: string
let probes: DshProbes
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'ff-dsh-home-'))
  await mkdir(join(home, 'sessions'))
  probes = { ...procProbes, environ: async () => [`HOME=${home}`, `DSH_HOME=${home}`] }
  forgetDshProcesses()
})
afterEach(async () => {
  forgetDshProcesses()
  await rm(home, { recursive: true, force: true })
})

const id = '12345678-1234-1234-1234-123456789abc'
const header = { type: 'session', version: 4, id, delegationDepth: 0 }
const event = (type: string, data: unknown, seq: number) => ({ type, data, seq, time: 1700000000000 + seq })
const message = (text: string) => ({ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] })
const log = (...rows: unknown[]) => [header, ...rows].map(r => JSON.stringify(r)).join('\n') + '\n'
const z = (text: string) => zstdCompressSync(Buffer.from(text))
const DSH_ARGV = ['node', '/usr/lib/node_modules/@deepseek-ai/dsh/lib/bin.js', '--profile', 'tui']
const me = (argv: string[] = DSH_ARGV) => [{ pid: process.pid, argv }]
const OTHER = '87654321-4321-4321-4321-cba987654321'

// A session folder <home>/sessions/project-XXXX/<id>/ for the duration of `run`, given its compressed log path.
async function fixture(run: (path: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(home, 'sessions', 'project-'))
  const dir = join(root, id)
  await mkdir(dir)
  try { await run(join(dir, 'session.v4.jsonl.zstd')) } finally { await rm(root, { recursive: true, force: true }) }
}
async function bound(path: string) {
  const value = await authorizeDshTranscript(path, join(home, 'sessions'))
  if (value === null) throw new DshTranscriptUnavailable('fixture not authorized')
  return value
}
async function readEvents(path: string) {
  const t = await bound(path)
  return replay(oneShot(dshDecoderFor(t), await readDshLog(t)))
}
async function refusal(p: Promise<unknown>): Promise<unknown> { return p.then(() => null, (error: unknown) => error) }
/** A node child that opens `file` read-only and waits; resolves once it holds the descriptor. */
async function holder(file: string, env: NodeJS.ProcessEnv = process.env): Promise<ChildProcess> {
  const child = spawn(process.execPath, ['-e', 'require("node:fs").openSync(process.argv[1], "r"); process.stdout.write("ready\\n"); setInterval(() => {}, 60000)', file], { env, stdio: ['ignore', 'pipe', 'ignore'] })
  await new Promise<void>((done, fail) => { child.stdout!.once('data', () => done()); child.once('error', fail) })
  return child
}
async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return
  await new Promise<void>((done) => { child.once('exit', () => done()); child.kill() })
}

describe('dsh store and lock binding', () => {
  it('shows an unwritten new process as empty but does not guess a resumed session', async () => {
    await expect(resolveDshTranscript(me(), 0n, probes)).rejects.toBeInstanceOf(DshNotStarted)
    const error = await refusal(resolveDshTranscript(me([...DSH_ARGV, '--resume', 'missing']), 0n, probes))
    expect(error).toBeInstanceOf(DshTranscriptUnavailable)
    expect(error).not.toBeInstanceOf(DshNotStarted)
  })

  it('reads concatenated compressed frames and ignores an incomplete final append', () => fixture(async path => {
    const first = z(log(event('user/message', message('hello'), 0)))
    const second = z(JSON.stringify(event('assistant/message', { message: { role: 'assistant', content: [{ type: 'text', text: 'answer' }] } }, 1)) + '\n')
    const bytes = Buffer.concat([first, second, second.subarray(0, 7)])
    await writeFile(path, bytes)
    expect(completeDshFrames(bytes)).toBe(first.length + second.length)
    const events = await readEvents(path)
    expect(ofType(events, 'user/message')).toHaveLength(1)
    expect(ofType(events, 'assistant/message')).toHaveLength(1)
  }))

  it('rejects corrupt frames and oversized decompressed logs', () => fixture(async path => {
    expect(() => completeDshFrames(Buffer.from('not a frame'))).toThrow(DshTranscriptUnavailable)
    await writeFile(path, z('x'.repeat(16 * 1024 * 1024 + 1)))
    await expect(readDshLog(await bound(path))).rejects.toBeInstanceOf(DshTranscriptUnavailable)
  }))

  it('uses the terminal fallback when the bound log disappears', () => fixture(async path => {
    await writeFile(path, z(log()))
    const t = await bound(path)
    await rm(path)
    await expect(readDshLog(t)).rejects.toBeInstanceOf(DshTranscriptUnavailable)
  }))

  it('reads plain logs and waits for an unfinished JSONL line', () => fixture(async compressed => {
    const path = compressed.replace('.zstd', '')
    await writeFile(path, log(event('user/message', message('hello'), 0)) + '{unfinished')
    expect(ofType(await readEvents(path), 'user/message')).toHaveLength(1)
  }))

  it('rejects two held session locks instead of choosing one', () => fixture(first => fixture(async second => {
    await writeFile(first, z(log())); await writeFile(second, z(log()))
    const locks = await Promise.all([open(join(first, '..', 'session.lock'), 'w'), open(join(second, '..', 'session.lock'), 'w')])
    try { await expect(resolveDshTranscript(me(), SELF_OR_ZERO(), probes)).rejects.toBeInstanceOf(DshTranscriptUnavailable) }
    finally { await Promise.all(locks.map(lock => lock.close())) }
  })))

  it('binds only an exact held lock', () => fixture(async path => {
    await writeFile(path, z(log()))
    const lock = await open(join(path, '..', 'session.lock'), 'w')
    try {
      const t = await resolveDshTranscript(me(), SELF_OR_ZERO(), probes)
      expect(t.path).toBe(path)
      expect(t.sessionId).toBe(id)
      expect(replay(oneShot(dshDecoderFor(t), await readDshLog(t)))).toHaveLength(0)
      await expect(resolveDshTranscript(me(['unrelated']), SELF_OR_ZERO(), probes)).rejects.toBeInstanceOf(DshTranscriptUnavailable)
    } finally { await lock.close() }
    // the process was seen holding a lock: without one now, it is no new chat
    const error = await refusal(resolveDshTranscript(me(), 0n, probes))
    expect(error).toBeInstanceOf(DshTranscriptUnavailable)
    expect(error).not.toBeInstanceOf(DshNotStarted)
  }))

  it('resolves DSH_HOME like dsh-home-paths and refuses an unprovable relative home', () => {
    expect(dshSessionsDirectory(['HOME=/user'])).toBe('/user/.dsh/sessions')
    expect(dshSessionsDirectory(['HOME=/user', 'DSH_HOME=   '])).toBe('/user/.dsh/sessions')
    expect(dshSessionsDirectory(['HOME=/user', 'DSH_HOME=/work/dsh'])).toBe('/work/dsh/sessions')
    expect(dshSessionsDirectory(['HOME=/user', 'DSH_HOME=~/work'])).toBe('/user/work/sessions')
    expect(dshSessionsDirectory(['HOME=/user', 'DSH_HOME=~'])).toBe('/user/sessions')
    expect(dshSessionsDirectory(['HOME=/user', 'DSH_HOME=relative'])).toBeNull()
    expect(dshSessionsDirectory([])).toBeNull()
  })

  it('rejects a held lock outside the configured store, including sibling-prefix paths', async () => {
    const outside = join(home, 'sessions-outside', id)
    await mkdir(outside, { recursive: true })
    const path = join(outside, 'session.v4.jsonl')
    await writeFile(path, log())
    const lock = await open(join(outside, 'session.lock'), 'w')
    try {
      expect(await authorizeDshTranscript(path, join(home, 'sessions'))).toBeNull()
      await expect(resolveDshTranscript(me(), SELF_OR_ZERO(), probes)).rejects.toBeInstanceOf(DshTranscriptUnavailable)
    } finally { await lock.close() }
  })

  it('rejects file and session-directory links out of the store, but accepts a linked store root', () => fixture(async path => {
    const outside = join(home, 'outside', id)
    await mkdir(outside, { recursive: true })
    const logPath = join(outside, 'session.v4.jsonl.zstd')
    await writeFile(logPath, z(log()))
    await symlink(logPath, path)
    expect(await authorizeDshTranscript(path, join(home, 'sessions'))).toBeNull()
    const link = join(home, 'sessions', 'linked-session')
    await symlink(outside, link)
    expect(await authorizeDshTranscript(join(link, 'session.v4.jsonl.zstd'), join(home, 'sessions'))).toBeNull()
    await rm(path)
    await writeFile(path, z(log()))
    const store = join(home, 'store-link')
    await symlink(join(home, 'sessions'), store)
    expect((await authorizeDshTranscript(path, store))?.path).toBe(path)
  }))

  it('rejects file replacement between binding and the read', () => fixture(async path => {
    await writeFile(path, z(log()))
    const original = await bound(path)
    await rename(path, path + '.old')
    await writeFile(path, z(log()))
    await expect(readDshLog(original)).rejects.toBeInstanceOf(DshTranscriptUnavailable)
  }))

  it('uses the foreground process DSH_HOME instead of this process\'s environment', () => fixture(async path => {
    await writeFile(path, z(log()))
    const lockPath = join(path, '..', 'session.lock')
    await writeFile(lockPath, '')
    const child = await holder(lockPath, { ...process.env, HOME: join(home, 'another-home'), DSH_HOME: home })
    try {
      // the real probes: the child's own /proc environ names the store
      expect((await resolveDshTranscript([{ pid: child.pid!, argv: DSH_ARGV }], SELF_OR_ZERO())).path).toBe(path)
    } finally { await stop(child) }
  }))

  for (const compressed of [false, true]) {
    it(`rejects a held ${compressed ? 'compressed' : 'plain'} log outside the sessions root`, async () => {
      const outside = join(home, 'outside', id)
      await mkdir(outside, { recursive: true })
      const path = join(outside, compressed ? 'session.v4.jsonl.zstd' : 'session.v4.jsonl')
      await writeFile(path, compressed ? z(log()) : log())
      const lock = await open(join(outside, 'session.lock'), 'w')
      try { await expect(resolveDshTranscript(me(), SELF_OR_ZERO(), probes)).rejects.toBeInstanceOf(DshTranscriptUnavailable) }
      finally { await lock.close() }
    })
  }

  it('rejects a held log symlink escaping the sessions root', () => fixture(async path => {
    const outside = join(home, 'outside.jsonl.zstd')
    await writeFile(outside, z(log()))
    await symlink(outside, path)
    const lock = await open(join(path, '..', 'session.lock'), 'w')
    try { await expect(resolveDshTranscript(me(), SELF_OR_ZERO(), probes)).rejects.toBeInstanceOf(DshTranscriptUnavailable) }
    finally { await lock.close() }
  }))

  it('matches only a dsh launcher that boots a chat profile', () => {
    for (const argv of [
      ['node', '/home/user/.nvm/versions/node/v24/bin/dsh', '--profile', 'dsh-tui'],
      ['node', '/usr/lib/node_modules/@deepseek-ai/dsh/lib/bin.js', '--profile', 'tui'],
      ['node', '/usr/local/bin/dsh', 'tui', '--resume', '1dacc7bc-68e8-4934-baec-ba181b8251f9'],
      ['node', '/usr/local/bin/dsh', '--profile', 'headless', '--session-id', 'session-1', 'continue'],
      ['node', '/usr/local/bin/dsh', '--profile=tui'],
      ['/usr/bin/node', '/home/user/.dsh/profiles/dsh-tui/node_modules/@deepseek-harness-tui/dsh-tui/lib/types/dsh-adapter/host-entry.js'],
      // the Nix package (0.2.2-rc.5, measured under hc): node runs as `dsh`, its flags before the package entry
      ['dsh', '--expose-internals', '/nix/store/x-dsh-0.2.2-rc.5/lib/node_modules/@deepseek-ai/dsh/lib/bin.js', '--profile', 'headless',
        '--patch', '/nix/store/y-dsh-policy.patch.yml', '--approval-policy', 'never', 'write hello.txt'],
      ['node', '--expose-internals', '/usr/lib/node_modules/@deepseek-ai/dsh/lib/bin.js', '--profile', 'tui'],
    ]) expect(isDshProcess(argv)).toBe(true)
    for (const argv of [
      ['vim', 'dsh'], ['node', '/srv/app/dsh', '--profile', 'tui'], ['/srv/app/dsh', '--profile', 'tui'],
      ['/usr/bin/dsh', '--profile', 'tui'], ['/usr/bin/dsh', '-a', 'uptime'], ['node', 'server.js', 'dsh'],
      ['node', '/srv/app/dsh-helper.js', '--profile', 'tui'], ['node', '/usr/local/bin/dsh'],
      ['node', '/usr/local/bin/dsh', 'plugin', '--profile', 'tui', 'add', 'x'], ['node', '/usr/local/bin/dsh', '--profile', 'tui', '--dump-config'],
      ['node', '/usr/local/bin/dsh', '--profile', 'web'], ['node', '/usr/local/bin/dsh', 'acp'], ['dsh', '-a', '-c', 'uptime'],
      ['node', '/usr/local/bin/dsh-tui'], ['/usr/bin/node', '/home/user/.dsh/profiles/dsh-tui/node_modules/@deepseek-harness-tui/dsh-tui/bin/dsh-tui.js'],
      ['node', '/srv/app/lib/host-entry.js'], [42, '/usr/local/bin/dsh', '--profile', 'tui'],
      // a process named dsh is a launcher only on the package entry: not the fleet's bash wrapper, not a bin link
      ['dsh', '--expose-internals', '/usr/local/bin/dsh', '--profile', 'headless'],
      ['dsh', '--expose-internals', '/nix/store/x-dsh/lib/node_modules/@deepseek-ai/dsh/lib/bin.js', '--profile', 'acp'],
      ['dsh', '--expose-internals', '/nix/store/x-dsh/lib/node_modules/@deepseek-ai/dsh/lib/bin.js', '--profile', 'headless', '--dump-config'],
      ['dsh', '/home/user/.dsh/profiles/dsh-tui/node_modules/@deepseek-harness-tui/dsh-tui/lib/types/dsh-adapter/host-entry.js'],
    ]) expect(isDshProcess(argv)).toBe(false)
  })

  it('binds a headless session directory named session-<uuid>', async () => {
    const sessionId = `session-${id}`
    const dir = join(home, 'sessions', '--workspace--', sessionId)
    await mkdir(dir, { recursive: true })
    const path = join(dir, 'session.v4.jsonl.zstd')
    await writeFile(path, z(JSON.stringify({ ...header, id: sessionId }) + '\n'))
    const lock = await open(join(dir, 'session.lock'), 'w')
    try {
      const t = await resolveDshTranscript(me([...DSH_ARGV.slice(0, 3), 'headless', '--session-id', sessionId, 'next']), SELF_OR_ZERO(), probes)
      expect(t.path).toBe(path)
      expect(t.sessionId).toBe(sessionId)
      const d = dshDecoderFor(t)
      oneShot(d, await readDshLog(t))
      expect(d.unavailable()).toBeNull()
    } finally { await lock.close() }
  })

  it('treats headless --session-id and dsh-tui\'s resume variable as explicit resumes, not a new empty chat', async () => {
    const explicit = async (argv: string[], environ: string[]) => {
      const error = await refusal(resolveDshTranscript(me(argv), 0n, { ...probes, environ: async () => environ }))
      expect(error).toBeInstanceOf(DshTranscriptUnavailable)
      expect(error).not.toBeInstanceOf(DshNotStarted)
    }
    const base = [`HOME=${home}`, `DSH_HOME=${home}`]
    await explicit([...DSH_ARGV.slice(0, 3), 'headless', '--session-id', 'session-x', 'next'], base)
    await explicit([...DSH_ARGV.slice(0, 3), 'dsh-tui'], [...base, 'DSH_TUI_RESUME_SESSION=1dacc7bc-68e8-4934-baec-ba181b8251f9'])
    expect(await refusal(resolveDshTranscript(me([...DSH_ARGV.slice(0, 3), 'dsh-tui']), 0n, { ...probes, environ: async () => [...base, 'DSH_TUI_RESUME_SESSION='] }))).toBeInstanceOf(DshNotStarted)
  })

  for (const [name, file, exchanges] of [['headless', 'dsh-headless-0.2.1-rc.5.jsonl', 3], ['dsh-tui', 'dsh-tui-0.17.0-dsh-0.2.1-rc.5.jsonl', 2]] as const) {
    it(`reads a real ${name} session written as one zstd frame per append, through its held lock`, async () => {
      const { readFileSync } = await import('node:fs')
      const rows = readFileSync(new URL(`../fixtures/${file}`, import.meta.url), 'utf8').trimEnd().split('\n')
      const sessionId = (JSON.parse(rows[0]!) as { id: string }).id
      const dir = join(home, 'sessions', '--workspace--', sessionId)
      await mkdir(dir, { recursive: true })
      const path = join(dir, 'session.v4.jsonl.zstd')
      await writeFile(path, Buffer.concat(rows.map(row => z(row + '\n'))))
      const lock = await open(join(dir, 'session.lock'), 'w')
      try {
        const t = await resolveDshTranscript(me(), SELF_OR_ZERO(), probes)
        const d = dshDecoderFor(t)
        const events = replay(oneShot(d, await readDshLog(t)))
        expect(d.unavailable()).toBeNull()
        expect(ofType(events, 'user/message').filter(e => e.data.origin === 'human')).toHaveLength(exchanges)
        expect(ofType(events, 'settings/change').find(e => e.data.key === 'model')?.data.value).toBe('claude-haiku-4-5-20251001')
      } finally { await lock.close() }
    })
  }

  it('rejects a held session whose log links to another session in the same store', () => fixture(async path => {
    const other = join(home, 'sessions', '--workspace--', OTHER)
    await mkdir(other, { recursive: true })
    await writeFile(join(other, 'session.v4.jsonl.zstd'), z(log()))
    await symlink(join(other, 'session.v4.jsonl.zstd'), path)
    const lock = await open(join(path, '..', 'session.lock'), 'w')
    try { await expect(resolveDshTranscript(me(), SELF_OR_ZERO(), probes)).rejects.toBeInstanceOf(DshTranscriptUnavailable) }
    finally { await lock.close() }
  }))

  it('falls back when two sessions are locked even if only one of them has a readable log', () => fixture(async path => {
    await writeFile(path, z(log()))
    const empty = join(home, 'sessions', '--workspace--', OTHER)
    await mkdir(empty, { recursive: true })
    const locks = await Promise.all([open(join(path, '..', 'session.lock'), 'w'), open(join(empty, 'session.lock'), 'w')])
    try { await expect(resolveDshTranscript(me(), SELF_OR_ZERO(), probes)).rejects.toBeInstanceOf(DshTranscriptUnavailable) }
    finally { await Promise.all(locks.map(lock => lock.close())) }
  }))

  it('does not show a new empty chat for a lock-free dsh that started before this process', async () => {
    // a TUI that went idle released its lock; after a restart nothing proves it never held one
    const error = await refusal(resolveDshTranscript([{ pid: process.ppid, argv: DSH_ARGV }], undefined, probes))
    expect(error).toBeInstanceOf(DshTranscriptUnavailable)
    expect(error).not.toBeInstanceOf(DshNotStarted)
  })

  it('treats a dsh that started in the same clock tick as this process as unproven, not new', async () => {
    const sameTick = BigInt(processStartTicks(process.pid)!)
    const error = await refusal(resolveDshTranscript(me(), sameTick, probes))
    expect(error).toBeInstanceOf(DshTranscriptUnavailable)
    expect(error).not.toBeInstanceOf(DshNotStarted)
  })

  it('does not infer an empty chat when this process\'s birth is unknown', async () => {
    const error = await refusal(resolveDshTranscript(me(), null, probes))
    expect(error).toBeInstanceOf(DshTranscriptUnavailable)
    expect(error).not.toBeInstanceOf(DshNotStarted)
  })

  for (const failure of ['environ', 'sessions', 'descriptors', 'gone'] as const) {
    it(`does not choose a peer transcript when a recognized dsh has ${failure}`, () => fixture(first => fixture(async second => {
      await writeFile(first, z(log())); await writeFile(second, z(log()))
      const firstLock = await open(join(first, '..', 'session.lock'), 'w')
      const secondLock = join(second, '..', 'session.lock')
      await writeFile(secondLock, '')
      const child = await holder(secondLock)
      try {
        const info = [{ pid: process.pid, argv: DSH_ARGV }, { pid: child.pid!, argv: DSH_ARGV }]
        // two sessions held: no binding
        await expect(resolveDshTranscript(info, SELF_OR_ZERO(), probes)).rejects.toBeInstanceOf(DshTranscriptUnavailable)
        const broken: DshProbes = {
          ...probes,
          environ: async pid => pid === child.pid && failure === 'environ' ? null : pid === child.pid && failure === 'sessions' ? ['DSH_HOME=relative'] : [`DSH_HOME=${home}`],
          descriptors: async pid => pid === child.pid && failure === 'descriptors' ? null : procProbes.descriptors(pid),
        }
        if (failure === 'gone') await stop(child)
        if (failure === 'gone') expect((await resolveDshTranscript(info, SELF_OR_ZERO(), broken)).path).toBe(first)
        else {
          const error = await refusal(resolveDshTranscript(info, SELF_OR_ZERO(), broken))
          expect(error).toBeInstanceOf(DshTranscriptUnavailable)
          expect(error).not.toBeInstanceOf(DshNotStarted)
        }
      } finally { await stop(child); await firstLock.close() }
    })))
  }

  it('rejects a preferred linked log instead of downgrading to an older plain log', () => fixture(async path => {
    const other = join(home, 'sessions', OTHER)
    await mkdir(other)
    await writeFile(join(other, 'session.v4.jsonl.zstd'), z(log()))
    await symlink(join(other, 'session.v4.jsonl.zstd'), path)
    await writeFile(path.replace('.zstd', ''), log(event('user/message', message('older-plain-A'), 0)))
    const lock = await open(join(path, '..', 'session.lock'), 'w')
    try { await expect(resolveDshTranscript(me(), SELF_OR_ZERO(), probes)).rejects.toBeInstanceOf(DshTranscriptUnavailable) }
    finally { await lock.close() }
  }))
})

describe('locateDsh', () => {
  it('finds a labelled session in the labelled store without any process', async () => {
    const dir = join(home, 'sessions', '--workspace--', id)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'session.v4.jsonl'), log())
    const found = await locateDsh({ worker: 'w', id: 't1', labels: { 'floor.chat.session': id, 'floor.chat.config': home }, cwd: '/workspace' })
    expect(found.kind).toBe('bound')
    if (found.kind !== 'bound') throw new Error('unbound')
    expect(found.ref).toEqual({ harness: 'dsh', path: join(dir, 'session.v4.jsonl'), sessionId: id, configDir: home, cwd: '/workspace' })
    expect((await locateDsh({ worker: 'w', id: 't1', labels: { 'floor.chat.session': OTHER, 'floor.chat.config': home } })).kind).toBe('unavailable')
  })

  it('reports no binding for a terminal with no dsh in front', async () => {
    expect(await locateDsh({ worker: 'w', id: 't1', pid: process.pid, argv: ['node', 'vitest'] })).toEqual({ kind: 'unavailable', reason: 'no locked session' })
  })
})

/** A start tick at or after this process's own birth would make an unlocked dsh "fresh"; the specs that bind pass this. */
function SELF_OR_ZERO(): bigint { return BigInt(processStartTicks(process.pid) ?? '0') }
