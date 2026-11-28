// The chat plugin answers `floor/worker-usage` (N4) through Cordis, on stand-in `hc` (FakeHc) and `store` services: the floor's
// `ctx.serial` reaches ChatLaunches.usage, which reads the worker's transcript with the reader the service registers. The
// transcript is reader-claude's fixture in the shapes and token counts of a real haiku floor worker (404 output tokens).
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Commands from '@agency/commands'
import { ChatService, USAGE_MAX_BYTES } from '@factory-floor/chat'
import type {} from '@factory-floor/floor'
import type { WorkerView } from '@factory-floor/floor/runtime-types'
import * as plugin from '../src/index.ts'
import { ChatLaunches } from '../src/launch.ts'
import { FakeHcService, terminal } from './fixtures/fake-hc.ts'

const FIXTURE = join(import.meta.dirname, '..', '..', 'reader-claude', 'fixtures', 'claude-floor-worker-2.1.331.jsonl')
const WHOLE = { inputTokens: 8, outputTokens: 404, cacheReadTokens: 167222, cacheWriteTokens: 18581 }
const SESSION = '11111111-2222-4333-8444-555555555555'
const dirs: string[] = []
const fibers: { dispose(): Promise<unknown> }[] = []
afterEach(async () => {
  for (const fiber of fibers.splice(0).reverse()) await fiber.dispose()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ff-chat-usage-'))
  dirs.push(dir)
  return dir
}
async function floor(): Promise<Context> {
  const stateDir = scratch()
  const ctx = new Context()
  fibers.push(ctx.plugin(Commands))
  const standIns = ctx.plugin({ name: 'stand-ins', apply: (child: Context) => { child.provide('hc', new FakeHcService([terminal('t9', 'w1')])); child.provide('store', { stateDir }) } })
  await standIns.await()
  const fiber = ctx.plugin(plugin, { approvals: false })
  await fiber.await()
  fibers.push(standIns, fiber)
  return ctx
}
/** A floor worker's view whose transcript is a copy of the fixture, under a Claude config dir's projects folder. */
function view(extra: Partial<WorkerView> = {}): WorkerView {
  const dir = join(scratch(), 'projects', '-tmp-work')
  mkdirSync(dir, { recursive: true })
  const transcriptPath = join(dir, `${SESSION}.jsonl`)
  copyFileSync(FIXTURE, transcriptPath)
  return { worker: 'w1', role: 'worker', address: 't9', core: 'c', recipe: 'claude-haiku', harness: 'claude', cwd: '/tmp/work',
    ticket: 'T1', assignment: 'A1', sessionId: SESSION, transcriptPath, state: 'ended', ...extra }
}

describe('floor/worker-usage', () => {
  it('reads a Claude worker\'s transcript through ctx.serial: the four responses of the recorded turn', async () => {
    const ctx = await floor()
    expect(await ctx.serial('floor/worker-usage', view())).toEqual(WHOLE)
  })

  it('leaves a worker it cannot read to the next listener: no transcript, a harness without a reader, a missing file', async () => {
    const ctx = await floor()
    const { transcriptPath: _, ...bare } = view()
    expect(await ctx.serial('floor/worker-usage', bare)).toBeUndefined()
    expect(await ctx.serial('floor/worker-usage', view({ harness: 'fake' }))).toBeUndefined()
    expect(await ctx.serial('floor/worker-usage', view({ transcriptPath: '/nonexistent/x.jsonl' }))).toBeUndefined()
    // the next listener answers what the chat plugin left
    ctx.on('floor/worker-usage', (worker) => Promise.resolve(worker.harness === 'fake' ? { inputTokens: 1, outputTokens: 2 } : undefined))
    expect(await ctx.serial('floor/worker-usage', view({ harness: 'fake' }))).toEqual({ inputTokens: 1, outputTokens: 2 })
  })

  it('never throws: a usage that fails is logged and unknown', async () => {
    const logged: string[] = []
    const launches = new ChatLaunches({
      chat: { prepareLaunch: () => Promise.reject(new Error('unused')), bind: () => Promise.resolve(), usage: () => Promise.reject(new Error('disk gone')) },
      harnesses: ['claude'], log: (line) => logged.push(line),
    })
    expect(await launches.usage(view())).toBeUndefined()
    expect(logged).toEqual(['usage of w1 not read: disk gone'])
  })

  it('ChatService.usage refuses a transcript over its cap and reads nothing of a file that is not one', async () => {
    const chat = new ChatService({ readers: [(await import('@factory-floor/chat-reader-claude')).claudeReader] })
    const big = join(scratch(), 'big.jsonl')
    writeFileSync(big, '')
    const { truncateSync } = await import('node:fs')
    truncateSync(big, USAGE_MAX_BYTES + 1)
    expect(await chat.usage({ harness: 'claude', path: big, sessionId: SESSION })).toBeUndefined()
    expect(await chat.usage({ harness: 'claude', path: scratch(), sessionId: SESSION })).toBeUndefined()
    expect(await chat.usage({ harness: 'claude', path: view().transcriptPath!, sessionId: SESSION })).toEqual(WHOLE)
    await chat.close()
  })
})
