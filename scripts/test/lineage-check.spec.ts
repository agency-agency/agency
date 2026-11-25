import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkTree } from '../lib/lineage-check.ts'

const PINS = `| Donor | Pin | Licence | Copyright | Use |
|---|---|---|---|---|
| \`acme/donor\` | \`27e244b\` | MIT | Acme | code |
`

const ROW = '| `packages/x/src/a.ts` | `acme/donor` | `27e244b` | `src/a.ts` | verbatim | |'
const FILES_HEAD = `| Floor path | Donor | Pin | Donor path | Mode | Note |
|---|---|---|---|---|---|
`
const HEADER = '// Derived from acme/donor@27e244be2ace (MIT), src/a.ts\nexport const a = 1\n'

const roots: string[] = []
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true })
})

function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'ff-lineage-'))
  roots.push(root)
  execFileSync('git', ['init', '-q'], { cwd: root })
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  return root
}

const lineage = (...rows: string[]) => `# Lineage\n\n${PINS}\n${FILES_HEAD}${rows.map((r) => `${r}\n`).join('')}`
const messages = (root: string) => checkTree(root).problems.map((p) => `${p.file}: ${p.message}`)

describe('lineage-check', () => {
  it('accepts a header that matches its row and pin', () => {
    const root = tree({ 'LINEAGE.md': lineage(ROW), 'packages/x/src/a.ts': HEADER })
    expect(messages(root)).toEqual([])
    expect(checkTree(root).headers).toBe(1)
  })

  it('refuses a header with no row', () => {
    const root = tree({ 'LINEAGE.md': lineage(), 'packages/x/src/a.ts': HEADER })
    expect(messages(root)).toEqual(['packages/x/src/a.ts: lineage header has no LINEAGE.md row'])
  })

  it('refuses a donor pin missing from the pins table', () => {
    const root = tree({
      'LINEAGE.md': lineage(ROW.replace('27e244b', '1234567')),
      'packages/x/src/a.ts': HEADER.replace('27e244be2ace', '1234567'),
    })
    expect(messages(root)).toContain('packages/x/src/a.ts: acme/donor@1234567 is not in the pins table')
  })

  it('refuses a verbatim row whose file is missing or has no header', () => {
    const missing = tree({ 'LINEAGE.md': lineage(ROW) })
    expect(messages(missing)).toEqual(['LINEAGE.md: no file at packages/x/src/a.ts'])
    const bare = tree({ 'LINEAGE.md': lineage(ROW), 'packages/x/src/a.ts': 'export const a = 1\n' })
    expect(messages(bare)).toEqual(['packages/x/src/a.ts: LINEAGE.md row 9 claims it, but it has no lineage header'])
  })

  it('lets a glob row cover a directory and exempts files that cannot carry a comment', () => {
    const glob = '| `packages/x/**` | `acme/donor` | `27e244b` | `src/` | verbatim | |'
    const root = tree({ 'LINEAGE.md': lineage(glob), 'packages/x/src/a.ts': HEADER, 'packages/x/schema.json': '{}\n' })
    expect(messages(root)).toEqual([])
  })

  it('refuses forbidden names and strings, but not in upstream docs', () => {
    const marker = 'TO' + 'DO'
    const root = tree({
      'LINEAGE.md': lineage(),
      'docs/AGENTS.md': 'rules\n',
      'packages/x/src/b.ts': `// ${marker}: later\nctx.${'d' + 'b'}.get()\n`,
      'docs/upstream/old.md': `${marker} and ${'tm' + 'ux'}\n`,
    })
    expect(messages(root).sort()).toEqual([
      'docs/AGENTS.md: forbidden file name',
      'packages/x/src/b.ts: forbidden string (a retired Context service name)',
      'packages/x/src/b.ts: forbidden string (a work marker)',
    ])
  })

  it('accepts record rows without a file and refuses an unknown mode', () => {
    const pending = '| `packages/x/src/later.ts` | `acme/donor` | `27e244b` | `src/later.ts` | pending | F9 |'
    const odd = '| `packages/x/src/c.ts` | `acme/donor` | `27e244b` | `src/c.ts` | borrowed | |'
    expect(messages(tree({ 'LINEAGE.md': lineage(pending) }))).toEqual([])
    expect(messages(tree({ 'LINEAGE.md': lineage(odd) }))).toEqual(['LINEAGE.md: unknown mode "borrowed"'])
  })
})
