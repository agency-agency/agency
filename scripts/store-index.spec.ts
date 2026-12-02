// Donors: packages/agency/repo-facts/tests/support.ts (a Git repository built in a scratch folder, and an https address routed to it through a private home) and packages/agency/repo-facts/tests/read.spec.ts (readAt over such a repository); deepseek-ai/deepseek-harness@841f76d3 apps/plugin-market-generator/README.md (the index document the generator writes, which is the input here).
// Changed: new. The generator is a stand-in that writes a given document, since its own tests are DSH's; the reads of each plugin's package.json at its commit, and the files written, are real.
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FILE, repository, routeAddresses } from '../packages/agency/repo-facts/tests/support.ts'
import { build, checkIndex, decorate, FIRST_PARTY_LABEL, generatorEnvironment, parseSources, ROOT } from './store-index.ts'

const manifest = (extra: object = {}) => JSON.stringify({ name: 'widget', version: '1.0.0', agency: { bundle: { patch: './cordis.patch.yml' } }, ...extra })

/** A generated index of one plugin whose only version is at `commit` of `address`. */
function generated(address: string, commit: string): unknown {
  return {
    format: 1, title: 'agency',
    plugins: [{ name: 'widget', title: 'widget', description: 'A widget.', versions: [{ version: '1.0.0', publishTimestamp: 1, source: { type: 'git', url: address, commit } }] }],
  }
}

/** A fixture routed from `address`, with the files committed. */
function published(address: string, files: Record<string, string>, tag: string | null = 'v1.0.0') {
  const fixture = repository()
  fixture.write(files)
  const commit = fixture.commit()
  if (tag !== null) fixture.git(['tag', tag])
  routeAddresses({ [address]: fixture })
  return commit
}

describe('decorate', () => {
  it('adds what each plugin\'s package.json says at the listed commit, with addresses at that commit', async () => {
    const address = 'https://github.com/agency-agency/widget'
    const commit = published(address, {
      'package.json': manifest({
        license: 'MIT', bugs: { url: 'https://github.com/agency-agency/widget/issues' }, categories: ['Themes', 'Other'],
        agency: { bundle: { patch: './cordis.patch.yml' }, cover: { path: 'media/cover.png', alt: 'The cover' }, screenshots: [{ path: 'media/one.png', alt: 'One', caption: 'The first', theme: 'dark' }, { path: 'media/two.png', alt: 'Two' }] },
      }),
      'CHANGELOG.md': '# Changes\n', 'media/cover.png': 'c', 'media/one.png': '1', 'media/two.png': '2',
    })
    const { document, problems } = await decorate(generated(address, commit), { git: FILE })
    expect(problems).toEqual([])
    const raw = `https://raw.githubusercontent.com/agency-agency/widget/${commit}`
    expect((document.plugins as unknown[])[0]).toMatchObject({
      name: 'widget', publisher: 'agency-agency', license: 'MIT', bugs: 'https://github.com/agency-agency/widget/issues', categories: ['Themes', 'Other'],
      cover: { url: `${raw}/media/cover.png`, alt: 'The cover' },
      screenshots: [{ url: `${raw}/media/one.png`, alt: 'One', caption: 'The first', theme: 'dark' }, { url: `${raw}/media/two.png`, alt: 'Two' }],
      changelog: `${raw}/CHANGELOG.md`,
      metadata: { labels: [FIRST_PARTY_LABEL] },
    })
    expect(document.metadata).toEqual({ labels: { [FIRST_PARTY_LABEL]: { title: 'First-party' } } })
  })

  it('takes the publisher from the repository owner, never from the manifest, and labels only agency-agency\'s own repositories', async () => {
    const address = 'https://github.com/acme/widget'
    const commit = published(address, { 'package.json': manifest({ publisher: 'agency-agency', author: 'agency-agency' }) })
    const { document, problems } = await decorate(generated(address, commit), { git: FILE })
    expect(problems).toEqual([])
    const entry = (document.plugins as Record<string, unknown>[])[0]!
    expect(entry.publisher).toBe('acme')
    expect(entry.metadata).toBeUndefined()
    for (const absent of ['license', 'bugs', 'categories', 'cover', 'screenshots', 'changelog']) expect(entry, absent).not.toHaveProperty(absent)
  })

  it('keeps the labels the generator wrote and does not repeat the first-party one', async () => {
    const address = 'https://github.com/agency-agency/widget'
    const commit = published(address, { 'package.json': manifest() })
    const input = generated(address, commit) as { plugins: Record<string, unknown>[] }
    input.plugins[0]!.metadata = { keywords: ['a'], labels: [FIRST_PARTY_LABEL] }
    const { document } = await decorate(input, { git: FILE })
    expect((document.plugins as Record<string, unknown>[])[0]!.metadata).toEqual({ keywords: ['a'], labels: [FIRST_PARTY_LABEL] })
  })

  it('reports an image the commit does not hold and a path that leaves the repository, naming the entry', async () => {
    const address = 'https://github.com/acme/widget'
    const missing = published(address, { 'package.json': manifest({ agency: { bundle: { patch: './p' }, cover: { path: 'media/gone.png', alt: 'x' } } }) })
    expect((await decorate(generated(address, missing), { git: FILE })).problems).toEqual([expect.objectContaining({ entry: 'widget', rule: 'image-missing' })])
    const outside = published(address, { 'package.json': manifest({ agency: { bundle: { patch: './p' }, screenshots: [{ path: '../secret.png', alt: 'x' }] } }) })
    expect((await decorate(generated(address, outside), { git: FILE })).problems).toEqual([expect.objectContaining({ entry: 'widget', rule: 'image-path' })])
  })

  it('reports a commit without a package.json', async () => {
    const address = 'https://github.com/acme/widget'
    const commit = published(address, { 'README.md': 'nothing' })
    expect((await decorate(generated(address, commit), { git: FILE })).problems).toEqual([expect.objectContaining({ entry: 'widget', rule: 'manifest' })])
  })

  it('does not change the document it is given', async () => {
    const address = 'https://github.com/acme/widget'
    const commit = published(address, { 'package.json': manifest() })
    const input = generated(address, commit)
    const before = JSON.stringify(input)
    await decorate(input, { git: FILE })
    expect(JSON.stringify(input)).toBe(before)
  })
})

/** What `decorate` does with one manifest. */
async function decorated(extra: object, files: Record<string, string> = {}) {
  const address = 'https://github.com/agency-agency/widget'
  const commit = published(address, { 'package.json': manifest(extra), 'media/a.png': 'a', 'media/b.png': 'b', ...files })
  return decorate(generated(address, commit), { git: FILE })
}
const agency = (more: object) => ({ agency: { bundle: { patch: './p' }, ...more } })
const rules = (found: { problems: { entry: string; rule: string }[] }) => found.problems.map(problem => `${problem.entry}: ${problem.rule}`)

describe('decorate: members that are sloppy or hostile', () => {
  it.each([
    ['a path with ..', { screenshots: [{ path: 'media/../../x.png', alt: 'x' }] }, 'image-path'],
    ['an absolute path', { cover: { path: '/etc/passwd', alt: 'x' } }, 'image-path'],
    ['an address', { cover: { path: 'https://evil.example/x.png', alt: 'x' } }, 'image-path'],
    ['a backslash', { cover: { path: 'media\\a.png', alt: 'x' } }, 'image-path'],
    ['a path with a control character', { cover: { path: 'media/a.png\n', alt: 'x' } }, 'image-path'],
    ['a file the commit does not have', { cover: { path: 'media/gone.png', alt: 'x' } }, 'image-missing'],
    ['a folder', { cover: { path: 'media', alt: 'x' } }, 'image-missing'],
    ['no alt text', { screenshots: [{ path: 'media/a.png' }] }, 'image-shape'],
    ['an empty alt text', { cover: { path: 'media/a.png', alt: ' ' } }, 'image-shape'],
    ['a theme that is neither light nor dark', { screenshots: [{ path: 'media/a.png', alt: 'x', theme: 'sepia' }] }, 'image-shape'],
    ['a caption that is not text', { screenshots: [{ path: 'media/a.png', alt: 'x', caption: 7 }] }, 'image-shape'],
    ['a screenshot that is a string', { screenshots: ['media/a.png'] }, 'image-shape'],
    ['screenshots that are not a list', { screenshots: { path: 'media/a.png', alt: 'x' } }, 'image-shape'],
    ['a cover that is a string', { cover: 'media/a.png' }, 'image-shape'],
    ['500 screenshots', { screenshots: Array.from({ length: 500 }, (_unused, n) => ({ path: `media/${String(n)}.png`, alt: 'x' })) }, 'image-count'],
    ['seven screenshots', { screenshots: Array.from({ length: 7 }, () => ({ path: 'media/a.png', alt: 'x' })) }, 'image-count'],
  ])('fails the build, naming the entry, for %s', async (_label, more, rule) => {
    const found = await decorated(agency(more))
    expect(rules(found)).toEqual([`widget: ${rule}`])
    expect(found.problems[0]!.message).not.toBe('')
  })

  it('keeps six screenshots, and the same file twice', async () => {
    const found = await decorated(agency({ screenshots: Array.from({ length: 6 }, () => ({ path: 'media/a.png', alt: 'x' })) }))
    expect(found.problems).toEqual([])
    expect((found.document.plugins as { screenshots: unknown[] }[])[0]!.screenshots).toHaveLength(6)
  })

  it.each([
    ['a licence that is an object without a type', { license: { url: 'https://x.example' } }, 'license'],
    ['a licence that is a number', { license: 7 }, 'license'],
    ['an empty licence', { license: '  ' }, 'license'],
    ['a bugs address that is not http(s)', { bugs: 'javascript:alert(1)' }, 'bugs'],
    ['bugs that is a list', { bugs: ['https://x.example'] }, 'bugs'],
    ['categories that is text', { categories: 'Themes' }, 'categories'],
    ['a category that is not text', { categories: ['Themes', 7, { a: 1 }] }, 'categories'],
    ['an empty category', { categories: ['Themes', ''] }, 'categories'],
  ])('leaves out %s and says which entry and member', async (_label, more, member) => {
    const found = await decorated(more)
    expect(found.problems).toEqual([])
    expect(found.warnings).toEqual([expect.stringMatching(new RegExp(`^store-index: widget: ${member} `, 'u'))])
    const entry = (found.document.plugins as Record<string, unknown>[])[0]!
    if (member === 'categories') expect(entry.categories ?? ['Themes']).toEqual(['Themes'])
    else expect(entry).not.toHaveProperty(member)
  })

  it('takes a licence written as an object with a type, as npm once allowed, and removes repeated categories', async () => {
    const found = await decorated({ license: { type: 'ISC', url: 'https://x.example' }, categories: ['Themes', 'Themes', 'Other'] })
    expect(found.warnings).toEqual([])
    expect((found.document.plugins as Record<string, unknown>[])[0]).toMatchObject({ license: 'ISC', categories: ['Themes', 'Other'] })
  })
})

describe('parseSources', () => {
  it('keeps one address per line and drops blank lines and comments', () => {
    expect(parseSources('# a\n\n https://github.com/a/b \r\nhttps://github.com/c/d\n')).toEqual(['https://github.com/a/b', 'https://github.com/c/d'])
  })
})

describe('build', () => {
  const roots: string[] = []
  afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

  /** A folder with store/sources.txt naming `address`. */
  function root(address: string): string {
    const folder = mkdtempSync(join(tmpdir(), 'store-index-spec-'))
    roots.push(folder)
    mkdirSync(join(folder, 'store'))
    writeFileSync(join(folder, 'store', 'sources.txt'), `# the list\n${address}\n`)
    return folder
  }

  it('writes store/index.json and its icons from what the generator wrote', async () => {
    const address = 'https://github.com/agency-agency/widget'
    const commit = published(address, { 'package.json': manifest({ license: 'MIT' }) })
    const folder = root(address)
    const icon = 'a'.repeat(16)
    const problems = await build(folder, {
      git: FILE,
      generate: (_sources, output) => {
        mkdirSync(join(output, '..', 'icons'), { recursive: true })
        writeFileSync(join(output, '..', 'icons', `${icon}.svg`), '<svg/>')
        writeFileSync(output, JSON.stringify(generated(address, commit)))
        return 0
      },
    })
    expect(problems).toEqual([])
    const written = JSON.parse(readFileSync(join(folder, 'store', 'index.json'), 'utf8')) as { plugins: { publisher: string; license: string }[] }
    expect(written.plugins[0]).toMatchObject({ publisher: 'agency-agency', license: 'MIT' })
    expect(readFileSync(join(folder, 'store', 'icons', `${icon}.svg`), 'utf8')).toBe('<svg/>')
  })

  it('writes nothing, and names the entry and the rule, when an entry breaks one', async () => {
    const address = 'https://github.com/agency-agency/widget'
    const commit = published(address, { 'package.json': manifest() })
    const folder = root(address)
    const problems = await build(folder, {
      git: FILE,
      generate: (_sources, output) => {
        const document = generated(address, commit) as { plugins: { versions: Record<string, unknown>[] }[] }
        document.plugins[0]!.versions[0]!.engines = { agency: '^1.0.0' }
        writeFileSync(output, JSON.stringify(document))
        return 0
      },
    })
    expect(problems.map(problem => `${problem.entry}: ${problem.rule}`)).toEqual(['widget: no-engines'])
    expect(existsSync(join(folder, 'store', 'index.json'))).toBe(false)
  })

  it('writes nothing when the generator fails', async () => {
    const folder = root('https://github.com/agency-agency/widget')
    const problems = await build(folder, { git: FILE, generate: () => 1 })
    expect(problems.map(problem => problem.rule)).toEqual(['generator'])
    expect(problems[0]!.message).toMatch(/could not read every source.*store\/index\.json is unchanged/u)
    expect((await build(folder, { git: FILE, generate: () => 2 }))[0]!.message).toMatch(/status 2.*store\/index\.json is unchanged/u)
    expect(existsSync(join(folder, 'store', 'index.json'))).toBe(false)
  })

  it('refuses an entry whose repository is not in the source list', async () => {
    const address = 'https://github.com/agency-agency/widget'
    const widget = repository()
    widget.write({ 'package.json': manifest() })
    const commit = widget.commit()
    widget.git(['tag', 'v1.0.0'])
    const other = repository()
    other.write({ 'package.json': manifest() })
    other.commit()
    other.git(['tag', 'v1.0.0'])
    routeAddresses({ [address]: widget, 'https://github.com/agency-agency/other': other })
    const folder = root('https://github.com/agency-agency/other')
    const problems = await build(folder, { git: FILE, generate: (_sources, output) => { writeFileSync(output, JSON.stringify(generated(address, commit))); return 0 } })
    expect(problems.map(problem => `${problem.entry}: ${problem.rule}`)).toEqual(['widget: listed-source'])
  })
})

describe('build: agency\'s index lists version tags only', () => {
  const roots: string[] = []
  afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
  const root = (address: string): string => {
    const folder = mkdtempSync(join(tmpdir(), 'store-index-spec-'))
    roots.push(folder)
    mkdirSync(join(folder, 'store'))
    writeFileSync(join(folder, 'store', 'sources.txt'), `${address}\n`)
    return folder
  }
  const address = 'https://github.com/agency-agency/widget'
  const version = (at: string, id: string) => ({ version: id, publishTimestamp: 1, source: { type: 'git', url: address, commit: at } })
  const document = (...versions: unknown[]) => ({ format: 1, title: 'agency', plugins: [{ name: 'widget', title: 'widget', description: 'A widget.', versions }] })

  it('drops the head of the default branch the generator lists as a version, and keeps the tagged one', async () => {
    const fixture = repository()
    fixture.write({ 'package.json': manifest() })
    const tagged = fixture.commit()
    fixture.git(['tag', '1.0.0'])
    fixture.write({ 'package.json': manifest({ version: '1.1.0' }) })
    const head = fixture.commit()
    routeAddresses({ [address]: fixture })
    const folder = root(address)
    const problems = await build(folder, { git: FILE, warn: () => {}, generate: (_sources, output) => { writeFileSync(output, JSON.stringify(document(version(head, '1.1.0'), version(tagged, '1.0.0')))); return 0 } })
    expect(problems).toEqual([])
    const written = JSON.parse(readFileSync(join(folder, 'store', 'index.json'), 'utf8')) as { plugins: { versions: { version: string; source: { commit: string } }[] }[] }
    expect(written.plugins[0]!.versions.map(listed => [listed.version, listed.source.commit])).toEqual([['1.0.0', tagged]])
  })

  it('fails a source with no version tag, names it, and says to push one', async () => {
    const commit = published(address, { 'package.json': manifest() }, null)
    const folder = root(address)
    const problems = await build(folder, { git: FILE, warn: () => {}, generate: (_sources, output) => { writeFileSync(output, JSON.stringify(document(version(commit, '1.0.0')))); return 0 } })
    expect(problems.map(problem => `${problem.entry}: ${problem.rule}`)).toEqual([`${address}: no-version-tag`])
    expect(problems[0]!.message).toMatch(/push a version tag \(vX\.Y\.Z or X\.Y\.Z\)/u)
    expect(existsSync(join(folder, 'store', 'index.json'))).toBe(false)
  })

  it('does not take a branch or a tag that is no version for a version tag', async () => {
    const commit = published(address, { 'package.json': manifest() }, 'release-1')
    const problems = await build(root(address), { git: FILE, warn: () => {}, generate: (_sources, output) => { writeFileSync(output, JSON.stringify(document(version(commit, '1.0.0')))); return 0 } })
    expect(problems.map(problem => problem.rule)).toEqual(['no-version-tag'])
  })
})

describe('build: every source is listed as pointing at it installs it', () => {
  const roots: string[] = []
  afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
  const root = (address: string): string => {
    const folder = mkdtempSync(join(tmpdir(), 'store-index-spec-'))
    roots.push(folder)
    mkdirSync(join(folder, 'store'))
    writeFileSync(join(folder, 'store', 'sources.txt'), `${address}\n`)
    return folder
  }
  const dsh = JSON.stringify({ name: 'widget', version: '2.0.0', dsh: { bundle: { patch: './p' } } })

  it('fails a source that lists nothing, and says a DSH plugin is one', async () => {
    const address = 'https://github.com/agency-agency/widget'
    published(address, { 'package.json': dsh })
    const folder = root(address)
    const problems = await build(folder, { git: FILE, warn: () => {}, generate: (_sources, output) => { writeFileSync(output, JSON.stringify({ format: 1, title: 'agency', plugins: [] })); return 0 } })
    expect(problems.map(problem => `${problem.entry}: ${problem.rule}`)).toEqual([`${address}: source-empty`])
    expect(problems[0]!.message).toMatch(/DSH plugin/u)
    expect(existsSync(join(folder, 'store', 'index.json'))).toBe(false)
  })

  it('fails a source whose newest tag declares only dsh.bundle although an older tag is listed', async () => {
    const address = 'https://github.com/agency-agency/widget'
    const fixture = repository()
    fixture.write({ 'package.json': manifest() })
    const older = fixture.commit()
    fixture.git(['tag', 'v1.0.0'])
    fixture.write({ 'package.json': dsh })
    fixture.commit()
    fixture.git(['tag', 'v2.0.0'])
    routeAddresses({ [address]: fixture })
    const folder = root(address)
    const problems = await build(folder, { git: FILE, warn: () => {}, generate: (_sources, output) => { writeFileSync(output, JSON.stringify(generated(address, older))); return 0 } })
    expect(problems.map(problem => `${problem.entry}: ${problem.rule}`)).toEqual([`${address}: newest-unlisted`])
    expect(problems[0]!.message).toMatch(/v2\.0\.0.*DSH plugin/u)
  })

  it('passes when the newest tag is the listed commit, and prints what it left out', async () => {
    const address = 'https://github.com/agency-agency/widget'
    const fixture = repository()
    fixture.write({ 'package.json': manifest({ license: 7 }) })
    const commit = fixture.commit()
    fixture.git(['tag', 'v1.0.0'])
    routeAddresses({ [address]: fixture })
    const warned: string[] = []
    const problems = await build(root(address), { git: FILE, warn: (message) => { warned.push(message) }, generate: (_sources, output) => { writeFileSync(output, JSON.stringify(generated(address, commit))); return 0 } })
    expect(problems).toEqual([])
    expect(warned).toEqual([expect.stringContaining('store-index: widget: license 7')])
  })
})

describe('checkIndex: addresses pin the listed commit', () => {
  const commit = 'a'.repeat(40)
  const raw = `https://raw.githubusercontent.com/agency-agency/widget/${commit}`
  const index = (entry: object): string => JSON.stringify({
    format: 1, title: 'agency', metadata: { labels: { [FIRST_PARTY_LABEL]: { title: 'First-party' } } },
    plugins: [{ name: 'widget', publisher: 'agency-agency', metadata: { labels: [FIRST_PARTY_LABEL] }, versions: [{ version: '1.0.0', publishTimestamp: 1, source: { type: 'git', url: 'https://github.com/agency-agency/widget', commit } }], ...entry }],
  })
  const found = (entry: object) => checkIndex(index(entry)).map(problem => `${problem.entry}: ${problem.rule}`)

  it('accepts addresses at the commit', () => {
    expect(found({ cover: { url: `${raw}/a.png`, alt: 'x' }, screenshots: [{ url: `${raw}/b.png`, alt: 'y', theme: 'dark' }], changelog: `${raw}/CHANGELOG.md` })).toEqual([])
  })

  it.each([
    ['a cover at a branch', { cover: { url: 'https://raw.githubusercontent.com/agency-agency/widget/main/a.png', alt: 'x' } }],
    ['a screenshot on another host', { screenshots: [{ url: 'https://evil.example/b.png', alt: 'y' }] }],
    ['a screenshot of another repository', { screenshots: [{ url: `https://raw.githubusercontent.com/acme/widget/${commit}/b.png`, alt: 'y' }] }],
    ['a changelog at another commit', { changelog: `https://raw.githubusercontent.com/agency-agency/widget/${'b'.repeat(40)}/CHANGELOG.md` }],
  ])('refuses %s', (_label, entry) => {
    expect(found(entry)).toEqual(['widget: pin'])
  })

  it('refuses more than six screenshots', () => {
    expect(found({ screenshots: Array.from({ length: 7 }, () => ({ url: `${raw}/b.png`, alt: 'y' })) })).toEqual(['widget: image-count'])
  })
})

describe('scripts/store-index --check', () => {
  it('passes on the committed index and asks nothing of the network, not even pnpm\'s question about itself', async () => {
    // A proxy that counts connections: anything that reaches for the network on this machine's behalf connects here.
    let connections = 0
    const proxy = createServer((socket) => { connections++; socket.destroy() })
    await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve))
    const url = `http://127.0.0.1:${String((proxy.address() as AddressInfo).port)}`
    const run = await spawnAsync(join(ROOT, 'scripts', 'store-index'), ['--check'], {
      encoding: 'utf8', timeout: 60000,
      // As `./check` runs it: from a shell, not inside another pnpm run (which does not ask the registry).
      env: { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:npm_|pnpm_|PNPM_)/u.test(name))), HTTP_PROXY: url, HTTPS_PROXY: url, http_proxy: url, https_proxy: url, NO_PROXY: '', no_proxy: '' },
    })
    expect(run.stderr).toBe('')
    expect(run.stdout).toMatch(/^store-index: ok \(\d+ plugin\(s\)\)\n$/u)
    expect(run.status).toBe(0)
    await new Promise<void>(resolve => proxy.close(() => { resolve() }))
    expect(connections).toBe(0)
  })
})

/** spawnSync would stop this process from answering the proxy, so a connection that is made would hang instead of being counted. */
function spawnAsync(command: string, args: string[], options: { env: NodeJS.ProcessEnv; encoding: 'utf8'; timeout: number }): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = execFile(command, args, options, (error, stdout, stderr) => { resolve({ status: error === null ? 0 : (typeof error.code === 'number' ? error.code : null), stdout, stderr }) })
    child.stdin?.end()
  })
}

describe('generatorEnvironment', () => {
  it('keeps the environment but not the GitHub token, so the index does not depend on star counts or the API\'s rate limit', () => {
    expect(generatorEnvironment({ PATH: '/bin', GITHUB_TOKEN: 'secret', TSX_TSCONFIG_PATH: 'x', HOME: '/h' })).toEqual({ PATH: '/bin', HOME: '/h' })
  })
})
