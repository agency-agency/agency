// Donors: packages/agency/repo-facts/tests/support.ts (a Git repository built in a scratch folder, and an https address routed to it through a private home) and packages/agency/repo-facts/tests/read.spec.ts (readAt over such a repository); deepseek-ai/deepseek-harness@841f76d3 apps/plugin-market-generator/README.md (the index document the generator writes, which is the input here).
// Changed: new. The generator is a stand-in that writes a given document, since its own tests are DSH's; the reads of each plugin's package.json at its commit, and the files written, are real.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FILE, repository, routeAddresses } from '../packages/agency/repo-facts/tests/support.ts'
import { build, decorate, FIRST_PARTY_LABEL, parseSources } from './store-index.ts'

const manifest = (extra: object = {}) => JSON.stringify({ name: 'widget', version: '1.0.0', agency: { bundle: { patch: './cordis.patch.yml' } }, ...extra })

/** A generated index of one plugin whose only version is at `commit` of `address`. */
function generated(address: string, commit: string): unknown {
  return {
    format: 1, title: 'agency',
    plugins: [{ name: 'widget', title: 'widget', description: 'A widget.', versions: [{ version: '1.0.0', publishTimestamp: 1, source: { type: 'git', url: address, commit } }] }],
  }
}

/** A fixture routed from `address`, with the files committed. */
function published(address: string, files: Record<string, string>) {
  const fixture = repository()
  fixture.write(files)
  const commit = fixture.commit()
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
    expect(existsSync(join(folder, 'store', 'index.json'))).toBe(false)
  })

  it('refuses an entry whose repository is not in the source list', async () => {
    const address = 'https://github.com/agency-agency/widget'
    const commit = published(address, { 'package.json': manifest() })
    const folder = root('https://github.com/agency-agency/other')
    const problems = await build(folder, { git: FILE, generate: (_sources, output) => { writeFileSync(output, JSON.stringify(generated(address, commit))); return 0 } })
    expect(problems.map(problem => `${problem.entry}: ${problem.rule}`)).toEqual(['widget: listed-source'])
  })
})
