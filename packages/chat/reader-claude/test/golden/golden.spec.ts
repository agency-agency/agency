// The golden transcripts (fixtures/golden): each committed <name>.jsonl is byte for byte what gen.mjs writes, decodes
// with no unknown or malformed record, and projects to its committed <name>.turns.json. A changed projection fails here
// until the snapshot is regenerated (`vitest -u`) and read; GAPS.md says what the snapshots show that looks wrong.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { projectEntries } from '@factory-floor/chat-model/project'
import { SCENARIOS, goldenFiles, render } from '../../fixtures/golden/gen.mjs'
import { decode } from '../helpers.ts'

const golden = (file: string) => readFileSync(new URL(`../../fixtures/golden/${file}`, import.meta.url))

describe('the golden transcripts', () => {
  it('are the eight scenarios the plan names', () => {
    expect(Object.keys(SCENARIOS)).toEqual([
      'edit-then-failing-bash', 'manual-compact-then-more', 'clear', 'queued-while-working',
      'interrupted-tool-use', 'task-subagent', 'image-block', 'api-error-then-retry',
    ])
  })

  it('render the same bytes on every run', () => {
    expect(goldenFiles()).toEqual(goldenFiles())
    for (const records of Object.values(SCENARIOS)) expect(render(structuredClone(records))).toBe(render(records))
  })

  for (const [file, bytes] of Object.entries(goldenFiles())) {
    const name = file.replace(/\.jsonl$/, '')
    describe(name, () => {
      it('is committed byte for byte as gen.mjs writes it', () => {
        expect(golden(file).toString('utf8')).toBe(bytes)
      })

      it('decodes with no unknown or malformed record', () => {
        const { decoder } = decode(golden(file))
        const stats = decoder.stats()
        expect(stats.malformed).toBe(0)
        expect(Object.entries(stats.byKind).filter(([, k]) => k.unknown > 0).map(([kind]) => kind)).toEqual([])
      })

      it('projects to its turns snapshot', async () => {
        const { turns } = projectEntries(decode(golden(file)).window.entries)
        await expect(`${JSON.stringify(turns, null, 2)}\n`).toMatchFileSnapshot(`../../fixtures/golden/${name}.turns.json`)
      })
    })
  }
})
