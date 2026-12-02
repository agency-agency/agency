// Donors: scripts/store-index.spec.ts (this repository: a Git repository per address routed through a private home, a generator stand-in) and packages/agency/repo-facts/tests/support.ts (`serve`: an http server on loopback).
// Changed: new. GitHub's API and the store service are stand-in servers on loopback; the repositories are fixtures read over the `file` transport. Nothing here uses the network.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import type { ServerResponse } from 'node:http'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FILE, repository, routeAddresses, scratch, serve } from '../packages/agency/repo-facts/tests/support.ts'
import { parseSources, ROOT } from './store-index.ts'
import { approve, canonicalSource, editList, judgeSource, listOrganisation, main, publish, remove, scanOrganisation, withoutFileIcons, type Context } from './store-publish.ts'
import { readDocument, storeAddress, STORE_ADDRESS, STORE_SECRET_NAME } from './store-service.ts'
import { manifest as registryManifest, registry as registryStandIn, type Release } from './registry-stand-in.ts'

const SECRET = 'test-secret-value'
const manifest = (extra: object = {}) => JSON.stringify({ name: 'widget', version: '1.0.0', agency: { bundle: { patch: './cordis.patch.yml' } }, ...extra })
const first = (name: string) => `https://github.com/agency-agency/${name}`
const third = (name: string) => `https://github.com/acme/${name}`

interface Made { readonly address: string; readonly commit: string }
const fixtures: Record<string, ReturnType<typeof repository>> = {}
const commits: Record<string, string> = {}

/** A repository at `address` with `files` committed, tagged `tag` unless null. Routed in one home: call `route()` after making all of a test's. */
function make(address: string, files: Record<string, string>, tag: string | null = 'v1.0.0'): Made {
  const fixture = repository()
  fixture.write(files)
  const commit = fixture.commit()
  if (tag !== null) fixture.git(['tag', tag])
  fixtures[address] = fixture
  commits[address] = commit
  return { address, commit }
}
const route = (): void => { routeAddresses({ ...fixtures }) }
const plugin = (name: string): Record<string, string> => ({ 'package.json': manifest({ name }) })

/**
 * What `generate` writes: one plugin per source, each at the tagged commit `make` made, named `agency-<repository>` unless `names` gives the name.
 * As the real generator does, a name a source before it lists is not listed again ("listed by more than one source; keeping the first").
 */
const generator = (map: Record<string, string>, names: Record<string, string> = {}) => (sources: string, output: string): number => {
  const lines = parseSources(readFileSync(sources, 'utf8'))
  const seen = new Set<string>()
  const plugins = lines.flatMap((address) => {
    const name = names[address] ?? `agency-${address.split('/').at(-1) as string}`
    if (seen.has(name)) return []
    seen.add(name)
    return [{ name, title: name, description: `The ${name} plugin.`, versions: [{ version: '1.0.0', publishTimestamp: 1, source: { type: 'git', url: address, commit: map[address] } }] }]
  })
  writeFileSync(output, JSON.stringify({ format: 1, title: 'agency', plugins }))
  return 0
}

const send = (response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void => {
  response.writeHead(status, { 'content-type': 'application/json', ...headers })
  response.end(typeof body === 'string' ? body : JSON.stringify(body))
}

interface GitHub { repositories: { html_url: string; archived?: boolean; private?: boolean }[]; repos: Record<string, { private?: boolean } | number>; orgStatus?: number; authorizations: (string | undefined)[] }

/** GitHub's API as a stand-in: the organisation listing (paged as GitHub pages it) and `GET /repos/{owner}/{repo}`. */
async function github(state: GitHub) {
  return serve((request, response) => {
    state.authorizations.push(request.headers.authorization)
    const url = new URL(request.url ?? '/', 'http://x')
    if (url.pathname === '/orgs/agency-agency/repos') {
      if (state.orgStatus !== undefined) { send(response, state.orgStatus, { message: 'API rate limit exceeded' }, { 'x-ratelimit-remaining': '0' }); return }
      const per = Number(url.searchParams.get('per_page')); const page = Number(url.searchParams.get('page'))
      send(response, 200, state.repositories.slice((page - 1) * per, page * per))
      return
    }
    const known = state.repos[url.pathname.replace('/repos/', '')]
    if (known === undefined) send(response, 404, { message: 'Not Found' })
    else if (typeof known === 'number') send(response, known, { message: 'x' })
    else send(response, 200, known)
  })
}

const sha = (text: string): string => createHash('sha256').update(text).digest('hex')

interface Store { index?: string; sources: string | undefined; puts: { path: string; body: string; authorization: string | undefined }[]; refuse?: number; answerSha?: string; noList?: boolean }

/** The store service as a stand-in: GET and PUT of /index.json and /sources.txt, the PUT with the bearer secret. */
async function store(state: Store) {
  return serve((request, response) => {
    const path = new URL(request.url ?? '/', 'http://x').pathname
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      if (request.method === 'GET') {
        const body = path === '/index.json' ? state.index : path === '/sources.txt' ? state.sources : undefined
        // As the service answers: a missing index is a JSON 404; a list never written is an empty 200.
        if (path === '/sources.txt' && state.noList === true) send(response, 404, { error: 'not_found' })
        else if (path === '/sources.txt' && body === undefined) send(response, 200, '', { 'content-type': 'text/plain; charset=utf-8' })
        else if (body === undefined) send(response, 404, { error: 'not_found' })
        else send(response, 200, body)
        return
      }
      const body = Buffer.concat(chunks).toString('utf8')
      state.puts.push({ path, body, authorization: request.headers.authorization })
      if (request.headers.authorization !== `Bearer ${SECRET}`) { send(response, 401, { error: 'unauthorized' }, { 'www-authenticate': 'Bearer' }); return }
      if (state.refuse !== undefined) { send(response, state.refuse, { error: state.refuse >= 500 ? 'storage_unavailable' : 'invalid_request', ...state.refuse >= 500 ? {} : { reason: `refused, and by the way ${SECRET}` } }); return }
      const current = path === '/index.json' ? state.index : state.sources
      if (path === '/index.json') state.index = body; else state.sources = body
      send(response, 200, { ok: true, document: path.slice(1), changed: current !== body, kept: `kept/${path.slice(1)}/t/${sha(body)}`, sha256: state.answerSha ?? sha(body), bytes: Buffer.byteLength(body) })
    })
  })
}

interface World { context: Context; log: string[]; gh: GitHub; service: Store; urls: { github: string; store: string } }

async function world(options: { org?: Made[]; extraListed?: GitHub['repositories']; approved?: string; env?: NodeJS.ProcessEnv; index?: string; names?: Record<string, string>; registry?: string } = {}): Promise<World> {
  route()
  const gh: GitHub = {
    repositories: [...(options.org ?? []).map(made => ({ html_url: made.address })), ...options.extraListed ?? []],
    repos: Object.fromEntries(Object.keys(fixtures).map(address => [new URL(address).pathname.slice(1), {}])),
    authorizations: [],
  }
  const service: Store = { sources: options.approved ?? '', puts: [], ...options.index === undefined ? {} : { index: options.index } }
  const github_ = await github(gh)
  const store_ = await store(service)
  const log: string[] = []
  const context: Context = {
    git: FILE, log: (line) => { log.push(line) },
    generate: generator(commits, options.names),
    ...options.registry === undefined ? {} : { registry: options.registry },
    env: { GITHUB_API_URL: github_.url, AGENCY_STORE_URL: store_.url, [STORE_SECRET_NAME]: SECRET, ...options.env },
  }
  return { context, log, gh, service, urls: { github: github_.url, store: store_.url } }
}

const reset = (): void => { for (const key of Object.keys(fixtures)) { delete fixtures[key]; delete commits[key] } }
const text = (found: World): string => found.log.join('\n')

describe('judgeSource', () => {
  it('lists a repository whose newest version tag declares agency.bundle', async () => {
    reset()
    const widget = make(third('widget'), plugin('widget'))
    route()
    expect(await judgeSource(widget.address, { git: FILE })).toMatchObject({ kind: 'listed', ref: 'v1.0.0', commit: widget.commit })
  })

  it.each([
    ['has no version tag', { 'package.json': manifest() }, null, /no version tag/u],
    ['declares no agency.bundle', { 'package.json': JSON.stringify({ name: 'x', version: '1.0.0' }) }, 'v1.0.0', /does not declare agency\.bundle/u],
    ['declares only dsh.bundle', { 'package.json': JSON.stringify({ name: 'x', version: '1.0.0', dsh: { bundle: {} } }) }, 'v1.0.0', /DSH plugin/u],
    ['says "private": true', { 'package.json': manifest({ private: true }) }, 'v1.0.0', /"private": true/u],
    ['has no package.json', { 'README.md': 'x' }, 'v1.0.0', /no package\.json/u],
    ['has a package.json that is not JSON', { 'package.json': '{' }, 'v1.0.0', /not JSON/u],
  ] as const)('passes over, as a definite answer, a repository that %s', async (_name, files, tag, reason) => {
    reset()
    const found = make(third('widget'), { ...files }, tag)
    route()
    expect(await judgeSource(found.address, { git: FILE })).toMatchObject({ kind: 'passed', reason: expect.stringMatching(reason) as string })
  })

  it('judges by the newest version tag, not an older one', async () => {
    reset()
    const fixture = repository()
    fixture.write(plugin('widget'))
    fixture.commit()
    fixture.git(['tag', 'v1.0.0'])
    fixture.write({ 'package.json': JSON.stringify({ name: 'widget', version: '2.0.0' }) })
    fixture.commit()
    fixture.git(['tag', 'v2.0.0'])
    fixtures[third('widget')] = fixture
    route()
    expect(await judgeSource(third('widget'), { git: FILE })).toMatchObject({ kind: 'passed', reason: expect.stringContaining('v2.0.0') as string })
  })

  it('passes over an empty repository as an answer', async () => {
    reset()
    fixtures[third('empty')] = repository()
    route()
    expect(await judgeSource(third('empty'), { git: FILE })).toMatchObject({ kind: 'passed', reason: expect.stringContaining('no commit') as string })
  })

  it('does not take a read that failed for an answer about the repository', async () => {
    reset()
    route()
    const verdict = await judgeSource(third('nowhere'), { git: FILE })
    expect(verdict.kind).toBe('unreadable')
  })

  it('names a ref and a text that is no repository as definite answers', async () => {
    expect(await judgeSource('acme/widget@v1.0.0', {})).toMatchObject({ kind: 'passed' })
    expect(await judgeSource('left-pad', {})).toMatchObject({ kind: 'passed' })
  })
})

describe('judgeSource: an approved source asks GitHub whether it is there', () => {
  it('passes over a repository GitHub does not know, and one it says is private', async () => {
    reset()
    const widget = make(third('widget'), plugin('widget'))
    const secret = make(third('secret'), plugin('secret'))
    const found = await world()
    delete found.gh.repos['acme/widget']
    found.gh.repos['acme/secret'] = { private: true }
    expect(await judgeSource(widget.address, found.context, true)).toMatchObject({ kind: 'passed', reason: expect.stringContaining('does not exist') as string })
    expect(await judgeSource(secret.address, found.context, true)).toMatchObject({ kind: 'passed', reason: expect.stringContaining('private') as string })
  })

  it('cannot tell when GitHub fails or limits the rate, and says so', async () => {
    reset()
    const widget = make(third('widget'), plugin('widget'))
    const found = await world()
    found.gh.repos['acme/widget'] = 500
    expect(await judgeSource(widget.address, found.context, true)).toMatchObject({ kind: 'unreadable', reason: expect.stringContaining('HTTP 500') as string })
    found.gh.repos['acme/widget'] = 429
    expect(await judgeSource(widget.address, found.context, true)).toMatchObject({ kind: 'unreadable', reason: expect.stringContaining('rate limit') as string })
  })

  it('cannot tell when GitHub cannot be reached', async () => {
    reset()
    const widget = make(third('widget'), plugin('widget'))
    route()
    const verdict = await judgeSource(widget.address, { git: FILE, env: { GITHUB_API_URL: 'http://127.0.0.1:1' } }, true)
    expect(verdict.kind).toBe('unreadable')
  })
})

describe('the organisation scan', () => {
  it('lists the plugins and names every repository it passes over, archived ones too', async () => {
    reset()
    const org = [make(first('example'), plugin('example')), make(first('docs'), { 'README.md': 'x' }), make(first('untagged'), plugin('untagged'), null)]
    const found = await world({ org, extraListed: [{ html_url: first('old'), archived: true }, { html_url: first('hidden'), private: true }] })
    const verdicts = await scanOrganisation(found.context)
    expect(verdicts.filter(verdict => verdict.kind === 'listed').map(verdict => verdict.source)).toEqual([first('example')])
    const passed = Object.fromEntries(verdicts.flatMap(verdict => verdict.kind === 'passed' ? [[verdict.source, verdict.reason]] : []))
    expect(passed[first('docs')]).toMatch(/no package\.json/u)
    expect(passed[first('untagged')]).toMatch(/no version tag/u)
    expect(passed[first('old')]).toMatch(/archived/u)
    expect(passed[first('hidden')]).toMatch(/private/u)
  })

  it('reads every page of the listing', async () => {
    reset()
    const found = await world({ extraListed: Array.from({ length: 230 }, (_, index) => ({ html_url: first(`r${String(index)}`) })) })
    const { repositories } = await listOrganisation(found.context)
    expect(repositories).toHaveLength(230)
  })

  it('sends the token when the environment has one, and works without one', async () => {
    reset()
    const without = await world()
    await listOrganisation(without.context)
    expect(without.gh.authorizations).toEqual([undefined])
    const withToken = await world({ env: { GITHUB_TOKEN: 'tok' } })
    await listOrganisation(withToken.context)
    expect(withToken.gh.authorizations).toEqual(['Bearer tok'])
  })

  it('answers "could not read" when the listing is rate limited, and no repository is named as passed over', async () => {
    reset()
    const found = await world()
    found.gh.orgStatus = 403
    const verdicts = await scanOrganisation(found.context)
    expect(verdicts).toEqual([expect.objectContaining({ kind: 'unreadable', reason: expect.stringContaining('rate limit') as string })])
  })
})

describe('publish', () => {
  it('writes the index to the service with the secret: the scan and the approved list, every other source named', async () => {
    reset()
    const org = [make(first('example'), plugin('example')), make(first('docs'), { 'README.md': 'x' })]
    const approved = make(third('widget'), plugin('widget'))
    const found = await world({ org, approved: `# approved\n${approved.address}\n` })
    const result = await publish(found.context)
    expect(result.code).toBe(0)
    expect(found.service.puts).toHaveLength(1)
    expect(found.service.puts[0]).toMatchObject({ path: '/index.json', authorization: `Bearer ${SECRET}` })
    const index = JSON.parse(found.service.puts[0]?.body ?? '{}') as { plugins: { name: string; publisher: string; metadata?: { labels: string[] } }[] }
    expect(index.plugins.map(entry => entry.name).sort()).toEqual(['agency-example', 'agency-widget'])
    expect(index.plugins.find(entry => entry.name === 'agency-example')?.metadata?.labels).toContain('first-party')
    expect(index.plugins.find(entry => entry.name === 'agency-widget')?.publisher).toBe('acme')
    expect(text(found)).toContain(`passed over ${first('docs')}`)
  })

  it('leaves out an approved source that answers no, publishes the rest and ends red', async () => {
    reset()
    const org = [make(first('example'), plugin('example'))]
    const bare = make(third('bare'), { 'package.json': JSON.stringify({ name: 'bare', version: '1.0.0' }) })
    const found = await world({ org, approved: `${bare.address}\nhttps://github.com/acme/gone\n` })
    const result = await publish(found.context)
    expect(result.code).toBe(1)
    expect(found.service.puts.map(put => put.path)).toEqual(['/index.json'])
    expect((JSON.parse(found.service.puts[0]?.body ?? '{}') as { plugins: unknown[] }).plugins).toHaveLength(1)
    expect(text(found)).toContain(`LEFT OUT approved ${bare.address}`)
    expect(text(found)).toContain('LEFT OUT approved https://github.com/acme/gone')
  })

  it('publishes nothing when an approved source could not be read, even though the others answered', async () => {
    reset()
    const org = [make(first('example'), plugin('example'))]
    const found = await world({ org, approved: `${third('widget')}\n`, index: '{"old":true}' })
    // GitHub knows the repository (a public one) but Git cannot read it: no answer about it.
    found.gh.repos['acme/widget'] = {}
    const result = await publish(found.context)
    expect(result.code).toBe(3)
    expect(found.service.puts).toEqual([])
    expect(found.service.index).toBe('{"old":true}')
    expect(text(found)).toContain(`could not read ${third('widget')}`)
  })

  it('publishes nothing when the scan is rate limited', async () => {
    reset()
    const found = await world({ org: [make(first('example'), plugin('example'))] })
    found.gh.orgStatus = 403
    expect((await publish(found.context)).code).toBe(3)
    expect(found.service.puts).toEqual([])
  })

  it('publishes nothing when the scan lists no plugin: that is taken for a failed scan', async () => {
    reset()
    const found = await world({ extraListed: [{ html_url: first('docs') }], index: '{"old":true}' })
    expect((await publish(found.context)).code).toBe(3)
    expect(found.service.puts).toEqual([])
  })

  it('publishes nothing when the approved list cannot be read from the service', async () => {
    reset()
    const found = await world({ org: [make(first('example'), plugin('example'))] })
    // The real service answers an empty list before the first write; a 404 is an address that is not the service's.
    found.service.noList = true
    expect((await publish(found.context)).code).toBe(4)
    expect(found.service.puts).toEqual([])
  })

  it('publishes nothing when the index cannot be made', async () => {
    reset()
    const found = await world({ org: [make(first('example'), plugin('example'))] })
    expect((await publish({ ...found.context, generate: () => 1 })).code).toBe(3)
    expect(found.service.puts).toEqual([])
    // No file is committed any more: the words say no index is made, not that a file is unchanged.
    expect(text(found)).toContain('the generator could not read every source (each warning above names the source and why), so no index is made')
    expect(text(found)).not.toContain('store/index.json')
  })

  it('does not write an index the service already has: it hands back the bytes the service holds, which change nothing', async () => {
    reset()
    const found = await world({ org: [make(first('example'), plugin('example'))] })
    expect((await publish(found.context)).code).toBe(0)
    expect(found.service.puts).toHaveLength(1)
    const held = found.service.index
    expect((await publish(found.context)).code).toBe(0)
    expect(found.service.puts.map(put => put.body)).toEqual([held, held])
    expect(found.service.index).toBe(held)
    expect(text(found)).toContain('already has this index')
  })

  it('ends red on an hour when nothing changed if the service does not take the secret', async () => {
    reset()
    const found = await world({ org: [make(first('example'), plugin('example'))] })
    expect((await publish(found.context)).code).toBe(0)
    const held = found.service.index
    for (const wrong of ['wrong', 'short']) {
      const log: string[] = []
      const result = await publish({ ...found.context, log: (line) => { log.push(line) }, env: { ...found.context.env, [STORE_SECRET_NAME]: wrong } })
      expect(result.code, wrong).toBe(4)
      expect(log.join('\n'), wrong).toContain('PUT /index.json answered HTTP 401: unauthorized')
      expect(log.join('\n'), wrong).not.toContain('already has this index')
    }
    expect(found.service.index).toBe(held)
  })

  it('leaves out an approved repository that breaks a rule of the curated store, names the rule and publishes the rest', async () => {
    reset()
    const org = [make(first('example'), plugin('example'))]
    // A cover without its alt text: agency's strict reading of its own members refuses it.
    const pictured = make(third('pictured'), { 'package.json': manifest({ name: 'pictured', agency: { bundle: { patch: './cordis.patch.yml' }, cover: { path: 'cover.png' } } }) })
    const widget = make(third('widget'), plugin('widget'))
    const found = await world({ org, approved: `${pictured.address}\n${widget.address}\n` })
    const result = await publish(found.context)
    expect(result.code).toBe(1)
    expect(result.leftOut.map(verdict => verdict.source)).toEqual([pictured.address])
    expect(found.service.puts.map(put => put.path)).toEqual(['/index.json'])
    const index = JSON.parse(found.service.puts[0]?.body ?? '{}') as { plugins: { name: string }[] }
    expect(index.plugins.map(entry => entry.name).sort()).toEqual(['agency-example', 'agency-widget'])
    expect(text(found)).toContain(`LEFT OUT approved ${pictured.address}: it breaks a rule of the curated store: image-shape: agency.cover (cover.png) needs an alt text`)
    // A rule checked only once the others pass (the newest tag is not the listed version) leaves a second one out in a later round.
    reset()
    const tagged = make(third('retagged'), plugin('retagged'))
    fixtures[tagged.address]?.write({ 'package.json': manifest({ name: 'retagged', version: '2.0.0' }) })
    fixtures[tagged.address]?.commit()
    fixtures[tagged.address]?.git(['tag', 'v2.0.0'])
    const again = make(third('pictured'), { 'package.json': manifest({ name: 'pictured', agency: { bundle: { patch: './cordis.patch.yml' }, cover: { path: 'cover.png' } } }) })
    const rounds = await world({ org: [make(first('example'), plugin('example'))], approved: `${again.address}\n${tagged.address}\n` })
    const both = await publish(rounds.context)
    expect(both.code).toBe(1)
    expect(both.leftOut.map(verdict => verdict.source)).toEqual([again.address, tagged.address])
    expect(text(rounds)).toContain(`LEFT OUT approved ${tagged.address}: it breaks a rule of the curated store: newest-unlisted:`)
    expect((JSON.parse(rounds.service.puts[0]?.body ?? '{}') as { plugins: { name: string }[] }).plugins.map(entry => entry.name)).toEqual(['agency-example'])
    // The organisation's own repository breaking a rule still stops the run, the approved list naming it too or not: nothing is published.
    reset()
    const own = make(first('pictured'), { 'package.json': manifest({ name: 'pictured', agency: { bundle: { patch: './cordis.patch.yml' }, cover: { path: 'cover.png' } } }) })
    const stopped = await world({ org: [make(first('example'), plugin('example')), own], approved: `${own.address}\n`, index: '{"old":true}' })
    expect((await publish(stopped.context)).code).toBe(3)
    expect(stopped.service.puts).toEqual([])
  })

  it('ends with the service\'s refusal, and never prints the secret', async () => {
    reset()
    const found = await world({ org: [make(first('example'), plugin('example'))] })
    found.service.refuse = 422
    expect((await publish(found.context)).code).toBe(4)
    expect(text(found)).toContain('HTTP 422')
    expect(text(found)).toContain('invalid_request: refused')
    expect(text(found)).not.toContain(SECRET)
  })

  it('names the service\'s error code when it cannot store, and reads that as nothing published', async () => {
    reset()
    const found = await world({ org: [make(first('example'), plugin('example'))] })
    found.service.refuse = 503
    expect((await publish(found.context)).code).toBe(4)
    expect(text(found)).toContain('HTTP 503: storage_unavailable')
  })

  it('does not call a publish done unless the answer carries the sha256 of the document sent', async () => {
    reset()
    const found = await world({ org: [make(first('example'), plugin('example'))] })
    found.service.answerSha = 'f'.repeat(64)
    expect((await publish(found.context)).code).toBe(4)
    expect(text(found)).toContain('did not confirm the document')
    expect(text(found)).not.toContain('published the index')
  })

  it('does nothing without the secret, and a dry run does not need it and writes nothing', async () => {
    reset()
    const found = await world({ org: [make(first('example'), plugin('example'))], env: { [STORE_SECRET_NAME]: '' } })
    expect((await publish(found.context)).code).toBe(4)
    expect(found.service.puts).toEqual([])
    const dry = await publish(found.context, { dryRun: true })
    expect(dry.code).toBe(0)
    expect(dry.index).toContain('agency-example')
    expect(found.service.puts).toEqual([])
  })

  it('says an answer that is not the service\'s was another\'s, without quoting a host\'s error page', async () => {
    const page = '<!DOCTYPE html> <!--[if lt IE 7]> <html class="no-js ie6 oldie" lang="en-US"> <title>SSL handshake failed</title>'
    const fetch_ = (async () => new Response(page, { status: 525, headers: { 'content-type': 'text/html' } })) as typeof fetch
    const read = readDocument('/sources.txt', { address: 'https://store.example.invalid', fetch: fetch_, env: {} })
    await expect(read).rejects.toThrow('GET /sources.txt answered HTTP 525: an answer that is not JSON, so not the store service\'s')
    await expect(readDocument('/sources.txt', { address: 'https://store.example.invalid', fetch: fetch_, env: {} })).rejects.not.toThrow(/DOCTYPE|<html/u)
  })

  it('keeps the live address and the secret name in one place each', () => {
    expect(storeAddress({ env: {} })).toBe(STORE_ADDRESS)
    expect(() => storeAddress({ address: 'http://example.com' })).toThrow(/https/u)
    expect(storeAddress({ address: 'http://127.0.0.1:9/' })).toBe('http://127.0.0.1:9')
  })
})

describe('publish: the registry form of a first-party plugin', () => {
  const scoped = (name: string): Record<string, string> => ({ 'package.json': manifest({ name }) })
  const release = (extra: Release = {}): Record<string, Release> => ({ '1.0.0': extra })
  const indexOf = (found: World) => JSON.parse(found.service.puts.find(put => put.path === '/index.json')?.body ?? '{}') as { plugins: { name: string; versions: { package?: unknown }[] }[] }

  it('writes `package` on the version the registry holds, with the registry\'s integrity', async () => {
    reset()
    const example = make(first('example'), scoped('@agency-agency/example'))
    const registry = await registryStandIn({ '@agency-agency/example': release() })
    const found = await world({ org: [example], names: { [example.address]: '@agency-agency/example' }, registry: registry.url })
    expect((await publish(found.context)).code).toBe(0)
    expect(indexOf(found).plugins[0]?.versions[0]?.package).toEqual({ type: 'npm', integrity: expect.stringMatching(/^sha512-/u) as string })
    expect(text(found)).toMatch(/store-index: listed @agency-agency\/example 1\.0\.0 with its registry form \(sha512-/u)
    expect(registry.requests).toContain('/@agency-agency%2fexample')
  })

  it('names a version that fails a check, publishes the index without its `package`, and stays green', async () => {
    reset()
    const example = make(first('example'), scoped('@agency-agency/example'))
    const registry = await registryStandIn({ '@agency-agency/example': release({ manifest: registryManifest({ deprecated: 'x' }, '@agency-agency/example') }) })
    const found = await world({ org: [example], names: { [example.address]: '@agency-agency/example' }, registry: registry.url })
    const result = await publish(found.context)
    expect(result.code).toBe(0)
    expect(indexOf(found).plugins[0]?.versions[0]).not.toHaveProperty('package')
    expect(text(found)).toContain('store-index: listed @agency-agency/example 1.0.0 without its registry form: it is deprecated')
  })

  it('publishes nothing when the registry cannot be read, and the current index stays', async () => {
    reset()
    const example = make(first('example'), scoped('@agency-agency/example'))
    const registry = await registryStandIn({ '@agency-agency/example': release() })
    registry.mode.packument = 503
    const found = await world({ org: [example], names: { [example.address]: '@agency-agency/example' }, registry: registry.url, index: '{"old":true}' })
    expect((await publish(found.context)).code).toBe(3)
    expect(found.service.puts).toEqual([])
    expect(found.service.index).toBe('{"old":true}')
    expect(text(found)).toContain('@agency-agency/example: read: the registry')
    expect(text(found)).toContain('registry answered HTTP 503')
    expect(text(found)).toContain('the index could not be made, so nothing is published and the current index stays')
  })

  it('never gives an approved repository a registry form, and never asks the registry about one', async () => {
    reset()
    const org = [make(first('example'), plugin('example'))]
    const widget = make(third('widget'), plugin('widget'))
    const registry = await registryStandIn({ 'agency-widget': release({ manifest: registryManifest({}, 'agency-widget') }) })
    const found = await world({ org, approved: `${widget.address}\n`, registry: registry.url })
    expect((await publish(found.context)).code).toBe(0)
    expect(JSON.stringify(indexOf(found))).not.toContain('"package"')
    expect(registry.requests).toEqual([])
  })

  it('leaves out an approved repository that names itself in the organisation\'s scope, and the registry is not asked', async () => {
    reset()
    const org = [make(first('example'), plugin('example'))]
    const widget = make(third('widget'), scoped('@agency-agency/widget'))
    const registry = await registryStandIn({ '@agency-agency/widget': release({ manifest: registryManifest({}, '@agency-agency/widget') }) })
    const found = await world({ org, approved: `${widget.address}\n`, registry: registry.url, names: { [widget.address]: '@agency-agency/widget' } })
    const result = await publish(found.context)
    expect(result.code).toBe(1)
    expect(result.leftOut.map(verdict => verdict.source)).toEqual([widget.address])
    expect(text(found)).toContain(`LEFT OUT approved ${widget.address}: it breaks a rule of the curated store: scope-owner:`)
    expect(indexOf(found).plugins.map(entry => entry.name)).toEqual(['agency-example'])
    expect(registry.requests).toEqual([])
  })

  it('refuses to approve a repository that names itself in the organisation\'s scope, and changes nothing', async () => {
    reset()
    const org = [make(first('example'), plugin('example'))]
    const widget = make(third('widget'), scoped('@agency-agency/widget'))
    const found = await world({ org, approved: '# approved\n', names: { [widget.address]: '@agency-agency/widget' } })
    expect((await approve('acme/widget', found.context)).code).toBe(1)
    expect(found.service.puts).toEqual([])
    expect(found.service.sources).toBe('# approved\n')
    expect(text(found)).toContain('@agency-agency/widget: scope-owner: the name is in the @agency-agency/ scope')
    expect(text(found)).toContain(`refused ${widget.address}: it breaks the rules of the curated store above; the approved list is unchanged`)
  })
})

describe('publish: one package name, one repository', () => {
  const same = (address: string): Record<string, string> => ({ [address]: 'shared' })
  const indexNames = (found: World) => (JSON.parse(found.service.puts.find(put => put.path === '/index.json')?.body ?? '{"plugins":[]}') as { plugins: { name: string; versions: { source: { url: string } }[] }[] }).plugins.map(entry => `${entry.name} from ${entry.versions[0]?.source.url}`)

  it('leaves out an approved repository whose package name another listed plugin has, names both, publishes the rest and ends red', async () => {
    reset()
    const org = [make(first('example'), plugin('shared'))]
    const copy = make(third('copy'), plugin('shared'))
    const widget = make(third('widget'), plugin('widget'))
    const found = await world({ org, approved: `${copy.address}\n${widget.address}\n`, names: { [first('example')]: 'shared', [copy.address]: 'shared' } })
    const result = await publish(found.context)
    expect(result.code).toBe(1)
    expect(result.leftOut.map(verdict => verdict.source)).toEqual([copy.address])
    expect(text(found)).toContain(`LEFT OUT approved ${copy.address}: it breaks a rule of the curated store: duplicate-name: its package is named shared, which ${first('example')} already lists`)
    expect(indexNames(found).sort()).toEqual([`agency-widget from ${widget.address}`, `shared from ${first('example')}`])
  })

  it('keeps the first approved repository of a name and leaves out the next', async () => {
    reset()
    const org = [make(first('example'), plugin('example'))]
    const one = make(third('one'), plugin('shared'))
    const two = make(third('two'), plugin('shared'))
    const found = await world({ org, approved: `${one.address}\n${two.address}\n`, names: { ...same(one.address), ...same(two.address) } })
    const result = await publish(found.context)
    expect(result.code).toBe(1)
    expect(result.leftOut.map(verdict => verdict.source)).toEqual([two.address])
    expect(indexNames(found).sort()).toEqual([`agency-example from ${first('example')}`, `shared from ${one.address}`])
  })

  it('stops the run, publishing nothing, when two repositories of the organisation have one name', async () => {
    reset()
    const one = make(first('one'), plugin('shared'))
    const two = make(first('two'), plugin('shared'))
    const found = await world({ org: [one, two], names: { ...same(one.address), ...same(two.address) }, index: '{"old":true}' })
    expect((await publish(found.context)).code).toBe(3)
    expect(found.service.puts).toEqual([])
    expect(found.service.index).toBe('{"old":true}')
    expect(text(found)).toContain(`store-index: ${two.address}: duplicate-name: its package is named shared, which ${one.address} already lists`)
    expect(text(found)).toContain('the index could not be made, so nothing is published and the current index stays')
  })
})

describe('approve and remove', () => {
  it('approves a repository that qualifies: the list, then the index', async () => {
    reset()
    const org = [make(first('example'), plugin('example'))]
    const widget = make(third('widget'), plugin('widget'))
    const found = await world({ org, approved: '# approved\n' })
    expect((await approve('acme/widget', found.context)).code).toBe(0)
    expect(found.service.puts.map(put => put.path)).toEqual(['/sources.txt', '/index.json'])
    expect(found.service.sources).toBe(`# approved\n${widget.address}\n`)
    expect(found.service.index).toContain('agency-widget')
  })

  it.each([
    ['has no agency.bundle', { 'package.json': JSON.stringify({ name: 'x', version: '1.0.0' }) }, 'v1.0.0'],
    ['has no version tag', plugin('x'), null],
    ['is private', plugin('x'), 'v1.0.0'],
  ] as const)('refuses a repository that %s, and changes nothing', async (name, files, tag) => {
    reset()
    const org = [make(first('example'), plugin('example'))]
    make(third('other'), { ...files }, tag)
    const found = await world({ org, approved: '# approved\n' })
    if (name === 'is private') found.gh.repos['acme/other'] = { private: true }
    expect((await approve('acme/other', found.context)).code).toBe(1)
    expect(found.service.puts).toEqual([])
    expect(found.service.sources).toBe('# approved\n')
    expect(text(found)).toContain('refused')
  })

  it('refuses a repository GitHub does not know, a ref, and a text that is no repository', async () => {
    reset()
    const found = await world({ org: [make(first('example'), plugin('example'))] })
    expect((await approve('acme/gone', found.context)).code).toBe(1)
    expect((await approve('acme/widget@v1.0.0', found.context)).code).toBe(1)
    expect((await approve('left-pad', found.context)).code).toBe(1)
    expect(found.service.puts).toEqual([])
  })

  it('changes nothing when the repository could not be read', async () => {
    reset()
    const found = await world({ org: [make(first('example'), plugin('example'))] })
    found.gh.repos['acme/widget'] = {}
    expect((await approve('acme/widget', found.context)).code).toBe(3)
    expect(found.service.puts).toEqual([])
  })

  it('does not add a repository the scan lists, but publishes at once; and does not add one twice', async () => {
    reset()
    const org = [make(first('example'), plugin('example'))]
    const widget = make(third('widget'), plugin('widget'))
    const found = await world({ org, approved: `${widget.address}\n` })
    expect((await approve('agency-agency/example', found.context)).code).toBe(0)
    expect(found.service.index).toContain('agency-example')
    expect(text(found)).toContain('the scan lists it, so it is not added to the approved list; publishing now')
    expect((await approve('acme/widget', found.context)).code).toBe(0)
    expect(found.service.puts.filter(put => put.path === '/sources.txt')).toEqual([])
    expect(found.service.sources).toBe(`${widget.address}\n`)
  })

  it('refuses a repository that qualifies but breaks a rule of the curated store, before the list is written', async () => {
    reset()
    const org = [make(first('example'), plugin('example'))]
    make(third('pictured'), { 'package.json': manifest({ name: 'pictured', agency: { bundle: { patch: './cordis.patch.yml' }, cover: { path: 'cover.png' } } }) })
    const found = await world({ org, approved: '# approved\n' })
    expect((await approve('acme/pictured', found.context)).code).toBe(1)
    expect(found.service.puts).toEqual([])
    expect(found.service.sources).toBe('# approved\n')
    expect(text(found)).toContain('agency.cover (cover.png) needs an alt text')
    expect(text(found)).toContain(`refused ${third('pictured')}: it breaks the rules of the curated store above; the approved list is unchanged`)
  })

  it('removes a repository and publishes without it; one that is not on the list changes nothing', async () => {
    reset()
    const org = [make(first('example'), plugin('example'))]
    const widget = make(third('widget'), plugin('widget'))
    const found = await world({ org, approved: `# approved\n${widget.address}\n` })
    expect((await remove('acme/other', found.context)).code).toBe(1)
    expect(found.service.puts).toEqual([])
    expect((await remove('acme/widget', found.context)).code).toBe(0)
    expect(found.service.puts.map(put => put.path)).toEqual(['/sources.txt', '/index.json'])
    expect(found.service.sources).toBe('# approved\n')
    expect(found.service.index).not.toContain('agency-widget')
  })

  it('writes nothing to the list when the service refuses', async () => {
    reset()
    const example = make(first('example'), plugin('example'))
    make(third('widget'), plugin('widget'))
    const found = await world({ org: [example], env: { [STORE_SECRET_NAME]: 'wrong' } })
    expect((await approve('acme/widget', found.context)).code).toBe(4)
    expect(found.service.sources).toBe('')
  })
})

describe('editList and canonicalSource', () => {
  it('adds and removes one line and keeps the others, comments included', () => {
    const list = '# approved\nhttps://github.com/a/one\nhttps://github.com/a/two.git\n'
    expect(editList(list, 'https://github.com/a/three', 'add')).toEqual({ text: `${list}https://github.com/a/three\n`, changed: true })
    expect(editList(list, 'https://github.com/A/TWO', 'add').changed).toBe(false)
    expect(editList(list, 'https://github.com/a/two', 'remove')).toEqual({ text: '# approved\nhttps://github.com/a/one\n', changed: true })
    expect(editList(list, 'https://github.com/a/none', 'remove').changed).toBe(false)
    expect(editList('', 'https://github.com/a/one', 'add').text).toBe('https://github.com/a/one\n')
  })

  it('writes a repository as its https address', () => {
    expect(canonicalSource('acme/widget')).toBe('https://github.com/acme/widget')
    expect(canonicalSource('https://github.com/acme/widget.git')).toBe('https://github.com/acme/widget')
    expect(() => canonicalSource('acme/widget#main')).toThrow(/ref/u)
    expect(() => canonicalSource('git+ssh://git@example.com/acme/widget')).toThrow(/https/u)
  })
})

describe('main', () => {
  it('refuses what it does not know', async () => {
    expect(await main(['--publish', 'extra'], { log: () => undefined })).toBe(2)
    expect(await main([], { log: () => undefined })).toBe(2)
  })

  it('writes the dry-run index to --out', async () => {
    reset()
    const found = await world({ org: [make(first('example'), plugin('example'))] })
    const out = join(scratch(), 'made', 'index.json')
    expect(await main(['--dry-run', '--out', out], found.context)).toBe(0)
    expect(JSON.parse(readFileSync(out, 'utf8'))).toMatchObject({ format: 1 })
  })
})

describe('scripts/store-approve', () => {
  /** Run the script with a `gh` that writes its arguments to a file. */
  function run(args: string[]): { status: number; calls: string; stdout: string } {
    const bin = scratch()
    const calls = join(bin, 'calls')
    writeFileSync(join(bin, 'gh'), `#!/bin/sh\nprintf '%s\\n' "$*" >> ${calls}\n`)
    chmodSync(join(bin, 'gh'), 0o755)
    let status = 0
    let stdout = ''
    try {
      stdout = execFileSync(join(ROOT, 'scripts', 'store-approve'), args, { env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}` }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      status = (error as { status: number }).status
    }
    return { status, calls: existsSync(calls) ? readFileSync(calls, 'utf8') : '', stdout }
  }

  it('starts the workflow with approve, or with remove, and says how to watch', () => {
    const approved = run(['acme/widget'])
    expect(approved.status).toBe(0)
    expect(approved.calls).toBe('workflow run store-index.yml --repo agency-agency/agency -f approve=acme/widget\n')
    expect(approved.stdout).toContain('gh run list')
    expect(run(['--remove', 'acme/widget']).calls).toBe('workflow run store-index.yml --repo agency-agency/agency -f remove=acme/widget\n')
  })

  it('refuses what is not a repository, and starts nothing', () => {
    for (const bad of [[], ['widget'], ['--force', 'acme/widget'], ['acme/widget', 'x'], ['a b/c'], ['acme/widget;rm']]) {
      const result = run(bad)
      expect(result.status, bad.join(' ')).toBe(2)
      expect(result.calls).toBe('')
    }
  })
})


describe('withoutFileIcons', () => {
  it('keeps an inline icon, and leaves out one that is a file the service would not serve, saying which', () => {
    const lines: string[] = []
    const inline = 'data:image/png;base64,AAAA'
    const text = JSON.stringify({ format: 1, plugins: [{ name: 'a', icon: inline }, { name: 'b', icon: 'icons/0123456789abcdef.png' }, { name: 'c' }] })
    const out = JSON.parse(withoutFileIcons(text, (line) => { lines.push(line) })) as { plugins: { name: string; icon?: string }[] }
    expect(out.plugins).toEqual([{ name: 'a', icon: inline }, { name: 'b' }, { name: 'c' }])
    expect(lines).toEqual([expect.stringContaining('b: its icon is too large')])
    expect(withoutFileIcons(text.replace('icons/0123456789abcdef.png', inline), () => { throw new Error('no line expected') })).toContain(inline)
  })
})
