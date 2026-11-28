// T7b: the chat plugin is headless. Its module graph reaches no web page and no web server (a static walk over what the
// plugin, the service and the Claude and Codex readers import), the page is a separate plugin, and the two rows on the
// command table, `chat.ls` and `chat.read`, answer for a worker whose transcript a Claude reader binds.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Commands, { CommandError, type Caller, type CommandCall } from '@agency/commands'
import * as plugin from '../src/index.ts'
import * as web from '../src/web.ts'
import { claudeHome, turnLines } from '../../service/test/helpers.ts'
import { FakeHcService, terminal } from './fixtures/fake-hc.ts'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../../../..')

/** The workspace packages by name, from the folders under packages/ whose package.json names them. */
function workspace(): Map<string, string> {
  const found = new Map<string, string>()
  const walk = (dir: string, depth: number): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === 'node_modules' || entry.name.startsWith('.')) continue
      const sub = join(dir, entry.name)
      if (existsSync(join(sub, 'package.json'))) {
        const name = (JSON.parse(readFileSync(join(sub, 'package.json'), 'utf8')) as { name?: string }).name
        if (name) found.set(name, sub)
      }
      if (depth < 3) walk(sub, depth + 1)
    }
  }
  walk(join(repo, 'packages'), 0)
  return found
}

/** A value import or re-export specifier of a source file: `import type` and `export type` are erased, so they do not count. */
function specifiers(source: string): string[] {
  const out: string[] = []
  for (const hit of source.matchAll(/^\s*(import|export)\s+(type\s+)?([^'"\n;]*?\s+from\s+)?['"]([^'"]+)['"]/gm)) {
    if (hit[2] === undefined) out.push(hit[4]!)
  }
  for (const hit of source.matchAll(/\bimport\(\s*['"]([^'"]+)['"]/g)) out.push(hit[1]!)
  return out
}

/** Every file a module reaches through value imports, and every bare package name on the way. */
function graph(entry: string, packages: Map<string, string>): { files: Set<string>; bare: Set<string> } {
  const files = new Set<string>()
  const bare = new Set<string>()
  const visit = (file: string): void => {
    if (files.has(file)) return
    files.add(file)
    for (const spec of specifiers(readFileSync(file, 'utf8'))) {
      if (spec.startsWith('node:')) continue
      if (spec.startsWith('.')) { visit(resolve(dirname(file), spec)); continue }
      const parts = spec.split('/')
      const pkg = spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]!
      bare.add(pkg)
      const dir = packages.get(pkg)
      if (!dir) continue
      const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { exports?: Record<string, string> }
      const sub = spec === pkg ? '.' : `.${spec.slice(pkg.length)}`
      const target = manifest.exports?.[sub]
      if (!target) throw new Error(`${spec} is not an export of ${pkg}`)
      visit(join(dir, target))
    }
  }
  visit(entry)
  return { files, bare }
}

describe('the chat plugin imports no UI', () => {
  const packages = workspace()
  const reached = graph(join(here, '../src/index.ts'), packages)
  const under = (name: string) => [...reached.files].some((file) => file.startsWith(`${packages.get(name)!}/`))

  it('reaches the service, the Claude and Codex readers and the model, by their value imports', () => {
    for (const name of ['@factory-floor/chat', '@factory-floor/chat-model', '@factory-floor/chat-reader-claude', '@factory-floor/chat-reader-codex']) expect(under(name), name).toBe(true)
  })

  it('reaches neither the chat page, nor the web server, nor the page build, nor another reader', () => {
    for (const name of ['@factory-floor/chat-web', '@factory-floor/webserver', '@factory-floor/web', '@factory-floor/chat-reader-dsh', '@factory-floor/chat-reader-opencode']) {
      expect(packages.has(name), `${name} is a workspace package`).toBe(true)
      expect(under(name), name).toBe(false)
      expect(reached.bare.has(name), name).toBe(false)
    }
    for (const name of ['esbuild', '@pierre/words']) expect(reached.bare.has(name), name).toBe(false)
  })

  it('the walk finds the page where it is imported: the web plugin reaches chat-web and the web server types only', () => {
    const page = graph(join(here, '../src/web.ts'), packages)
    expect([...page.files].some((file) => file.startsWith(`${packages.get('@factory-floor/chat-web')!}/`))).toBe(true)
  })

  it('the chat service package declares no dependency on the page (the dev server is a dev dependency)', () => {
    const manifest = JSON.parse(readFileSync(join(packages.get('@factory-floor/chat')!, 'package.json'), 'utf8')) as { dependencies: Record<string, string> }
    expect(Object.keys(manifest.dependencies)).not.toContain('@factory-floor/chat-web')
  })
})

describe('the page is a separate plugin', () => {
  it('chat-web is its own named-exports-only module that waits for the chat service', () => {
    expect(web).not.toHaveProperty('default')
    expect(web.name).toBe('chat-web')
    expect(web.inject).toEqual(['chat', 'store'])
    expect(web.Config({})).toEqual({ base: '/chat', client: true, allowedHosts: [] })
  })

  it('the chat plugin takes no page option', () => {
    expect(Object.keys(plugin.Config({}))).not.toEqual(expect.arrayContaining(['web']))
    expect(Object.keys(plugin.Config({}))).toEqual(['readers', 'approvals', 'caller', 'livePollMs'])
  })
})

const person: Caller = { role: 'person' }
const call = (caller: Caller = person): CommandCall => ({ caller, signal: new AbortController().signal, notify: () => true })

const homes: ReturnType<typeof claudeHome>[] = []
const fibers: { dispose(): Promise<unknown> }[] = []
afterEach(async () => {
  for (const fiber of fibers.splice(0).reverse()) await fiber.dispose()
  void homes.splice(0)
})

/** A context with the command table, a stand-in hc holding one Claude worker `w1`, and the headless chat plugin. */
async function floor(): Promise<{ ctx: Context; home: ReturnType<typeof claudeHome> }> {
  const home = claudeHome('/work/proj')
  homes.push(home)
  const hc = new FakeHcService([
    terminal('t1', 'w1', { cwd: home.cwd, labels: home.labels() }),
    terminal('t2', 'plain', { cwd: '/tmp' }),
  ])
  const ctx = new Context()
  fibers.push(ctx.plugin(Commands))
  const standIns = ctx.plugin({ name: 'stand-ins', apply: (child: Context) => { child.provide('hc', hc); child.provide('store', { stateDir: home.root }) } })
  await standIns.await()
  const fiber = ctx.plugin(plugin, { approvals: false })
  await fiber.await()
  fibers.push(standIns, fiber)
  await new Promise((wake) => setTimeout(wake, 10))
  return { ctx, home }
}

describe('chat.ls and chat.read on the command table', () => {
  it('registers both rows for the person, and takes them out with the plugin', async () => {
    const { ctx } = await floor()
    expect(ctx.commands.list(person).map((row) => row.name).filter((name) => name.startsWith('chat.'))).toEqual(['chat.ls', 'chat.read'])
    expect(ctx.commands.list({ role: 'worker' }).map((row) => row.name)).not.toContain('chat.ls')
    await fibers.pop()!.dispose()
    expect(ctx.commands.has('chat.ls')).toBe(false)
    expect(ctx.commands.has('chat.read')).toBe(false)
  })

  it('refuses a worker', async () => {
    const { ctx } = await floor()
    await expect(ctx.commands.dispatch('chat.ls', {}, call({ role: 'worker' }))).rejects.toMatchObject({ kind: 'forbidden' })
    await expect(ctx.commands.dispatch('chat.read', { worker: 'w1' }, call({ role: 'worker' }))).rejects.toMatchObject({ kind: 'forbidden' })
  })

  it('chat.ls lists the workers hc holds with their status and whether a transcript is bound', async () => {
    const { ctx } = await floor()
    const table = await ctx.commands.dispatch('chat.ls', {}, call()) as { columns: string[]; rows: unknown[][] }
    expect(table.columns).toEqual(['worker', 'harness', 'status', 'turn', 'unseen', 'bound', 'source'])
    expect(table.rows.map((row) => [row[0], row[1]])).toEqual([['w1', 'claude'], ['plain', '']])
  })

  it('chat.read answers the last prompts of a Claude worker\'s own transcript, newest page, with its cursor', async () => {
    const { ctx, home } = await floor()
    home.write(turnLines('first question', 'first answer') + turnLines('second question', 'second answer'))
    const read = await ctx.commands.dispatch('chat.read', { worker: 'w1' }, call()) as {
      worker: string; harness: string; bound: boolean; source: string; cursor: string | null; turns: { role: string; parts: { kind: string; text?: string }[] }[]
    }
    expect(read).toMatchObject({ worker: 'w1', harness: 'claude', bound: true, source: 'claude-jsonl' })
    const texts = read.turns.flatMap((turn) => turn.parts.map((part) => part.text ?? ''))
    expect(texts).toEqual(expect.arrayContaining(['first question', 'first answer', 'second question', 'second answer']))
    expect(read.turns.map((turn) => turn.role)).toEqual(['user', 'assistant', 'user', 'assistant'])

    // `prompts` bounds the page: one prompt is the second question and its answer, and a cursor leads to the one before
    const last = await ctx.commands.dispatch('chat.read', { worker: 'w1', prompts: 1 }, call()) as typeof read
    expect(last.turns.flatMap((turn) => turn.parts.map((part) => part.text))).toEqual(['second question', 'second answer'])
    expect(typeof last.cursor).toBe('string')
    const earlier = await ctx.commands.dispatch('chat.read', { worker: 'w1', prompts: 1, before: last.cursor! }, call()) as typeof read
    expect(earlier.turns.flatMap((turn) => turn.parts.map((part) => part.text))).toEqual(['first question', 'first answer'])
  })

  it('chat.read of a worker with no reader is an empty read, and of an unknown worker is not_found', async () => {
    const { ctx } = await floor()
    const plain = await ctx.commands.dispatch('chat.read', { worker: 'plain' }, call()) as { bound: boolean; turns: unknown[]; harness: unknown }
    expect(plain).toMatchObject({ bound: false, turns: [], harness: null })
    const refused = await ctx.commands.dispatch('chat.read', { worker: 'nobody' }, call()).catch((error: unknown) => error)
    expect(refused).toBeInstanceOf(CommandError)
    expect(refused).toMatchObject({ kind: 'not_found' })
  })

  it('chat.read needs a worker', async () => {
    const { ctx } = await floor()
    await expect(ctx.commands.dispatch('chat.read', {}, call())).rejects.toMatchObject({ kind: 'invalid_params' })
  })
})

