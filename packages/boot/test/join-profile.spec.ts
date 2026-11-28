// The one profile: a new profile composes the core's bundle and the floor's, with the logger and the timer
// once, the command table and its socket before the floor's `control` row that injects them, the headless chat rows on and no web row.
// The floor bundle requires the core rows as well: a profile that lists no core bundle stops at start and names them.
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_BUNDLES, composeEntries, ensureProfile, loadProfile } from '../src/index.ts'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const cliAnchor = join(repo, 'packages', 'cli', 'package.json')

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

async function composed(bundles?: readonly string[]) {
  const root = mkdtempSync(join(tmpdir(), 'join-profile-'))
  roots.push(root)
  const dir = join(root, 'profiles', 'floor')
  mkdirSync(dir, { recursive: true })
  await ensureProfile(dir, { nodeModules: join(repo, 'packages', 'cli', 'node_modules'), ...bundles ? { bundles } : {} })
  const warnings: string[] = []
  const profile = loadProfile({ name: 'floor', dir }, { installAnchor: cliAnchor })
  return { dir, profile, rows: composeEntries(profile.layers, line => warnings.push(line)), warnings }
}

describe('the default profile', () => {
  it('lists the core bundle, then the floor bundle, then the headless chat bundle, and nothing for the web', async () => {
    expect([...DEFAULT_BUNDLES]).toEqual(['@agency/bundle-core', '@factory-floor/bundle-base', '@factory-floor/bundle-chat'])
    const { dir } = await composed()
    expect(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).agency.profile.bundles).toEqual([...DEFAULT_BUNDLES])
  })

  it('boots one program: the core rows and the floor rows, each id once', async () => {
    const { rows, warnings, profile } = await composed()
    const ids = rows.map(row => row.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids.filter(id => id === 'logger')).toHaveLength(1)
    expect(ids.filter(id => id === 'timer')).toHaveLength(1)
    for (const id of ['commands', 'commands-socket', 'agencies', 'inventory', 'store', 'hc', 'orchestrator', 'control']) expect(ids).toContain(id)
    // The floor's control row injects the command table and its socket, so they come earlier in the list.
    expect(ids.indexOf('commands-socket')).toBeLessThan(ids.indexOf('control'))
    expect(ids).not.toContain('webserver')
    expect(ids).not.toContain('web')
    // chat is headless here: its rows run after the rows they inject, and its page row (chat-web) is off
    expect(ids.indexOf('chat')).toBeGreaterThan(ids.indexOf('hc'))
    expect(ids.indexOf('chat-commands')).toBeGreaterThan(ids.indexOf('chat'))
    expect(ids.indexOf('chat-commands')).toBeGreaterThan(ids.indexOf('commands'))
    expect(rows.find(row => row.id === 'chat')).toMatchObject({ name: '@factory-floor/chat-plugin', config: { approvals: false } })
    expect(rows.find(row => row.id === 'chat-commands')).toMatchObject({ name: '@factory-floor/chat-plugin/commands' })
    for (const id of ['chat', 'chat-commands']) expect(rows.find(row => row.id === id)?.disabled, id).not.toBe(true)
    expect(rows.find(row => row.id === 'chat-web')).toMatchObject({ name: '@factory-floor/chat-plugin/web', disabled: true })
    expect(warnings).toEqual([])
    expect(profile.required).toEqual(['commands', 'commands-socket', 'store', 'hc', 'orchestrator', 'control'])
  })

  it('carries every Source of the floor bundle: direct, workflow, scheduled and intent on, GitHub off until a profile names a repository', async () => {
    const { rows } = await composed()
    const row = (id: string) => rows.find(item => item.id === id)
    for (const id of ['source-direct', 'source-workflow', 'source-scheduled', 'source-intent']) expect(row(id)?.disabled, id).not.toBe(true)
    expect(row('source-github')).toMatchObject({ name: '@factory-floor/floor/sources/github', disabled: true })
  })

  it('lets a profile list the GitHub Source twice: the bundle\'s row turned on and named, and a second row under an id and a name of its own', async () => {
    const { profile } = await composed()
    const patch = [{ id: 'source-github', disabled: false, config: { repository: 'acme/widgets', name: 'widgets' } },
      { insert: [{ id: 'source-github-docs', name: '@factory-floor/floor/sources/github', config: { repository: 'acme/docs', name: 'docs' } }] }]
    const rows = composeEntries([...profile.layers, { source: 'profile', file: 'profile.patch.yml', patches: patch as never }])
    const github = rows.filter(row => row.name === '@factory-floor/floor/sources/github')
    expect(github.map(row => [row.id, row.disabled ?? false, (row.config as { name: string }).name])).toEqual([
      ['source-github', false, 'widgets'], ['source-github-docs', false, 'docs']])
    expect(new Set(rows.map(row => row.id)).size).toBe(rows.length)
  })

  it('requires the core rows from the floor bundle too, so a profile the old default wrote fails naming them', async () => {
    const { rows, profile } = await composed(['@factory-floor/bundle-base', '@factory-floor/bundle-web'])
    expect(rows.map(row => row.id)).not.toContain('commands')
    expect(profile.required.slice(0, 2)).toEqual(['commands', 'commands-socket'])
  })
})
