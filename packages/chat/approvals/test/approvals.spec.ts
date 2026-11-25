// ChatApprovals, the side the chat service injects: launch decoration with its version gate, cards, answers,
// release and the told turns and commands.
import { chmodSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import type { LaunchPlan } from '@factory-floor/chat-model/reader'

import { ChatApprovals, toApprovalCard, type ChatApprovalsOptions } from '../src/approvals.ts'
import { cachedVersionReader, meetsMinVersion, parseVersion, readVersion } from '../src/version.ts'
import { ask, fixture, tempRoot, type CommandHook } from './helpers.ts'

const made: ChatApprovals[] = []
afterEach(() => {
  for (const approvals of made.splice(0)) approvals.stop()
})
function approvalsWith(options: Partial<ChatApprovalsOptions> = {}) {
  const approvals = new ChatApprovals({ dir: join(tempRoot(), 'approvals'), runtimeDir: null, log: () => undefined, ...options })
  made.push(approvals)
  return approvals
}
const plan = (argv: string[]): LaunchPlan => ({ argv, env: { PATH: '/nonexistent' }, cwd: '/tmp' })
const hookOf = (argv: string[]): CommandHook => {
  const settings = JSON.parse(readFileSync(argv[argv.indexOf('--settings') + 1]!, 'utf8')) as { hooks: { PermissionRequest: { hooks: CommandHook[] }[] } }
  return settings.hooks.PermissionRequest.at(-1)!.hooks[0]!
}
const waitFor = async (test: () => boolean, ms = 3_000) => {
  const until = Date.now() + ms
  while (!test()) {
    if (Date.now() > until) throw new Error('timed out')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

describe('decorateLaunch', () => {
  it('adds the private --settings right after claude for a version that takes the hook, and keeps the rest', async () => {
    const approvals = approvalsWith({ version: async () => '2.1.331' })
    const given = plan(['/nix/store/x-claude-code/bin/claude', '--session-id', 'u1', '--model', 'haiku'])
    const out = await approvals.decorateLaunch(given, { worker: 'w1' })
    expect(out.argv[0]).toBe(given.argv[0])
    expect(out.argv[1]).toBe('--settings')
    expect(out.argv.slice(3)).toEqual(['--session-id', 'u1', '--model', 'haiku'])
    expect(out.env).toEqual(given.env)
    expect(out.cwd).toBe(given.cwd)
    expect(given.argv).toHaveLength(5)
  })

  it('leaves another harness, an old or unknown version and a failing version read as they are', async () => {
    const versions: string[] = []
    const approvals = approvalsWith({ version: async (command) => { versions.push(command); return command.endsWith('old/claude') ? '2.1.285' : null } })
    for (const argv of [['codex', '--model', 'o3'], ['/old/claude'], ['claude']]) {
      const given = plan(argv)
      expect(await approvals.decorateLaunch(given, { worker: 'w1' })).toBe(given)
    }
    expect(versions).toEqual(['/old/claude', 'claude'])
    const throwing = approvalsWith({ version: async () => { throw new Error('boom') } })
    const given = plan(['claude'])
    expect(await throwing.decorateLaunch(given, { worker: 'w1' })).toBe(given)
    expect(await throwing.decorateLaunch(plan([]), { worker: 'w1' })).toEqual(plan([]))
  })

  it('decorates a wrapper launch only where the caller says the agent\'s arguments start, with its version', async () => {
    const versions: string[] = []
    const approvals = approvalsWith({ version: async (command) => { versions.push(command); return '24.18.0' } })
    const wrapped = plan(['node', '/opt/fake-claude.mjs', '--session-id', 'u2'])
    // node's own version is never read as Claude's
    expect(await approvals.decorateLaunch(wrapped, { worker: 'w1', harness: 'claude' })).toBe(wrapped)
    expect(await approvals.decorateLaunch(wrapped, { worker: 'w1', harness: 'claude', argStart: 2 })).toBe(wrapped)
    expect(versions).toEqual([])
    const out = await approvals.decorateLaunch(wrapped, { worker: 'w1', harness: 'claude', argStart: 2, version: '2.1.331' })
    expect(out.argv.slice(0, 3)).toEqual(['node', '/opt/fake-claude.mjs', '--settings'])
    expect(out.argv.slice(4)).toEqual(['--session-id', 'u2'])
    const explicitNull = plan(['claude'])
    expect(await approvals.decorateLaunch(explicitNull, { worker: 'w1', version: null })).toBe(explicitNull)
  })

  it('never decorates once stopped', async () => {
    const approvals = approvalsWith({ version: async () => '2.1.331' })
    approvals.stop()
    const given = plan(['claude'])
    expect((await approvals.decorateLaunch(given, { worker: 'w1' })).argv).toEqual(['claude'])
  })
})

describe('cards, answers and release', () => {
  it('turns held requests into chat cards, tells each change, and answers by id', async () => {
    const changes: string[] = []
    let now = 50_000
    const approvals = approvalsWith({ now: () => now, onChange: (worker) => changes.push(worker) })
    const out = await approvals.decorateLaunch(plan(['claude']), { worker: 'w1', version: '2.1.331' })
    const hook = hookOf(out.argv)
    const event = fixture('claude-hook-events-2.1.330.jsonl').find((entry) => entry['tool_name'] === 'Edit')!
    const asked = ask(hook, event)
    await waitFor(() => approvals.cards('w1').length === 1)
    const [card] = approvals.cards('w1')
    expect(card).toEqual({ id: expect.stringMatching(/^[0-9a-f]{16}$/), worker: 'w1', tool: 'Edit', title: 'Edit file', body: 'notes.txt\n- line two\n+ line 2 (edited)', at: 50_000 })
    expect(changes).toEqual(['w1'])
    expect(approvals.answer('w1', 'f'.repeat(16), 'allow')).toBe(false)
    expect(approvals.answer('w1', card!.id, 'deny')).toBe(true)
    expect(await asked.answer()).toMatchObject({ hookSpecificOutput: { decision: { behavior: 'deny' } } })
    expect(changes).toEqual(['w1', 'w1'])
    expect(approvals.cards('w1')).toEqual([])
    // released when the status leaves blocked, once the grace has passed
    const again = ask(hook, event)
    await waitFor(() => approvals.cards('w1').length === 1)
    expect(approvals.release('w1', 'status working')).toBe(0)
    now += 3_000
    expect(approvals.release('w1', 'status working')).toBe(1)
    expect(await again.answer()).toEqual({})
    // forgotten: the worker's launch gets no decision any more
    approvals.forget('w1')
    expect(await ask(hook, event).answer()).toBeNull()
  })

  it('tells the turns and commands the hook told, and the mode it was in', async () => {
    const turns: string[] = []
    const commands: string[] = []
    const approvals = approvalsWith({ onTurn: (worker, turn) => turns.push(`${worker} ${turn.turn}`), onCommand: (worker, command) => commands.push(`${worker} ${command.name}`) })
    const hook = hookOf((await approvals.decorateLaunch(plan(['claude']), { worker: 'w9', version: '2.1.331' })).argv)
    for (const event of fixture('claude-result-hooks-2.1.330.jsonl')) await ask(hook, event).answer()
    expect(turns).toEqual(['w9 began'])
    expect(commands).toEqual(['w9 hello', 'w9 compact', 'w9 clear'])
    expect(approvals.toldMode('w9')).toMatchObject({ mode: 'acceptEdits' })
  })

  it('builds a card body as the dialog draws it, words over the command', () => {
    expect(toApprovalCard('w1', { id: 'i', kind: 'claude', command: 'ls', description: 'List', tool: 'Bash', title: 'Bash command', at: 7 }))
      .toEqual({ id: 'i', worker: 'w1', tool: 'Bash', title: 'Bash command', body: 'List\nls', at: 7 })
  })
})

describe('versions', () => {
  it('reads the first dotted version and compares it part by part', () => {
    expect(parseVersion('2.1.331 (Claude Code)\n')).toBe('2.1.331')
    expect(parseVersion('codex-cli 0.169.0')).toBe('0.169.0')
    expect(parseVersion('no version')).toBeNull()
    expect(meetsMinVersion('2.1.286', '2.1.286')).toBe(true)
    expect(meetsMinVersion('2.1.331', '2.1.286')).toBe(true)
    expect(meetsMinVersion('2.1.285', '2.1.286')).toBe(false)
    expect(meetsMinVersion('2.2', '2.1.286')).toBe(true)
    expect(meetsMinVersion('10.0.0', '2.1.286')).toBe(true)
  })

  it('runs a program\'s --version with a time limit, and gives null when it cannot', async () => {
    const root = tempRoot()
    const good = join(root, 'claude')
    writeFileSync(good, '#!/bin/sh\n[ "$1" = --version ] && echo "2.1.331 (Claude Code)"\n')
    chmodSync(good, 0o755)
    const slow = join(root, 'slow')
    writeFileSync(slow, '#!/bin/sh\nsleep 5\n')
    chmodSync(slow, 0o755)
    expect(await readVersion(good, { PATH: '/usr/bin:/bin' })).toBe('2.1.331')
    expect(await readVersion('claude', { PATH: `${root}:/usr/bin:/bin` })).toBe('2.1.331')
    expect(await readVersion(join(root, 'missing'))).toBeNull()
    expect(await readVersion(slow, { PATH: '/usr/bin:/bin' }, 200)).toBeNull()
  })

  it('caches a read per program and PATH for its time to live', async () => {
    let now = 0
    let reads = 0
    const read = cachedVersionReader(1_000, () => now, async () => { reads++; return '2.1.331' })
    await Promise.all([read('claude', { PATH: '/a' }), read('claude', { PATH: '/a' })])
    expect(reads).toBe(1)
    await read('claude', { PATH: '/b' })
    expect(reads).toBe(2)
    now = 1_000
    await read('claude', { PATH: '/a' })
    expect(reads).toBe(3)
  })
})
