// The approval flow through ChatService with the real hub (chat-approvals' ChatApprovals, via chatApprovals()) and the
// real relay run as Claude Code runs a command hook: exec form, the event on stdin, the answer on stdout.
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import type { ChatEvent } from '@factory-floor/chat-model/api'
import type { HarnessReader } from '@factory-floor/chat-model/reader'
import { createClaudeReader } from '@factory-floor/chat-reader-claude'

import { chatApprovals } from '../src/approvals.ts'
import { ChatService } from '../src/service.ts'
import { FakeHc, claudeHome, cleanup, term, tempRoot, waitFor } from './helpers.ts'

interface CommandHook { command: string; args: string[] }

const fixtures = fileURLToPath(new URL('../../approvals/fixtures/', import.meta.url))
const events = (name: string) => readFileSync(join(fixtures, name), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)
const writeEvent = events('claude-hook-events-2.1.330.jsonl').find((e) => e['tool_name'] === 'Write')!
const bashEvent = (command: string) => ({ ...writeEvent, tool_name: 'Bash', tool_input: { command, description: 'Run a probe' } })

/** Runs the hook as Claude does and gives what it printed (null for nothing) and its exit code. */
function ask(hook: CommandHook, event: unknown): Promise<{ answer: unknown; code: number | null }> {
  const child = spawn(hook.command, hook.args, {
    env: { PATH: process.env['PATH'] ?? '/usr/bin:/bin', HOME: process.env['HOME'] ?? '/tmp' },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  cleanup(() => { if (child.exitCode === null) child.kill() })
  let stdout = ''
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk })
  child.stdin.on('error', () => undefined)
  child.stdin.end(JSON.stringify(event))
  return new Promise((resolve) => child.on('close', (code) => resolve({ answer: stdout.trim() === '' ? null : JSON.parse(stdout), code })))
}

function setup(extra: { graceMs?: number } = {}) {
  const hc = new FakeHc()
  const home = claudeHome()
  const stateDir = join(tempRoot('ffc7s-'), 'state')
  const logs: string[] = []
  const service = new ChatService({
    hc,
    readers: [createClaudeReader({ home: home.root, procRoot: home.procRoot, env: {} }) as HarnessReader],
    approvals: chatApprovals({ runtimeDir: null, ...extra }),
    stateDir,
    follow: { pollMs: 15, watch: false, lingerMs: 200, relocateMs: 40 },
    log: (l) => logs.push(l),
  })
  cleanup(() => service.close())
  hc.snapshot([term()])
  const seen: ChatEvent[] = []
  cleanup(service.follow('w1', (e) => seen.push(e)))
  return { hc, home, service, stateDir, logs, seen }
}

async function launch(service: ChatService, home: ReturnType<typeof claudeHome>): Promise<{ argv: string[]; hook: CommandHook; settings: string }> {
  const out = await service.prepareLaunch({ argv: ['claude'], cwd: home.cwd, env: { CLAUDE_CONFIG_DIR: home.configDir }, worker: 'w1', version: '2.1.331' })
  const settings = out.argv[out.argv.indexOf('--settings') + 1]!
  const parsed = JSON.parse(readFileSync(settings, 'utf8')) as { hooks: { PermissionRequest: { hooks: CommandHook[] }[] } }
  return { argv: out.argv, hook: parsed.hooks.PermissionRequest.at(-1)!.hooks[0]!, settings }
}

const cardsOf = (seen: ChatEvent[]) => seen.filter((e) => e.type === 'approvals').at(-1)

describe('approvals through ChatService (real hub, real relay)', () => {
  it('launch gets a private --settings in <stateDir>/approvals beside --session-id', async () => {
    const { service, home, stateDir } = setup()
    const { argv, settings } = await launch(service, home)
    expect(argv[0]).toBe('claude')
    expect(argv).toContain('--session-id')
    expect(settings.startsWith(join(stateDir, 'approvals') + '/')).toBe(true)
  })

  it('a held Bash request becomes an approvals event and a card; allow answers the relay with allow', async () => {
    const { service, home, seen } = setup()
    const { hook } = await launch(service, home)
    const asked = ask(hook, bashEvent('echo ff-approval-probe'))
    const ev = await waitFor(() => { const e = cardsOf(seen); return e?.type === 'approvals' && e.approvals.length === 1 ? e : undefined }, 6_000, 'a held card')
    const card = ev.type === 'approvals' ? ev.approvals[0]! : undefined
    expect(card).toMatchObject({ worker: 'w1', tool: 'Bash' })
    expect(card!.body).toContain('echo ff-approval-probe')
    expect((await service.snapshot('w1')).approvals).toEqual([card])
    await service.answer('w1', card!.id, 'allow')
    const { answer, code } = await asked
    expect(code).toBe(0)
    expect(answer).toEqual({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } })
    await waitFor(() => { const e = cardsOf(seen); return e?.type === 'approvals' && e.approvals.length === 0 ? e : undefined })
  })

  it('deny answers with interrupt and a message that names factory-floor', async () => {
    const { service, home, seen } = setup()
    const { hook } = await launch(service, home)
    const asked = ask(hook, bashEvent('rm -rf /tmp/nothing'))
    const ev = await waitFor(() => { const e = cardsOf(seen); return e?.type === 'approvals' && e.approvals.length === 1 ? e : undefined }, 6_000, 'a held card')
    await service.answer('w1', ev.type === 'approvals' ? ev.approvals[0]!.id : '', 'deny')
    const { answer } = await asked
    expect(answer).toMatchObject({ hookSpecificOutput: { decision: { behavior: 'deny', interrupt: true, message: expect.stringContaining('factory-floor') } } })
  })

  it('a status leaving blocked releases the held request back to the terminal (no decision)', async () => {
    const { service, home, hc, seen } = setup({ graceMs: 0 })
    const { hook } = await launch(service, home)
    hc.status('t1', 'working')
    const asked = ask(hook, bashEvent('echo held'))
    await waitFor(() => { const e = cardsOf(seen); return e?.type === 'approvals' && e.approvals.length === 1 ? e : undefined }, 6_000, 'a held card')
    hc.status('t1', 'blocked', { kind: 'permission' })
    hc.status('t1', 'working')
    const { answer } = await asked
    expect(answer).toEqual({})
  })

  it('SessionStart(clear) told by the hook rebinds the worker', async () => {
    const { service, home, logs } = setup()
    const { settings } = await launch(service, home)
    const told = JSON.parse(readFileSync(settings, 'utf8')) as { hooks: Record<string, { matcher?: string; hooks: CommandHook[] }[]> }
    const clear = told.hooks['SessionStart']?.find((h) => h.matcher === 'clear')?.hooks[0]
    expect(clear).toBeDefined()
    const event = events('claude-result-hooks-2.1.330.jsonl').find((e) => e['hook_event_name'] === 'SessionStart' && e['source'] === 'clear')!
    await ask(clear!, event)
    await waitFor(() => logs.some((l) => l.includes('rebinding w1: the agent cleared its context')) || undefined, 6_000, 'the rebind')
  })
})
