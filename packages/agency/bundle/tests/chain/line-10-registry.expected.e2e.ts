// Donors: packages/agency/bundle/tests/chain/line-10-pinned.expected.e2e.ts (two homes signed in to the account service's `fakeService`, `login`, `status` read until the plugin list settles) and
// line-13-registry.expected.e2e.ts (`startRegistry`: the mock npm registry of services/accounts/packages/mock-providers started from its cli on port 0; a tarball packed as npm packs one and the
// integrity a registry gives for it; agency's index a stand-in on loopback whose version carries `package`; pnpm's registry set for a core by `npm_config_registry`).
// Changed: new. Proof line 10, the registry form: a plugin agency's index lists with its built package, installed on one home in one step, is on the account as a registry entry of its exact
// version, and a second signed-in home installs exactly that version, the same bytes, with no command; `status` names a stranger's registry package third-party and never the first-party one,
// on either home, since an installed copy stands by its name, its exact saved version and the integrity the profile's lockfile records. Nothing here reads GitHub or the public npm registry.
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { SETTINGS_FILE } from '@agency-agency/account'
import { fakeService, until as waitFor, type FakeService } from '../../../account/tests/helpers.ts'
import { indexDocument, serveIndex, type IndexServer } from '../../../store-verbs/tests/stand-in.ts'
import { agency, approved, ask, login, sandbox, startCore, stopCore, useIndex, verb, type Core } from '../helper.ts'

const root = fileURLToPath(new URL('../../../../../', import.meta.url))
const accounts = join(root, 'services', 'accounts')

/** A plugin of the organisation, offered with its built package; and a stranger's package agency's index does not list. */
const NAME = '@agency-agency/sync-plugin'
const STRANGER = 'acme-sync-plugin'
const SIGNED = /^Signed in as /

type Box = ReturnType<typeof sandbox>

/** A tarball as npm packs one (`package/…`), and the integrity a registry gives for it. */
interface Packed { path: string; integrity: string }

function pack(box: Box, name: string, word: string): Packed {
  const stage = join(box.work, 'packs', word)
  const files: Record<string, string> = {
    'package.json': JSON.stringify({
      name, version: '1.0.0', description: 'A plugin the account brings to a second home.', type: 'module', main: 'lib/index.js',
      files: ['lib', 'cordis.patch.yml'], agency: { bundle: { patch: './cordis.patch.yml' } },
    }, null, 2),
    'cordis.patch.yml': `- insert:\n    - id: ${word}\n      name: '${name}'\n`,
    'lib/index.js': [
      `export const name = '${name}'`, 'export const inject = [\'commands\']',
      `export function apply(ctx) { ctx.commands.register({ name: '${word}.hello', summary: 'Says which package it is.', handler: () => ({ name: '${name}', pid: process.pid }) }) }`, '',
    ].join('\n'),
  }
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(stage, 'package', path)), { recursive: true })
    writeFileSync(join(stage, 'package', path), text)
  }
  const path = join(stage, 'package.tgz')
  execFileSync('tar', ['-czf', path, '-C', stage, 'package'])
  return { path, integrity: `sha512-${createHash('sha512').update(readFileSync(path)).digest('base64')}` }
}

/** The mock npm registry of services/accounts serving `tarballs` (line-13-registry.expected.e2e.ts `startRegistry`). */
async function startRegistry(box: Box, tarballs: readonly Packed[]): Promise<{ url: string; stop: () => Promise<void> }> {
  const child = spawn(process.execPath, [join(accounts, 'packages', 'mock-providers', 'src', 'cli.ts'), '--registry-port', '0', ...tarballs.flatMap(packed => ['--package', packed.path])], {
    cwd: join(accounts, 'packages', 'mock-providers'), env: { ...process.env, HOME: box.home }, stdio: ['ignore', 'pipe', 'pipe'],
  })
  const url = await new Promise<string>((resolve, reject) => {
    let said = ''
    child.stdout.on('data', (chunk: Buffer) => {
      said += chunk.toString('utf8')
      const line = said.split('\n').find(text => text.startsWith('{') && text.endsWith('}'))
      if (line !== undefined) resolve((JSON.parse(line) as { registry: { url: string } }).registry.url)
    })
    child.once('exit', (code) => { reject(new Error(`the mock registry exited ${String(code)} before it said where it listens: ${said}`)) })
  })
  return {
    url,
    stop: async () => {
      if (child.exitCode !== null || child.signalCode !== null) return
      const done = new Promise<void>(resolve => child.once('exit', () => { resolve() }))
      child.kill('SIGTERM')
      await done
    },
  }
}

describe('line 10, the registry form: a listed plugin\'s built package reaches a second home at its exact version, and status never names it third-party', () => {
  const a = sandbox({ GIT_CONFIG_NOSYSTEM: '1' })
  const b = sandbox({ GIT_CONFIG_NOSYSTEM: '1' })
  let svc: FakeService
  let index: IndexServer
  let registry: { url: string; stop: () => Promise<void> } | undefined
  let coreA: Core
  let coreB: Core
  let plugin: Packed
  let stranger: Packed

  const profile = (box: Box): string => join(box.agencyHome, 'profiles', 'default')
  const dependencies = (box: Box): Record<string, string> => {
    const path = join(profile(box), 'package.json')
    return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as { dependencies?: Record<string, string> }).dependencies ?? {} : {}
  }
  /** The integrity the profile's lockfile records for `name@1.0.0`. */
  const locked = (box: Box, name: string): string | undefined => {
    const path = join(profile(box), 'pnpm-lock.yaml')
    const lock = existsSync(path) ? readFileSync(path, 'utf8') : ''
    return new RegExp(`'?${name.replace(/[/@.]/g, '\\$&')}@1\\.0\\.0'?:\\n\\s+resolution: \\{integrity: (sha512-[^,}\\s]+)`).exec(lock)?.[1]
  }
  const status = async (box: Box): Promise<string> => (await agency(box, 'status')).stdout
  /** `status` once the plugin list has settled and agency's index has been read: the stranger's package is named by then. */
  const settled = (box: Box): Promise<string> => waitFor(async () => {
    const out = await status(box)
    return out.includes('Plugins: in sync') && out.includes(`  ${STRANGER}: third-party\n`)
  }, 60_000).then(() => status(box))

  beforeAll(async () => {
    plugin = pack(a, NAME, 'sync-plugin')
    stranger = pack(a, STRANGER, 'stranger-plugin')
    registry = await startRegistry(a, [plugin, stranger])
    // As the publisher writes agency's index: the organisation's repository, and its built package by the integrity the registry gives.
    index = await serveIndex({
      '/index.json': indexDocument([{
        name: NAME, title: 'Sync plugin', repository: { url: 'https://git.example.invalid/agency-agency/sync-plugin' }, publisher: 'agency-agency',
        versions: [{ version: '1.0.0', publishTimestamp: 1, source: { type: 'git', url: 'https://git.example.invalid/agency-agency/sync-plugin', commit: 'a'.repeat(40) }, package: { type: 'npm', integrity: plugin.integrity } }],
      }], 'agency'),
    })
    svc = await fakeService()
    for (const box of [a, b]) {
      mkdirSync(box.agencyHome, { recursive: true })
      writeFileSync(join(box.agencyHome, SETTINGS_FILE), JSON.stringify({ serviceUrl: svc.url }))
      useIndex(box, `${index.url}/index.json`)
      // pnpm's own registry is the mock one, on both homes: no listed install names a registry, so the account's entry names none either.
      Object.assign(box.env, { npm_config_registry: `${registry.url}/`, pnpm_config_registry: `${registry.url}/` })
    }
    coreA = await startCore(a)
    coreB = await startCore(b)
  })
  afterAll(async () => {
    for (const core of [coreA, coreB]) await stopCore(core, 'SIGKILL')
    await svc?.close()
    await index?.close()
    await registry?.stop()
    for (const box of [a, b]) box.destroy()
  })

  it('home A installs the listed plugin\'s built package in one step and a stranger\'s package in two, then signs in: the account holds each at its exact version, from the registry pnpm\'s configuration names', async () => {
    const listed = await ask(a, 'plugin_market.install', NAME)
    expect(listed.result.status, listed.result.stdout + listed.result.stderr).toBe(0)
    expect(listed.json).toMatchObject({ bundle: NAME, version: '1.0.0', changed: true, application: 'applied' })
    const theirs = await approved(a, 'install_bundle', `${STRANGER}@1.0.0`)
    expect(theirs.result.status, theirs.result.stdout + theirs.result.stderr).toBe(0)
    expect(dependencies(a)).toEqual({ [NAME]: '1.0.0', [STRANGER]: '1.0.0' })
    expect(locked(a, NAME)).toBe(plugin.integrity)
    expect((await login(a, svc)).status).toBe(0)
    await waitFor(() => svc.plugins.plugins.length === 2, 30_000)
    expect([...svc.plugins.plugins].sort((left, right) => left.name.localeCompare(right.name))).toEqual([
      { name: NAME, spec: '1.0.0', source: 'registry', location: null, enabled: true },
      { name: STRANGER, spec: '1.0.0', source: 'registry', location: null, enabled: true },
    ])
  })

  it('home A\'s status names the stranger\'s package third-party and says nothing of the first-party one', async () => {
    const out = await settled(a)
    expect(out).toMatch(SIGNED)
    expect(out).toContain(`  ${STRANGER}: third-party\n`)
    expect(out).not.toContain(NAME)
  })

  it('home B, fresh, signs in: it installs exactly that version, the same bytes, with no command, and its status names no first-party registry plugin third-party', async () => {
    expect(dependencies(b)).toEqual({})
    expect((await login(b, svc)).status).toBe(0)
    // The account's entries are installed one after the other.
    for (const word of ['sync-plugin', 'stranger-plugin']) await waitFor(async () => (await verb(b, `${word}.hello`)) !== undefined, 60_000)
    expect(await verb(b, 'sync-plugin.hello')).toEqual({ name: NAME, pid: coreB.pid })
    expect(dependencies(b)).toEqual({ [NAME]: '1.0.0', [STRANGER]: '1.0.0' })
    expect(locked(b, NAME)).toBe(plugin.integrity)
    const out = await settled(b)
    expect(out).toMatch(SIGNED)
    expect(out).toContain(`  ${STRANGER}: third-party\n`)
    expect(out).not.toContain(NAME)
  })
})
