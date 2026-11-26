// Every reader's fixtures through the four invariants (src/harness.ts): chunkings of 1, 7, 64 and 4096 bytes and 20
// seeded random ones equal a one-piece feed; a JSON checkpoint at every line boundary resumes to the same journal; two
// runs give byte-identical events and the same projected page; and stats() counts no unknown record kind, except in a
// transcript named *unknown*.
import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { JournalDecoder } from '@factory-floor/chat-model/journal-contract'
import { claudeReader } from '@factory-floor/chat-reader-claude'
import { codexReader } from '@factory-floor/chat-reader-codex'
import { dshReader } from '@factory-floor/chat-reader-dsh'
import { grokReader } from '@factory-floor/chat-reader-grok'
import { opencodeReader } from '@factory-floor/chat-reader-opencode'
import { piReader } from '@factory-floor/chat-reader-pi'
import { checkInvariants, fixedCuts, lineCuts, seededCuts, unknownCount } from '../src/index.ts'
import type { DecoderSource } from '../src/index.ts'
import { OPENCODE_ROWS, OPENCODE_UNKNOWN_ROW } from './samples-opencode.ts'
import { PI_CONVERSATION } from './samples-pi.ts'

interface Transcript { reader: string; name: string; bytes: Buffer; source: DecoderSource<unknown> }

const as = (create: (checkpoint?: never) => JournalDecoder<unknown>): DecoderSource<unknown> => ({ createDecoder: (c) => create(c as never) })

/** Every .jsonl under a reader package's fixtures/ folder. */
function fixtures(reader: string, source: DecoderSource<unknown>): Transcript[] {
  const root = new URL(`../../${reader}/fixtures/`, import.meta.url)
  return (readdirSync(root, { recursive: true }) as string[]).filter((f) => f.endsWith('.jsonl')).sort()
    .map((name) => ({ reader, name, bytes: readFileSync(new URL(name, root)), source }))
}

const TRANSCRIPTS: Transcript[] = [
  ...fixtures('reader-claude', as((c) => claudeReader.createDecoder(c))),
  ...fixtures('reader-codex', as((c) => codexReader.createDecoder(c))),
  ...fixtures('reader-dsh', as((c) => dshReader.createDecoder(c))),
  ...fixtures('reader-grok', as((c) => grokReader.createDecoder(c))),
  { reader: 'reader-pi', name: 'synthetic conversation', bytes: Buffer.from(PI_CONVERSATION), source: as((c) => piReader.createDecoder(c)) },
  { reader: 'reader-opencode', name: 'synthetic rows', bytes: Buffer.from(OPENCODE_ROWS), source: as((c) => opencodeReader.createDecoder(c)) },
  { reader: 'reader-opencode', name: 'synthetic rows with an unknown row', bytes: Buffer.from(OPENCODE_UNKNOWN_ROW), source: as((c) => opencodeReader.createDecoder(c)) },
]

describe('the transcripts under test', () => {
  it('include every reader with fixtures, and every fixture of each', () => {
    const by = (reader: string) => TRANSCRIPTS.filter((t) => t.reader === reader).length
    expect(by('reader-claude')).toBeGreaterThanOrEqual(11)
    expect(by('reader-codex')).toBeGreaterThanOrEqual(1)
    expect(by('reader-dsh')).toBeGreaterThanOrEqual(3)
    expect(by('reader-grok')).toBeGreaterThanOrEqual(2)
    for (const t of TRANSCRIPTS) expect(t.bytes.length, `${t.reader} ${t.name}`).toBeGreaterThan(0)
  })
})

/** Fixtures whose unknown kinds the reader leaves unmapped on purpose, by its own notes: each is in GAPS.md. */
const KNOWN_UNKNOWN = new Set(['reader-grok: native-replay.jsonl'])

describe('the reader invariants', () => {
  for (const t of TRANSCRIPTS) {
    const name = `${t.reader}: ${t.name}`
    it(`${name}: any chunking, a checkpoint at any line and a second run give one journal`, () => {
      expect(checkInvariants(t.source, t.bytes, { allowUnknown: true })).toEqual([])
    })
    if (t.name.includes('unknown')) continue
    ;(KNOWN_UNKNOWN.has(name) ? it.fails : it)(`${name}: no unknown record kind`, () => {
      const d = t.source.createDecoder()
      d.feed(t.bytes)
      d.finish()
      expect(unknownCount(d.stats())).toBe(0)
    })
  }
})

describe('the harness itself', () => {
  it('cuts at the sizes and seeds it names, the same on every run', () => {
    expect(fixedCuts(10, 4)).toEqual([4, 8])
    expect(fixedCuts(3, 4096)).toEqual([])
    expect(seededCuts(1000, 7, 50)).toEqual(seededCuts(1000, 7, 50))
    expect(seededCuts(1000, 7, 50)).not.toEqual(seededCuts(1000, 8, 50))
    expect(lineCuts(Buffer.from('a\nb\nc\n'))).toEqual([2, 4])
  })

  it('reports a decoder that breaks each invariant', () => {
    // a decoder that numbers what it is fed per feed call: chunking- and resume-dependent, and it counts an unknown kind
    const broken: DecoderSource<{ n: number }> = {
      createDecoder(state) {
        let n = state?.n ?? 0
        let fed = 0
        const stats = { records: 0, bytes: 0, malformed: 0, maxRecordBytes: 0, byKind: { odd: { seen: 1, mapped: 0, skipped: 0, unknown: 1 } }, events: {}, transientChunks: 0, settles: 0, toolCalls: 0, toolResults: 0, orphanResults: 0, turnsOpenAtEnd: 0, pendingAttemptsAtEnd: 0 }
        return {
          feed(bytes) {
            fed += bytes.length
            n += 1
            const event = { type: 'notice', seq: n, time: 0, id: `n${n}`, stream: 's', data: { kind: 'x', text: String(fed), source: 'test' } }
            return [{ kind: 'append', entries: [{ type: 'event', event }] } as never]
          },
          finish: () => [],
          checkpoint: () => ({ n: 0 }),
          stats: () => stats as never,
        }
      },
    }
    const found = new Set(checkInvariants(broken, Buffer.from('one\ntwo\nthree\n'), { randomChunkings: 2 }).map((v) => v.property))
    expect([...found].sort()).toEqual(['chunking', 'resume', 'unknown'])
  })

  it('lets a transcript named *unknown* hold unknown kinds, and still checks the rest', () => {
    const d = opencodeReader.createDecoder()
    d.feed(Buffer.from(OPENCODE_UNKNOWN_ROW))
    expect(unknownCount(d.stats())).toBeGreaterThan(0)
    expect(checkInvariants(as((c) => opencodeReader.createDecoder(c)), Buffer.from(OPENCODE_UNKNOWN_ROW), { allowUnknown: true })).toEqual([])
  })
})
