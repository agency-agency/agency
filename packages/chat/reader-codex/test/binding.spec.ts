// The Codex binding: Ovis's rollout-name, interactive-header and store-containment specs (server/codex.test.ts
// @741a7f1d, fixture codex-rollout-headers.json), and the locate order (label, open rollout, resume, header time) over
// temp stores. This test process stands in for the Codex: it opens the rollout itself, and its argv is injected.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { open } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  codexHomeOf, codexRolloutPath, findRolloutByThread, interactiveCodexRollout, isCodexProcess, locateCodex, procProbes,
  resumedThread, rolloutInsideStore, rolloutThread,
} from '../src/index.ts'
import type { CodexProbes } from '../src/index.ts'

const headers = JSON.parse(readFileSync(new URL('../fixtures/codex-rollout-headers.json', import.meta.url), 'utf8')) as {
  cases: { name: string; file: string; interactive: boolean; payload: Record<string, unknown> }[]
}
const T1 = '01a0d000-0000-7000-8000-000000000001'
const T2 = '01a0d000-0000-7000-8000-000000000002'
const day = (ms: number) => { const d = new Date(ms); return [String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')] }
const stamp = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace(/:/g, '-')

let root: string
let home: string
let work: string
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'ff-codex-')))
  home = join(root, 'codex')
  work = join(root, 'work')
  mkdirSync(join(home, 'sessions'), { recursive: true })
  mkdirSync(work)
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

/** Write a rollout for `thread` started at `ms` in `cwd`; returns its path. */
function rollout(thread: string, ms: number, cwd = work, payload: Record<string, unknown> = {}): string {
  const dir = join(home, 'sessions', ...day(ms))
  mkdirSync(dir, { recursive: true })
  const path = join(dir, `rollout-${stamp(ms)}-${thread}.jsonl`)
  writeFileSync(path, JSON.stringify({ type: 'session_meta', timestamp: new Date(ms).toISOString(), payload: { id: thread, session_id: thread, timestamp: new Date(ms).toISOString(), cwd, source: 'cli', thread_source: 'user', ...payload } }) + '\n')
  return path
}
const CODEX_ARGV = ['/nix/store/x-codex-0.169.0/libexec/codex/bin/codex']
function fake(started: number | null, argv = CODEX_ARGV): CodexProbes {
  return { ...procProbes, environ: async () => [`HOME=${root}`, `CODEX_HOME=${home}`], argv: async () => argv, startedAt: () => started, below: async () => [] }
}
const probe = (extra: Record<string, unknown> = {}) => ({ worker: 'w', id: 't1', pid: process.pid, cwd: work, argv: CODEX_ARGV, ...extra })

describe('Codex rollout identity (Ovis rules)', () => {
  it('takes each fixture rollout header as the shared table says', () => {
    const dir = join(home, 'sessions', '2026', '10', '20')
    mkdirSync(dir, { recursive: true })
    return Promise.all(headers.cases.map(async (c) => {
      const path = join(dir, c.file)
      writeFileSync(path, `${JSON.stringify({ type: 'session_meta', payload: c.payload }).replaceAll('"{{CWD}}"', JSON.stringify(root))}\n`)
      expect([c.name, interactiveCodexRollout(c.payload, c.file)]).toEqual([c.name, c.interactive])
      expect([c.name, await codexRolloutPath(path, home)]).toEqual([c.name, c.interactive ? path : null])
    }))
  })

  it('matches present rollout identities to the canonical file name UUID', () => {
    const thread = '01a0d000-0000-7000-8000-0000000000bb'
    const other = '01a0d000-0000-7000-8000-0000000000cc'
    const name = `rollout-2026-10-20T09-00-00-${thread}.jsonl`
    const interactive = (payload: unknown, file = name) => interactiveCodexRollout(payload, file)
    expect(interactive({ id: thread, session_id: thread })).toBe(true)
    expect(interactive({ id: thread.toUpperCase(), session_id: thread }, name.toUpperCase().replace('.JSONL', '.jsonl'))).toBe(true)
    expect(interactive({ id: other, session_id: thread })).toBe(false)
    expect(interactive({ id: thread, session_id: other })).toBe(false)
    expect(interactive({ session_id: other })).toBe(false)
    expect(interactive({ id: thread, source: 'exec' })).toBe(false)
    expect(interactive({ id: thread, parent_thread_id: other })).toBe(false)
    expect(rolloutThread(`/x/${name}`)).toBe(thread)
    expect(rolloutThread(`/x/rollout-2026-10-20T09-00-00-${thread}_${other}.jsonl`)).toBe(thread)
    expect(rolloutThread('/x/notes.jsonl')).toBeNull()
  })

  it('keeps rollouts inside the store, refusing links out and sibling prefixes', async () => {
    const inside = rollout(T1, Date.now())
    expect(await codexRolloutPath(inside, home)).toBe(inside)
    expect(rolloutInsideStore(join(home, 'sessions'), join(home, 'sessions-old', 'x.jsonl'))).toBe(false)
    const outside = join(root, `rollout-2026-10-20T09-00-00-${T2}.jsonl`)
    writeFileSync(outside, JSON.stringify({ type: 'session_meta', payload: { id: T2 } }) + '\n')
    const link = join(home, 'sessions', `rollout-2026-10-20T09-00-00-${T2}.jsonl`)
    symlinkSync(outside, link)
    expect(await codexRolloutPath(link, home)).toBeNull()
    const notMeta = join(home, 'sessions', 'rollout-2026-10-20T09-00-00-01a0d000-0000-7000-8000-000000000009.jsonl')
    writeFileSync(notMeta, '{"type":"event_msg","payload":{}}\n')
    expect(await codexRolloutPath(notMeta, home)).toBeNull()
  })

  it('reads the store from the process environment for certain only', () => {
    expect(codexHomeOf(['HOME=/u', 'CODEX_HOME=/w/codex'])).toBe('/w/codex')
    expect(codexHomeOf(['HOME=/u'])).toBe('/u/.codex')
    expect(codexHomeOf(['HOME=/u', 'CODEX_HOME='])).toBe('/u/.codex')
    expect(codexHomeOf(['HOME=/u', 'CODEX_HOME=relative'])).toBeNull()
    expect(codexHomeOf(['HOME=relative'])).toBeNull()
    expect(codexHomeOf([])).toBeNull()
  })

  it('tells a Codex session process from other programs and non-session subcommands', () => {
    for (const argv of [CODEX_ARGV, ['codex'], ['codex', '--model', 'gpt-5.5'], ['codex', 'resume', T1], ['codex', 'fix the bug'], ['node', '/usr/lib/node_modules/@openai/codex/bin/codex.js']]) expect(isCodexProcess(argv)).toBe(true)
    for (const argv of [['codex', 'login'], ['codex', 'exec', 'x'], ['codex', 'app-server'], ['codex', '--version'], ['codex', 'mcp', 'list'], ['vim', 'codex'], ['node', 'server.js', 'codex'], [1, 'codex']]) expect(isCodexProcess(argv)).toBe(false)
    expect(resumedThread(['codex', 'resume', T1.toUpperCase()])).toBe(T1)
    expect(resumedThread(['codex', 'resume', '--last'])).toBeNull()
  })

  it('finds a thread\'s rollout by name, today\'s folders first and then the whole store', async () => {
    const recent = rollout(T1, Date.now())
    const old = rollout(T2, Date.parse('2025-01-02T03:04:05Z'))
    expect(await findRolloutByThread(home, T1)).toBe(recent)
    expect(await findRolloutByThread(home, T2)).toBe(old)
    expect(await findRolloutByThread(home, '01a0d000-0000-7000-8000-0000000000ff')).toBeNull()
    expect(await findRolloutByThread(home, 'not-a-uuid')).toBeNull()
  })
})

describe('locateCodex', () => {
  it('binds the one rollout the Codex holds open, whatever its header time', async () => {
    const path = rollout(T1, Date.now() - 3_600_000)
    rollout(T2, Date.now() - 60_000)
    const held = await open(path, 'r')
    try {
      const found = await locateCodex(probe(), fake(Date.now() - 1_000))
      expect(found).toEqual({ kind: 'bound', by: 'open-rollout', ref: { harness: 'codex', path, sessionId: T1, configDir: home, cwd: work } })
    } finally { await held.close() }
  })

  it('binds the rollout its managed app-server daemon holds (codex 0.169.0: the TUI itself holds none)', async () => {
    const path = rollout(T1, Date.now())
    // the daemon stands in as a child that holds the rollout open; it is below the TUI, in a group of its own
    const child = spawn(process.execPath, ['-e', 'require("node:fs").openSync(process.argv[1], "r"); process.stdout.write("ready\\n"); setInterval(() => {}, 60000)', path], { stdio: ['ignore', 'pipe', 'ignore'] })
    await new Promise<void>((done) => child.stdout!.once('data', () => done()))
    try {
      const daemon = { pid: child.pid!, argv: ['/nix/store/x-codex-0.169.0/libexec/codex/bin/codex', 'app-server', '--listen', 'unix://', '--managed-daemon'] }
      const probes: CodexProbes = { ...fake(Date.now() - 5_000), descriptors: (pid) => procProbes.descriptors(pid === process.pid ? -1 : pid), below: async () => [daemon] }
      expect(await locateCodex(probe(), probes)).toMatchObject({ kind: 'bound', by: 'open-rollout', ref: { path, sessionId: T1 } })
    } finally { child.kill() }
  })

  it('picks, among the rollouts a shared daemon holds, the one begun in this folder after this Codex started', async () => {
    const start = Date.now() - 10_000
    const other = await open(rollout(T2, start - 3_600_000), 'r') // another TUI's thread, served by the same daemon
    const mine = rollout(T1, start + 1_000)
    const held = await open(mine, 'r')
    try { expect(await locateCodex(probe(), fake(start))).toMatchObject({ kind: 'bound', by: 'open-rollout', ref: { path: mine } }) }
    finally { await other.close(); await held.close() }
  })

  it('refuses two open rollouts instead of choosing one', async () => {
    const a = await open(rollout(T1, Date.now()), 'r')
    const b = await open(rollout(T2, Date.now()), 'r')
    try { expect(await locateCodex(probe(), fake(Date.now()))).toEqual({ kind: 'unavailable', reason: 'more than one open rollout' }) }
    finally { await a.close(); await b.close() }
  })

  it('falls back to the one rollout of the folder begun after the Codex started, and refuses two', async () => {
    const start = Date.now() - 10_000
    rollout(T2, start - 3_600_000) // older: another session of this folder
    rollout('01a0d000-0000-7000-8000-000000000003', start + 1_000, join(root, 'elsewhere')) // another folder
    expect(await locateCodex(probe(), fake(start))).toEqual({ kind: 'not-started' })
    const mine = rollout(T1, start + 500)
    expect(await locateCodex(probe(), fake(start))).toEqual({ kind: 'bound', by: 'header', ref: { harness: 'codex', path: mine, sessionId: T1, configDir: home, cwd: work } })
    rollout('01a0d000-0000-7000-8000-000000000004', start + 2_000)
    expect(await locateCodex(probe(), fake(start))).toEqual({ kind: 'unavailable', reason: 'more than one rollout since the start' })
  })

  it('binds a labelled thread first, and the thread a resume names before the header fallback', async () => {
    const labelled = rollout(T2, Date.parse('2025-05-05T05:05:05Z'))
    expect(await locateCodex(probe({ labels: { 'floor.chat.session': T2, 'floor.chat.config': home } }), fake(Date.now()))).toMatchObject({ kind: 'bound', by: 'label', ref: { path: labelled, sessionId: T2 } })
    const resumed = rollout(T1, Date.parse('2025-06-06T06:06:06Z'))
    const argv = [...CODEX_ARGV, 'resume', T1]
    expect(await locateCodex(probe({ argv }), fake(Date.now(), argv))).toMatchObject({ kind: 'bound', by: 'resume', ref: { path: resumed } })
  })

  it('binds nothing for a terminal with no Codex in front', async () => {
    expect(await locateCodex(probe({ argv: ['fish'] }), fake(Date.now(), ['fish']))).toEqual({ kind: 'unavailable', reason: 'no codex in front' })
    expect(await locateCodex({ worker: 'w', id: 't1' }, fake(Date.now()))).toEqual({ kind: 'unavailable', reason: 'no pid' })
  })
})
