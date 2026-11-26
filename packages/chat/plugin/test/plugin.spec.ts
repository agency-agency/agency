// The chat plugin through Cordis, on stand-in `hc` and `store` services: named exports only, one ChatService on one hc
// subscription, and the floor's launch seam (resolution 17) driven through the real `ctx.waterfall` and `ctx.emit`:
// `--session-id` and the private approval hook on a Claude launch, `{sessionId}` recipes, wrappers, a failing decorate
// that never fails the launch, the bind on `floor/worker-started`, and the forget on `floor/worker-ended`.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { ChatService } from '@factory-floor/chat'
import type { WorkerLaunch, WorkerView } from '@factory-floor/floor/runtime-types'
import { finishArgv } from '../../../floor/src/executor/recipes.ts'
import * as plugin from '../src/index.ts'
import { ChatLaunches, isNodeWrapper, refOfView, resumes } from '../src/launch.ts'
import { FakeHcService, terminal } from './fixtures/fake-hc.ts'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const dirs: string[] = []
const fibers: { dispose(): Promise<unknown> }[] = []
afterEach(async () => {
  for (const fiber of fibers.splice(0).reverse()) await fiber.dispose()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ff-chat-plugin-'))
  dirs.push(dir)
  return dir
}

/** A `claude` that answers only `--version`, so the approval hub's version gate passes without a real Claude. */
function fakeClaudeBin(dir: string): string {
  mkdirSync(join(dir, 'bin'), { recursive: true })
  const bin = join(dir, 'bin', 'claude')
  writeFileSync(bin, '#!/bin/sh\necho "2.1.331 (Claude Code)"\n')
  chmodSync(bin, 0o755)
  return bin
}

interface Floor {
  ctx: Context
  hc: FakeHcService
  stateDir: string
  chat: ChatService
}

async function floor(config: plugin.ConfigInput = {}, terminals = [terminal('t9', 'w1')]): Promise<Floor> {
  const stateDir = scratch()
  const hc = new FakeHcService(terminals)
  const ctx = new Context()
  const standIns = ctx.plugin({ name: 'stand-ins', apply: (child: Context) => { child.provide('hc', hc); child.provide('store', { stateDir }) } })
  await standIns.await()
  const fiber = ctx.plugin(plugin, { web: false, client: false, ...config })
  await fiber.await()
  fibers.push(standIns, fiber)
  const chat = ctx.get('chat') as ChatService | undefined
  if (!chat) throw new Error('the chat plugin did not provide ctx.chat')
  await new Promise((resolve) => setTimeout(resolve, 0))
  return { ctx, hc, stateDir, chat }
}

function launchOf(argv: string[], extra: Partial<WorkerLaunch> = {}): WorkerLaunch {
  return { argv, env: {}, cwd: '/tmp/work', recipe: 'r', harness: 'claude', worker: 'w1', binding: {}, ...extra }
}

/** Runs the floor's waterfall as the composition does: the executor's run is the innermost `next`. */
async function runLaunch(ctx: Context, launch: WorkerLaunch): Promise<{ ran: number; argv: string[] | undefined }> {
  let ran = 0
  let argv: string[] | undefined
  await ctx.waterfall('floor/worker-launch', launch, async () => {
    ran++
    argv = finishArgv(launch.argv, launch.binding.sessionId)
  })
  return { ran, argv }
}

async function until<T>(read: () => T | undefined, ms = 5000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const value = read()
    if (value !== undefined) return value
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

describe('the chat plugin', () => {
  it('exports name, inject, Config and apply, and no default', () => {
    expect(plugin).not.toHaveProperty('default')
    expect(plugin.name).toBe('chat')
    expect(plugin.inject).toEqual(['hc', 'store'])
    expect(plugin.Config({})).toEqual({
      readers: ['claude', 'codex', 'dsh', 'opencode'], approvals: true, caller: 'floor:chat', web: true, base: '/chat', client: true, allowedHosts: [], livePollMs: 1000,
    })
  })

  it('provides ctx.chat over one subscription of ctx.hc, in <store>/chat, and lets go of it on dispose', async () => {
    const { ctx, hc, stateDir, chat } = await floor()
    expect(chat).toBeInstanceOf(ChatService)
    expect(hc.subscribes).toBe(1)
    expect(existsSync(join(stateDir, 'chat'))).toBe(true)
    expect(chat.workers().map((card) => [card.worker, card.id])).toEqual([['w1', 't9']])
    await fibers.pop()!.dispose()
    expect(hc.unsubscribes).toBe(1)
    expect(ctx.get('chat')).toBeUndefined()
  })

  it('refuses an unknown reader id at start, and provides nothing', async () => {
    const stateDir = scratch()
    const ctx = new Context()
    const standIns = ctx.plugin({ name: 'stand-ins', apply: (child: Context) => { child.provide('hc', new FakeHcService()); child.provide('store', { stateDir }) } })
    await standIns.await()
    const fiber = ctx.plugin(plugin, { web: false, client: false, readers: ['claude', 'nope'] })
    await fiber.await().catch(() => {})
    fibers.push(standIns, fiber)
    expect(ctx.get('chat')).toBeUndefined()
  })
})

describe('floor/worker-launch', () => {
  it('adds --session-id after a Claude argv0 and the private --settings hook, and puts the transcript on the binding', async () => {
    const { ctx, stateDir } = await floor()
    const bin = fakeClaudeBin(scratch())
    const config = join(scratch(), 'claude-config')
    const launch = launchOf([bin, '-p', 'hello'], { env: { CLAUDE_CONFIG_DIR: config } })
    const { ran, argv } = await runLaunch(ctx, launch)
    expect(ran).toBe(1)
    expect(argv?.[0]).toBe(bin)
    const sessionId = argv![argv!.indexOf('--session-id') + 1]!
    expect(sessionId).toMatch(UUID)
    const settings = argv!.indexOf('--settings')
    expect(settings).toBeGreaterThan(0)
    const file = argv![settings + 1]!
    expect(file.startsWith(join(stateDir, 'chat', 'approvals'))).toBe(true)
    expect(Object.keys((JSON.parse(readFileSync(file, 'utf8')) as { hooks: Record<string, unknown> }).hooks)).toContain('PermissionRequest')
    expect(argv!.slice(-2)).toEqual(['-p', 'hello'])
    expect(launch.binding).toEqual({ sessionId, transcriptPath: join(config, 'projects', '-tmp-work', `${sessionId}.jsonl`), configDir: config })
  })

  it('with approvals off, adds only --session-id', async () => {
    const { ctx } = await floor({ approvals: false })
    const launch = launchOf(['claude', '-p', 'hi'], { env: { CLAUDE_CONFIG_DIR: '/tmp/cfg' } })
    const { argv } = await runLaunch(ctx, launch)
    expect(argv).toEqual(['claude', '--session-id', launch.binding.sessionId, '-p', 'hi'])
    expect(launch.binding.configDir).toBe('/tmp/cfg')
  })

  it('gives a {sessionId} recipe its session id on the binding and leaves the placeholder for the executor', async () => {
    const { ctx } = await floor({ approvals: false })
    const launch = launchOf(['claude', '--session-id', '{sessionId}', '-p', 'hi'], { env: { CLAUDE_CONFIG_DIR: '/tmp/cfg' } })
    const { ran, argv } = await runLaunch(ctx, launch)
    expect(ran).toBe(1)
    expect(launch.argv).toContain('{sessionId}')
    const sessionId = launch.binding.sessionId!
    expect(sessionId).toMatch(UUID)
    expect(argv).toEqual(['claude', '--session-id', sessionId, '-p', 'hi'])
    expect(launch.binding.transcriptPath).toBe(join('/tmp/cfg', 'projects', '-tmp-work', `${sessionId}.jsonl`))
  })

  it('gives a {sessionId} recipe of a harness with no reader a session id too, so finishArgv never refuses it', async () => {
    const { ctx } = await floor({ approvals: false })
    const launch = launchOf(['my-agent', '--thread', '{sessionId}'], { harness: 'custom' })
    const { ran, argv } = await runLaunch(ctx, launch)
    expect(ran).toBe(1)
    expect(argv).toEqual(['my-agent', '--thread', launch.binding.sessionId])
    expect(launch.binding.transcriptPath).toBeUndefined()
  })

  it('decorates a node wrapper of a Claude harness after its script', async () => {
    const { ctx } = await floor({ approvals: false })
    const launch = launchOf(['/nix/store/x-node/bin/node', '/ff/fake-claude.mjs', '-p', 'hi'])
    const { argv } = await runLaunch(ctx, launch)
    expect(argv).toEqual(['/nix/store/x-node/bin/node', '/ff/fake-claude.mjs', '--session-id', launch.binding.sessionId, '-p', 'hi'])
  })

  it('leaves a resumed launch its session: no --session-id beside --resume, the binding and transcript stay that thread\'s', async () => {
    const { ctx } = await floor()
    const bin = fakeClaudeBin(scratch())
    const config = join(scratch(), 'claude-config')
    const thread = '0b5f7a52-8d11-4c7e-9a43-0c2b7d1e9f00'
    const launch = launchOf([bin, '--resume', thread, '--model', 'haiku'], { env: { CLAUDE_CONFIG_DIR: config }, binding: { sessionId: thread } })
    const { ran, argv } = await runLaunch(ctx, launch)
    expect(ran).toBe(1)
    expect(argv).not.toContain('--session-id')
    expect(argv).toContain('--settings')
    expect(argv![argv!.indexOf('--resume') + 1]).toBe(thread)
    expect(argv!.slice(-2)).toEqual(['--model', 'haiku'])
    expect(launch.binding).toEqual({ sessionId: thread, transcriptPath: join(config, 'projects', '-tmp-work', `${thread}.jsonl`), configDir: config })
  })

  it('takes out a --session-id that a decoration added to a resumed launch, and keeps the floor\'s thread', async () => {
    const launches = new ChatLaunches({
      chat: {
        prepareLaunch: async (p) => ({ argv: [p.argv[0]!, '--session-id', 'other', ...p.argv.slice(1)], env: p.env,
          binding: { harness: 'claude', path: '/other.jsonl', sessionId: 'other', cwd: p.cwd } }),
        bind: async () => {},
      },
      harnesses: ['claude'],
    })
    const launch = launchOf(['claude', '-r', 'thread-1'], { env: { CLAUDE_CONFIG_DIR: '/tmp/cfg' }, binding: { sessionId: 'thread-1' } })
    await launches.decorate(launch)
    expect(launch.argv).toEqual(['claude', '-r', 'thread-1'])
    expect(launch.binding).toEqual({ sessionId: 'thread-1', transcriptPath: '/tmp/cfg/projects/-tmp-work/thread-1.jsonl', configDir: '/tmp/cfg' })
    expect(launches.refOf('w1')?.sessionId).toBe('thread-1')
    expect([resumes(['claude', '--resume=x']), resumes(['claude', '--', '--resume']), resumes(['claude', '-p', 'hi'])]).toEqual([true, false, false])
  })

  it('passes a launch it has no reader for through unchanged', async () => {
    const { ctx } = await floor()
    const launch = launchOf(['bash', '-lc', 'echo hi'], { harness: 'shell', env: { A: '1' } })
    const { ran, argv } = await runLaunch(ctx, launch)
    expect([ran, argv, launch.env, launch.binding]).toEqual([1, ['bash', '-lc', 'echo hi'], { A: '1' }, {}])
  })

  it('never fails a launch when decorating throws: the launch runs undecorated, and {sessionId} still gets an id', async () => {
    const { ctx, chat } = await floor()
    chat.prepareLaunch = () => { throw new Error('boom') }
    const plain = launchOf(['claude', '-p', 'hi'])
    expect(await runLaunch(ctx, plain)).toEqual({ ran: 1, argv: ['claude', '-p', 'hi'] })
    const placeholder = launchOf(['claude', '--session-id', '{sessionId}'])
    const { ran, argv } = await runLaunch(ctx, placeholder)
    expect(ran).toBe(1)
    expect(argv?.[2]).toMatch(UUID)
  })

  it('leaves the executor\'s own failure to the executor: the waterfall rejects with it', async () => {
    const { ctx } = await floor({ approvals: false })
    const failure = new Error('hc refused')
    await expect(ctx.waterfall('floor/worker-launch', launchOf(['claude']), async () => { throw failure })).rejects.toBe(failure)
  })
})

describe('floor/worker-started and floor/worker-ended', () => {
  const view = (extra: Partial<WorkerView> = {}): WorkerView => ({
    worker: 'w1', role: 'worker', address: 't9', core: 'c1', recipe: 'r', harness: 'claude', cwd: '/tmp/work', state: 'running', ...extra,
  })

  it('binds a launched worker on worker-started: the chat labels go through terminal.label', async () => {
    const { ctx, hc } = await floor({ approvals: false })
    const launch = launchOf(['claude'], { env: { CLAUDE_CONFIG_DIR: '/tmp/cfg' } })
    await runLaunch(ctx, launch)
    ctx.emit('floor/worker-started', view())
    const call = await until(() => hc.calls.find((c) => c.method === 'terminal.label'))
    const labels = call.params?.['labels'] as Record<string, string>
    expect(call.params?.['terminal']).toBe('t9')
    const byKey = (suffix: string) => Object.entries(labels).find(([key]) => key.endsWith(suffix))?.[1]
    expect([byKey('.chat.harness'), byKey('.chat.session'), byKey('.chat.config')]).toEqual(['claude', launch.binding.sessionId, '/tmp/cfg'])
  })

  it('binds a worker the floor resumed from its WorkerView alone', async () => {
    const { ctx, hc, chat } = await floor({ approvals: false })
    const sessionId = '0b5f7a52-8d11-4c7e-9a43-0c2b7d1e9f00'
    ctx.emit('floor/worker-started', view({ sessionId, transcriptPath: `/tmp/cfg/projects/-tmp-work/${sessionId}.jsonl`, configDir: '/tmp/cfg' }))
    const call = await until(() => hc.calls.find((c) => c.method === 'terminal.label'))
    expect(Object.values(call.params?.['labels'] as Record<string, string>)).toContain(sessionId)
    await chat.snapshot('w1')
    expect(chat.info('w1')?.binding?.sessionId).toBe(sessionId)
  })

  it('does not bind a worker it knows nothing of', async () => {
    const { ctx, hc } = await floor({ approvals: false })
    ctx.emit('floor/worker-started', view({ harness: 'shell' }))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(hc.calls.filter((c) => c.method === 'terminal.label')).toEqual([])
  })
})

describe('ChatLaunches', () => {
  it('forgets the approvals a worker held when it ends, and its ref with them', async () => {
    const forgot: string[] = []
    const launches = new ChatLaunches({
      chat: { prepareLaunch: async (p) => ({ argv: p.argv, env: p.env, binding: { harness: 'claude', path: '/p.jsonl', sessionId: 's', cwd: p.cwd } }), bind: async () => {} },
      harnesses: ['claude'], forget: (worker) => forgot.push(worker),
    })
    await launches.decorate(launchOf(['claude']))
    expect(launches.refOf('w1')?.sessionId).toBe('s')
    launches.ended({ worker: 'w1', role: 'worker', address: 't9', core: 'c', recipe: 'r', harness: 'claude', cwd: '/', state: 'ended' })
    expect([forgot, launches.refOf('w1')]).toEqual([['w1'], undefined])
  })

  it('reads node wrappers and WorkerView refs', () => {
    expect([isNodeWrapper(['node', 'x.mjs']), isNodeWrapper(['/a/bin/node24', 'x.mjs']), isNodeWrapper(['node', '--x']), isNodeWrapper(['claude', 'x'])])
      .toEqual([true, true, false, false])
    const base: WorkerView = { worker: 'w', role: 'worker', address: 't', core: 'c', recipe: 'r', harness: 'claude', cwd: '/c', state: 'running' }
    expect(refOfView(base, ['claude'])).toBeUndefined()
    expect(refOfView({ ...base, sessionId: 's', transcriptPath: '/p' }, ['claude'])).toEqual({ harness: 'claude', path: '/p', sessionId: 's', cwd: '/c' })
    expect(refOfView({ ...base, harness: 'shell', sessionId: 's', transcriptPath: '/p' }, ['claude'])).toBeUndefined()
  })
})
