#!/usr/bin/env node
// Read-only corpus check for the Claude reader: decodes the newest N transcripts of a Claude config dir and prints
// counts and record-type names only (never message text). It opens files read-only and writes nothing.
//   node packages/chat/reader-claude/bin/corpus-check.mjs --config-dir <dir> [--limit N]
// Exit 0 when no record type is unknown to the decoder and nothing threw; 1 otherwise; 2 on bad arguments.
import { open, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { ClaudeJsonlDecoder } from '../src/decoder.ts'

function args(argv) {
  const out = { configDir: undefined, limit: 200 }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--config-dir') out.configDir = argv[++i]
    else if (a === '--limit') out.limit = Number(argv[++i])
    else if (a === '--help' || a === '-h') out.help = true
    else { out.bad = a }
  }
  return out
}

async function jsonlFiles(dir, acc) {
  let entries
  try { entries = await readdir(dir, { withFileTypes: true }) } catch { return acc }
  for (const e of entries) {
    const p = join(dir, e.name)
    if (e.isDirectory()) await jsonlFiles(p, acc)
    else if (e.isFile() && e.name.endsWith('.jsonl')) acc.push(p)
  }
  return acc
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const MAIN = new RegExp(`/projects/[^/]+/(${UUID})\\.jsonl$`, 'i')
const AGENT = new RegExp(`/projects/[^/]+/(${UUID})/subagents/(?:workflows/[^/]+/)?agent-([^/]+)\\.jsonl$`, 'i')

/** The journal stream of a transcript path, or null for a file that is no Claude transcript (a workflow journal). */
function streamOf(path) {
  const sub = AGENT.exec(path)
  if (sub) return `claude:${sub[1]}/agent-${sub[2]}`
  const main = MAIN.exec(path)
  return main ? `claude:${main[1]}` : null
}

const opts = args(process.argv.slice(2))
if (opts.help || opts.bad !== undefined || !opts.configDir || !Number.isInteger(opts.limit) || opts.limit <= 0) {
  console.error('usage: corpus-check.mjs --config-dir <dir> [--limit N]')
  process.exit(opts.help ? 0 : 2)
}

const all = await jsonlFiles(join(opts.configDir, 'projects'), [])
const files = all.filter(f => streamOf(f) !== null)
const dated = []
for (const f of files) { try { dated.push([f, (await stat(f)).mtimeMs]) } catch { /* vanished */ } }
dated.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
const chosen = dated.slice(0, opts.limit).map(([f]) => f)

const total = { files: 0, notTranscripts: all.length - files.length, subagentFiles: 0, records: 0, bytes: 0, malformed: 0, errors: 0, events: 0, replaces: 0, transientChunks: 0, toolCalls: 0, toolResults: 0, orphanResults: 0 }
const unknown = {}
const skipped = {}
const errorNames = {}
const buf = Buffer.alloc(1 << 20)
for (const path of chosen) {
  const stream = streamOf(path)
  const d = new ClaudeJsonlDecoder(stream)
  let fh
  try {
    fh = await open(path, 'r')
    for (;;) {
      const { bytesRead } = await fh.read(buf, 0, buf.length, null)
      if (bytesRead === 0) break
      for (const c of d.feed(buf.subarray(0, bytesRead))) if (c.kind === 'replace') total.replaces++
    }
    for (const c of d.finish()) if (c.kind === 'replace') total.replaces++
  } catch (e) {
    total.errors++
    const name = e && typeof e === 'object' && 'name' in e ? String(e.name) : 'Error'
    errorNames[name] = (errorNames[name] ?? 0) + 1
  } finally { await fh?.close() }
  const s = d.stats()
  total.files++
  if (stream.includes('/agent-')) total.subagentFiles++
  total.records += s.records; total.bytes += s.bytes; total.malformed += s.malformed
  total.transientChunks += s.transientChunks; total.toolCalls += s.toolCalls; total.toolResults += s.toolResults; total.orphanResults += s.orphanResults
  for (const n of Object.values(s.events)) total.events += n
  for (const [k, v] of Object.entries(s.byKind)) {
    if (v.unknown) unknown[k] = (unknown[k] ?? 0) + v.unknown
    if (v.skipped) skipped[k] = (skipped[k] ?? 0) + v.skipped
  }
}

const unknownCount = Object.values(unknown).reduce((a, b) => a + b, 0)
const line = (o) => Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join(' ')
console.log(`corpus-check claude: ${line(total)} unknown=${unknownCount}`)
console.log(`unknown types: ${Object.keys(unknown).length === 0 ? '(none)' : line(unknown)}`)
console.log(`skipped types: ${Object.keys(skipped).length === 0 ? '(none)' : line(skipped)}`)
if (total.errors > 0) console.log(`decode errors: ${line(errorNames)}`)
process.exit(unknownCount === 0 && total.errors === 0 ? 0 : 1)
