// The chat bundle in the default profile is headless. The default profile is composed as boot composes it, and a static
// walk over the value imports of every row it runs (TypeScript's own parser: `import type` and `export type` are erased,
// everything else loads, a dynamic `import()` counts) reaches no web page, no web server and no page build, nor a
// reader of another harness. The page is its own row, `chat-web`, and it is off; the same walk does find the page from
// it. Then `chat.ls` and `chat.read`, the `chat-commands` rows, answer for a worker whose transcript the Claude reader binds.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Commands, { CommandError, type Caller, type CommandCall } from '@agency/commands'
import { PAGE_PROMPTS } from '@factory-floor/chat-model/api'
import { composeEntries, ensureProfile, loadProfile } from '../../../boot/src/index.ts'
import * as commands from '../src/commands.ts'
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

/** The specifiers a module loads: every import and re-export that is not type-only, and every `import()` of a literal. */
export function specifiers(file: string, source: string): string[] {
  const out: string[] = []
  const literal = (node: ts.Node | undefined): string | undefined => {
    while (node !== undefined && (ts.isAsExpression(node) || ts.isParenthesizedExpression(node))) node = node.expression
    return node !== undefined && ts.isStringLiteralLike(node) ? node.text : undefined
  }
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && node.importClause?.isTypeOnly !== true) out.push(literal(node.moduleSpecifier)!)
    else if (ts.isExportDeclaration(node) && node.moduleSpecifier !== undefined && !node.isTypeOnly) out.push(literal(node.moduleSpecifier)!)
    else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const spec = literal(node.arguments[0])
      if (spec !== undefined) out.push(spec)
    }
    ts.forEachChild(node, visit)
  }
  visit(ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false, file.endsWith('.mjs') ? ts.ScriptKind.JS : ts.ScriptKind.TS))
  return out
}

/** Every workspace file a module reaches through what it loads, and every bare package name on the way. */
function graph(entries: readonly string[], packages: Map<string, string>): { files: Set<string>; bare: Set<string> } {
  const files = new Set<string>()
  const bare = new Set<string>()
  const visitSpec = (spec: string, from: string): void => {
    if (spec.startsWith('node:')) return
    if (spec.startsWith('.')) return visit(resolve(dirname(from), spec))
    const parts = spec.split('/')
    const pkg = spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]!
    bare.add(pkg)
    const dir = packages.get(pkg)
    if (!dir) return
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { exports?: Record<string, string> }
    const target = manifest.exports?.[spec === pkg ? '.' : `.${spec.slice(pkg.length)}`]
    if (!target) throw new Error(`${spec} (from ${from}) is not an export of ${pkg}`)
    visit(join(dir, target))
  }
  const visit = (file: string): void => {
    if (files.has(file)) return
    files.add(file)
    for (const spec of specifiers(file, readFileSync(file, 'utf8'))) visitSpec(spec, file)
  }
  for (const entry of entries) visitSpec(entry, join(repo, 'packages', 'boot', 'src', 'profile.ts'))
  return { files, bare }
}

const roots: string[] = []
afterAll(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

/** The rows of a new profile with the default bundles, as boot composes them for `agency serve`. */
async function defaultRows(): Promise<{ id: string; name: string; disabled?: boolean }[]> {
  const root = mkdtempSync(join(tmpdir(), 'chat-headless-'))
  roots.push(root)
  const dir = join(root, 'profiles', 'floor')
  mkdirSync(dir, { recursive: true })
  await ensureProfile(dir, { nodeModules: join(repo, 'packages', 'cli', 'node_modules') })
  const profile = loadProfile({ name: 'floor', dir }, { installAnchor: join(repo, 'packages', 'cli', 'package.json') })
  return composeEntries(profile.layers) as { id: string; name: string; disabled?: boolean }[]
}

const UI = ['@factory-floor/chat-web', '@factory-floor/webserver', '@factory-floor/web']
const OTHER_READERS = ['@factory-floor/chat-reader-dsh', '@factory-floor/chat-reader-opencode']

describe('the default profile runs the chat service with no UI', async () => {
  const packages = workspace()
  const rows = await defaultRows()
  const running = rows.filter((row) => row.disabled !== true).map((row) => row.name)
  const reached = graph(running, packages)
  const under = (files: Set<string>, name: string) => [...files].some((file) => file.startsWith(`${packages.get(name)!}/`))

  it('runs the chat and chat-commands rows, and holds the page row off', () => {
    expect(running).toEqual(expect.arrayContaining(['@factory-floor/chat-plugin', '@factory-floor/chat-plugin/commands']))
    expect(rows.find((row) => row.id === 'chat-web')).toMatchObject({ name: '@factory-floor/chat-plugin/web', disabled: true })
  })

  it('reaches the service, the Claude and Codex readers and the model', () => {
    for (const name of ['@factory-floor/chat', '@factory-floor/chat-model', '@factory-floor/chat-reader-claude', '@factory-floor/chat-reader-codex']) {
      expect(under(reached.files, name), name).toBe(true)
    }
  })

  it('reaches neither the chat page, nor a web server, nor the page build, nor a reader of another harness', () => {
    for (const name of [...UI, ...OTHER_READERS]) {
      expect(packages.has(name), `${name} is a workspace package`).toBe(true)
      expect(under(reached.files, name), name).toBe(false)
      expect(reached.bare.has(name), name).toBe(false)
    }
    for (const name of ['esbuild', '@pierre/words']) expect(reached.bare.has(name), name).toBe(false)
  })

  it('finds the page where it is: the chat-web row reaches chat-web and its page build', () => {
    const page = graph(['@factory-floor/chat-plugin/web'], packages)
    expect(under(page.files, '@factory-floor/chat-web')).toBe(true)
    expect(page.bare.has('esbuild') || [...page.files].some((file) => file.endsWith('/build.ts') || file.endsWith('/build.mjs'))).toBe(true)
  })

  it('reads an import that spans lines, a re-export and an `import()`, and skips what is type-only', () => {
    expect(specifiers('x.ts', [
      'import type { A } from "erased-a"',
      'export type { B } from "erased-b"',
      'import {', '  c,', '  type D,', '} from "spans-lines"',
      'export { e } from "re-export"',
      'import "side-effect"',
      'const f = await import("dynamic" as string)',
    ].join('\n'))).toEqual(['spans-lines', 're-export', 'side-effect', 'dynamic'])
  })

  it('the chat service package lists the page as a dev dependency only (chat-dev)', () => {
    const manifest = JSON.parse(readFileSync(join(packages.get('@factory-floor/chat')!, 'package.json'), 'utf8')) as { dependencies: Record<string, string> }
    expect(Object.keys(manifest.dependencies)).not.toContain('@factory-floor/chat-web')
  })
})

describe('three plugins, one per row', () => {
  it('chat takes no page option and injects no web service', () => {
    expect(plugin.inject).toEqual(['hc', 'store'])
    expect(Object.keys(plugin.Config({}))).toEqual(['readers', 'approvals', 'caller', 'livePollMs'])
  })

  it('chat-commands waits for the chat service and the command table', () => {
    expect(commands).not.toHaveProperty('default')
    expect(commands.name).toBe('chat-commands')
    expect(commands.inject).toEqual(['chat', 'commands'])
  })

  it('chat-web waits for the chat service, and mounts the page once a web server runs', () => {
    expect(web).not.toHaveProperty('default')
    expect(web.name).toBe('chat-web')
    expect(web.inject).toEqual(['chat', 'store'])
    expect(web.Config({})).toEqual({ base: '/chat', client: true, allowedHosts: [] })
  })
})

const person: Caller = { role: 'person' }
const call = (caller: Caller = person): CommandCall => ({ caller, signal: new AbortController().signal, notify: () => true })

const fibers: { dispose(): Promise<unknown> }[] = []
afterEach(async () => {
  for (const fiber of fibers.splice(0).reverse()) await fiber.dispose()
})

/** A context with the command table, a stand-in hc holding a Claude worker `w1` and a plain terminal, chat and chat-commands. */
async function floor(): Promise<{ ctx: Context; home: ReturnType<typeof claudeHome>; rows: { dispose(): Promise<unknown> } }> {
  const home = claudeHome('/work/proj')
  const hc = new FakeHcService([
    terminal('t1', 'w1', { cwd: home.cwd, labels: home.labels() }),
    terminal('t2', 'plain', { cwd: '/tmp' }),
  ])
  const ctx = new Context()
  fibers.push(ctx.plugin(Commands))
  const standIns = ctx.plugin({ name: 'stand-ins', apply: (child: Context) => { child.provide('hc', hc); child.provide('store', { stateDir: home.root }) } })
  await standIns.await()
  const chat = ctx.plugin(plugin, { approvals: false })
  await chat.await()
  const rows = ctx.plugin(commands)
  await rows.await()
  fibers.push(standIns, chat, rows)
  await new Promise((wake) => setTimeout(wake, 10))
  return { ctx, home, rows }
}

type Read = { worker: string; harness: string | null; bound: boolean; source: string; cursor: string | null; turns: { role: string; parts: { text?: string }[] }[] }
const texts = (read: Read) => read.turns.flatMap((turn) => turn.parts.map((part) => part.text ?? ''))

describe('chat.ls and chat.read on the command table', () => {
  it('registers both rows for the person, and takes them out with the chat-commands row', async () => {
    const { ctx, rows } = await floor()
    expect(ctx.commands.list(person).map((row) => row.name).filter((name) => name.startsWith('chat.'))).toEqual(['chat.ls', 'chat.read'])
    expect(ctx.commands.list({ role: 'worker' }).map((row) => row.name)).not.toContain('chat.ls')
    await rows.dispose()
    expect(ctx.commands.has('chat.ls')).toBe(false)
    expect(ctx.commands.has('chat.read')).toBe(false)
    expect(ctx.get('chat')).toBeDefined()
  })

  it('refuses a worker', async () => {
    const { ctx } = await floor()
    await expect(ctx.commands.dispatch('chat.ls', {}, call({ role: 'worker' }))).rejects.toMatchObject({ kind: 'forbidden' })
    await expect(ctx.commands.dispatch('chat.read', { worker: 'w1' }, call({ role: 'worker' }))).rejects.toMatchObject({ kind: 'forbidden' })
  })

  it('chat.ls lists the terminals hc holds with their harness, status and whether a transcript is bound', async () => {
    const { ctx } = await floor()
    const table = await ctx.commands.dispatch('chat.ls', {}, call()) as { columns: string[]; rows: unknown[][] }
    expect(table.columns).toEqual(['worker', 'harness', 'status', 'turn', 'unseen', 'bound', 'source'])
    expect(table.rows.map((row) => [row[0], row[1]])).toEqual([['w1', 'claude'], ['plain', '']])
  })

  it('chat.read answers the last prompts of a Claude worker\'s own transcript, and its cursor the page before', async () => {
    const { ctx, home } = await floor()
    home.write(turnLines('first question', 'first answer') + turnLines('second question', 'second answer'))
    const read = await ctx.commands.dispatch('chat.read', { worker: 'w1' }, call()) as Read
    expect(read).toMatchObject({ worker: 'w1', harness: 'claude', bound: true, source: 'claude-jsonl' })
    expect(texts(read)).toEqual(['first question', 'first answer', 'second question', 'second answer'])
    expect(read.turns.map((turn) => turn.role)).toEqual(['user', 'assistant', 'user', 'assistant'])

    const last = await ctx.commands.dispatch('chat.read', { worker: 'w1', prompts: 1 }, call()) as Read
    expect(texts(last)).toEqual(['second question', 'second answer'])
    expect(typeof last.cursor).toBe('string')
    const earlier = await ctx.commands.dispatch('chat.read', { worker: 'w1', prompts: 1, before: last.cursor! }, call()) as Read
    expect(texts(earlier)).toEqual(['first question', 'first answer'])
  })

  it('chat.read of a terminal no reader takes is an empty read; of an unknown worker, not_found', async () => {
    const { ctx } = await floor()
    const plain = await ctx.commands.dispatch('chat.read', { worker: 'plain' }, call()) as Read
    expect(plain).toMatchObject({ bound: false, turns: [], harness: null })
    const refused = await ctx.commands.dispatch('chat.read', { worker: 'nobody' }, call()).catch((error: unknown) => error)
    expect(refused).toBeInstanceOf(CommandError)
    expect(refused).toMatchObject({ kind: 'not_found', message: 'no worker named "nobody"' })
  })

  it('chat.read of a cursor the history no longer has is a conflict', async () => {
    const { ctx, home } = await floor()
    home.write(turnLines('first question', 'first answer') + turnLines('second question', 'second answer'))
    await expect(ctx.commands.dispatch('chat.read', { worker: 'w1', before: 'not-a-cursor' }, call())).rejects.toMatchObject({ kind: 'conflict' })
  })

  it('chat.read needs a worker, and a whole number of prompts the page can hold', async () => {
    const { ctx } = await floor()
    await expect(ctx.commands.dispatch('chat.read', {}, call())).rejects.toMatchObject({ kind: 'invalid_params' })
    for (const prompts of [0, -1, 1.5, PAGE_PROMPTS + 1]) {
      await expect(ctx.commands.dispatch('chat.read', { worker: 'w1', prompts }, call()), String(prompts)).rejects.toMatchObject({ kind: 'invalid_params' })
    }
    await expect(ctx.commands.dispatch('chat.read', { worker: 'w1', prompts: PAGE_PROMPTS }, call())).resolves.toMatchObject({ worker: 'w1' })
  })
})

describe('the chat service\'s refusals as the table\'s', () => {
  it('maps each chat error word to the table\'s kind, and passes anything else on', () => {
    const coded = (code: string) => Object.assign(new Error(code), { code })
    expect(commands.commandErrorOf(coded('history_changed'))).toMatchObject({ kind: 'conflict' })
    expect(commands.commandErrorOf(coded('unknown_worker'))).toMatchObject({ kind: 'not_found' })
    expect(commands.commandErrorOf(coded('unknown_approval'))).toMatchObject({ kind: 'not_found' })
    expect(commands.commandErrorOf(coded('bad_request'))).toMatchObject({ kind: 'invalid_params' })
    expect(commands.commandErrorOf(coded('unavailable'))).toMatchObject({ kind: 'unavailable', message: 'unavailable' })
    const own = new Error('a bug')
    expect(commands.commandErrorOf(own)).toBe(own)
    const uncertain = Object.assign(coded('unknown_worker'), { uncertain: true })
    expect(commands.commandErrorOf(uncertain)).toBe(uncertain)
  })

  it('a closed chat service answers unavailable, not a failure of the table', async () => {
    const { ctx } = await floor()
    await ctx.chat.close()
    await expect(ctx.commands.dispatch('chat.read', { worker: 'w1' }, call())).rejects.toMatchObject({ kind: 'unavailable' })
  })
})
