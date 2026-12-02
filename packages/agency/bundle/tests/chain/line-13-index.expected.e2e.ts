// Donors: packages/agency/bundle/tests/chain/line-13-store.expected.e2e.ts in this repository (the built launcher in a scratch home, a Git package in a scratch repository reached through `insteadOf`, agency's index named by AGENCY_INDEX_URL),
// scripts/store-publish.spec.ts (the publisher over fixture repositories with the `file` transport and a generator stand-in) and packages/agency/bundle/tests/service.ts (a service started as a child process on loopback port 0, which prints one JSON line with its address).
// Changed: new. Proof line 13, the index served from the store service: the REAL Worker of services/store runs under `wrangler dev --local` (a local KV, nothing deployed), the publisher of scripts/store-publish scans an organisation (GitHub's API is the one stand-in here) and writes the index to the Worker with its secret,
// the index is read back from the Worker's own address, and an agency whose AGENCY_INDEX_URL is that address lists the plugin and installs it in one step. Then a third-party repository is approved and removed through the Worker's list, and a publish that cannot read a source writes nothing.
// The Worker needs its own install: `pnpm install --frozen-lockfile --dir services/store` (./check-runtime and scripts/prove do it).
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { approve, publish, remove, type Context } from '../../../../../scripts/store-publish.ts'
import { ask, fixtures, routeGit, sandbox, startCore, stopCore, useIndex, verb, type Core } from '../helper.ts'

const root = fileURLToPath(new URL('../../../../../', import.meta.url))
const SECRET = 'a-publish-secret-of-more-than-thirty-two-characters'
const EXAMPLE = 'https://git.example.invalid/agency-agency/example-plugin'
const THIRD = 'https://git.example.invalid/acme/addon'
const GONE = 'https://git.example.invalid/acme/gone'

const box = sandbox()
Object.assign(box.env, { GIT_CONFIG_NOSYSTEM: '1' })
const folders = { example: join(box.work, 'example-plugin'), third: join(box.work, 'addon') }
// `gone` has no folder: a read of it fails as a repository that does not exist.
routeGit(box, Object.fromEntries([[EXAMPLE, folders.example], [THIRD, folders.third]].flatMap(([address, folder]) => [[address, folder], [`${address}.git`, folder]])))

/** A repository in `folder` holding a copy of `fixture`, committed and tagged `v1.0.0`; returns the commit. */
function repository(folder: string, fixture: string): string {
  mkdirSync(folder, { recursive: true })
  cpSync(fixture, folder, { recursive: true })
  const git = (...args: string[]): string => execFileSync('git', args, { cwd: folder, env: box.env, encoding: 'utf8' }).trim()
  git('init', '--initial-branch=main')
  git('add', '.')
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-m', 'fixture')
  git('tag', 'v1.0.0')
  return git('rev-parse', 'HEAD')
}

/** The Worker of services/store as its launcher starts it: loopback, a local KV in `state`, the secret handed over in the environment. */
async function startWorker(state: string): Promise<{ url: string; child: ChildProcess; stop: () => Promise<void> }> {
  const child = spawn('bash', ['scripts/dev.sh'], {
    cwd: join(root, 'services', 'store'), stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, HOME: box.home, PORT: '0', STORE_STATE_DIR: state, STORE_PUBLISH_SECRET: SECRET },
  })
  const url = await new Promise<string>((resolve, reject) => {
    let said = ''
    child.stderr.on('data', (chunk: Buffer) => { said += chunk.toString('utf8') })
    child.stdout.on('data', (chunk: Buffer) => {
      said += chunk.toString('utf8')
      const line = said.split('\n').find(text => text.startsWith('{') && text.endsWith('}'))
      if (line !== undefined) resolve((JSON.parse(line) as { url: string }).url)
    })
    child.once('exit', (code) => { reject(new Error(`the store Worker exited ${String(code)} before it said where it listens (is services/store installed?):\n${said}`)) })
  })
  return {
    url, child,
    stop: async () => {
      if (child.exitCode !== null || child.signalCode !== null) return
      const done = new Promise<void>(resolve => child.once('exit', () => { resolve() }))
      child.kill('SIGTERM')
      const timer = setTimeout(() => { child.kill('SIGKILL') }, 5000)
      await done
      clearTimeout(timer)
    },
  }
}

/** GitHub's API as a stand-in: the organisation's public repositories, which the test sets. */
async function githubApi(listed: () => string[]): Promise<{ url: string; server: Server }> {
  const server = createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(request.url?.startsWith('/orgs/agency-agency/repos') === true && !request.url.includes('page=2') ? JSON.stringify(listed().map(html_url => ({ html_url }))) : '[]')
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return { url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`, server }
}

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex')

describe('line 13: the index served by the store service: published to the Worker, read back from it, listed and installed by an agency that points at it', () => {
  let worker: Awaited<ReturnType<typeof startWorker>>
  let github: Awaited<ReturnType<typeof githubApi>>
  let core: Core | undefined
  const commits = { example: '', third: '' }
  const lines: string[] = []
  let inOrganisation: string[] = []
  const context = (): Context => ({
    git: { transports: ['file'], timeoutMs: 30000 },
    log: (line) => { lines.push(line) },
    env: { GITHUB_API_URL: github.url, AGENCY_STORE_URL: worker.url, STORE_PUBLISH_SECRET: SECRET },
    // The generator is DSH's, run by its own tests; here it is the step that names each plugin at the tagged commit, as the publisher's spec does.
    generate: (sources, output) => {
      const addresses = readFileSync(sources, 'utf8').split('\n').map(line => line.trim()).filter(line => line !== '' && !line.startsWith('#'))
      const plugins = addresses.map((address) => {
        const name = address === EXAMPLE ? 'agency-example-plugin' : `agency-${address.split('/').at(-1) as string}`
        const commit = address === EXAMPLE ? commits.example : commits.third
        return { name, title: name, description: `The ${name} plugin.`, versions: [{ version: '1.0.0', publishTimestamp: 1, source: { type: 'git', url: address, commit } }] }
      })
      writeFileSync(output, JSON.stringify({ format: 1, title: 'agency', plugins }))
      return 0
    },
  })
  /** The publisher runs in this process; Git reads the repositories through the sandbox's `insteadOf` file. */
  async function inSandbox<T>(run: () => Promise<T>): Promise<T> {
    const before = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME }
    process.env.HOME = box.home
    process.env.XDG_CONFIG_HOME = box.env.XDG_CONFIG_HOME!
    try { return await run() } finally {
      for (const [name, value] of Object.entries(before)) { if (value === undefined) delete process.env[name]; else process.env[name] = value }
    }
  }
  const get = async (path: string): Promise<Response> => fetch(`${worker.url}${path}`, { redirect: 'error' })

  beforeAll(async () => {
    commits.example = repository(folders.example, join(fixtures, 'example-plugin'))
    commits.third = repository(folders.third, join(fixtures, 'git-addon'))
    inOrganisation = [EXAMPLE]
    github = await githubApi(() => inOrganisation)
    worker = await startWorker(join(box.work, 'store-state'))
  })
  afterAll(async () => {
    await stopCore(core, 'SIGKILL')
    await worker?.stop()
    await new Promise<void>(resolve => github?.server.close(() => { resolve() }))
    box.destroy()
  })

  it('before the first publish the index is a plain not-found and the list is empty', async () => {
    expect((await get('/index.json')).status).toBe(404)
    const list = await get('/sources.txt')
    expect([list.status, await list.text()]).toEqual([200, ''])
  })

  it('a write without the secret, or with a wrong one, changes nothing', async () => {
    for (const authorization of [undefined, 'Bearer not-the-secret-not-the-secret-not-the-secret']) {
      const put = await fetch(`${worker.url}/index.json`, { method: 'PUT', body: '{}', ...authorization === undefined ? {} : { headers: { authorization } } })
      expect(put.status).toBe(401)
    }
    expect((await get('/index.json')).status).toBe(404)
  })

  it('the publisher scans the organisation, writes the index to the Worker, and the Worker serves those very bytes', async () => {
    const dry = await inSandbox(async () => publish(context(), { dryRun: true }))
    expect(dry.code).toBe(0)
    const result = await inSandbox(async () => publish(context()))
    expect(result).toMatchObject({ code: 0, listed: [EXAMPLE] })
    const served = await get('/index.json')
    expect([served.status, served.headers.get('content-type')]).toEqual([200, 'application/json'])
    const body = await served.text()
    expect(body).toBe(result.index)
    expect(served.headers.get('etag')).toBe(`"${sha256(body)}"`)
    expect((JSON.parse(body) as { plugins: { name: string }[] }).plugins.map(plugin => plugin.name)).toEqual(['agency-example-plugin'])
    // A second run finds the same index there and writes nothing.
    lines.length = 0
    expect((await inSandbox(async () => publish(context()))).code).toBe(0)
    expect(lines.join('\n')).toContain('already has this index')
  })

  it('an agency whose AGENCY_INDEX_URL is the Worker\'s address lists the plugin as first-party and installs it in one step', async () => {
    useIndex(box, `${worker.url}/index.json`)
    core = await startCore(box)
    const listed = await ask(box, 'plugin_market.list_plugins')
    expect(listed.result.status, listed.result.stderr).toBe(0)
    expect((listed.json as { entries: { name: string }[] }).entries.map(entry => entry.name)).toEqual(['agency-example-plugin'])
    const shown = await ask(box, 'plugin_market.show', 'agency-example-plugin')
    expect(shown.json).toMatchObject({ name: 'agency-example-plugin', standing: 'first-party' })
    const { json, result } = await ask(box, 'plugin_market.install', 'agency-example-plugin')
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(json).toMatchObject({ bundle: 'agency-example-plugin', version: '1.0.0', changed: true, application: 'applied' })
    expect(await verb(box, 'example.hello')).toEqual({ hello: 'agency', version: '1.0.0' })
  })

  it('approving a third-party repository adds it to the Worker\'s list and its index entry; removing it takes both away again', async () => {
    expect((await inSandbox(async () => approve(THIRD, context()))).code).toBe(0)
    expect(await (await get('/sources.txt')).text()).toBe(`${THIRD}\n`)
    const listed = (JSON.parse(await (await get('/index.json')).text()) as { plugins: { name: string }[] }).plugins.map(plugin => plugin.name).sort()
    expect(listed).toEqual(['agency-addon', 'agency-example-plugin'])
    expect((await inSandbox(async () => remove(THIRD, context()))).code).toBe(0)
    expect(await (await get('/sources.txt')).text()).toBe('')
    expect((JSON.parse(await (await get('/index.json')).text()) as { plugins: unknown[] }).plugins).toHaveLength(1)
  })

  it('an approved repository that cannot be read publishes nothing, and the index the Worker holds stays', async () => {
    const before = await (await get('/index.json')).text()
    // The list is written straight to the Worker, as a hand edit would: a repository that does not exist.
    const put = await fetch(`${worker.url}/sources.txt`, { method: 'PUT', body: `${GONE}\n`, headers: { authorization: `Bearer ${SECRET}` } })
    expect(put.status).toBe(200)
    const result = await inSandbox(async () => publish(context()))
    expect(result.code).not.toBe(0)
    expect(await (await get('/index.json')).text()).toBe(before)
  })

  it('the Worker refuses an index that is not valid and keeps the one it holds', async () => {
    const before = await (await get('/index.json')).text()
    const put = await fetch(`${worker.url}/index.json`, { method: 'PUT', body: '{"format":2}', headers: { authorization: `Bearer ${SECRET}` } })
    expect(put.status).toBe(400)
    expect(await (await get('/index.json')).text()).toBe(before)
  })
})
