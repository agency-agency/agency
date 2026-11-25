#!/usr/bin/env node
// corpus-check --root <dsh sessions dir> [--limit N]: a read-only pass of the dsh reader over the newest N session logs
// (session.v4.jsonl and session.v4.jsonl.zstd, by modification time). It prints counts and record-type names only,
// never message text or paths, and writes nothing. Exit 0 when no record type is unknown and no log was refused for a
// reason other than the expected ones (a delegated subagent log, a log over the 16 MiB window).
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { authorizeDshTranscript, DshLogDecoder, DshTranscriptUnavailable, readDshLog } from '../src/index.ts'

const { values } = parseArgs({ options: { root: { type: 'string' }, limit: { type: 'string', default: '100' } } })
if (!values.root) { console.error('usage: corpus-check --root <dsh sessions dir> [--limit N]'); process.exit(2) }
const root = values.root
const limit = Math.max(1, Number(values.limit) || 100)

const logs = []
let older = 0
for (const project of await readdir(root).catch(() => [])) {
  for (const session of await readdir(join(root, project)).catch(() => [])) {
    const dir = join(root, project, session)
    let names
    try { names = await readdir(dir) } catch { continue }
    const name = names.includes('session.v4.jsonl.zstd') ? 'session.v4.jsonl.zstd' : names.includes('session.v4.jsonl') ? 'session.v4.jsonl' : null
    if (name === null) { if (names.some(n => /^session(\.v[0-3])?\.jsonl/.test(n))) older++; continue }
    const path = join(dir, name)
    try { logs.push({ path, session, mtime: (await stat(path)).mtimeMs }) } catch { /* gone while listed */ }
  }
}
logs.sort((a, b) => b.mtime - a.mtime)
const picked = logs.slice(0, limit)

const total = { files: 0, compressed: 0, records: 0, bytes: 0, malformed: 0, events: 0 }
const unknown = new Map()
const refused = new Map()
const mapped = new Map()
for (const { path, session } of picked) {
  total.files++
  if (path.endsWith('.zstd')) total.compressed++
  const binding = await authorizeDshTranscript(path, root)
  if (binding === null) { refused.set('unauthorized', (refused.get('unauthorized') ?? 0) + 1); continue }
  let bytes
  try { bytes = await readDshLog(binding) } catch (error) {
    const reason = error instanceof DshTranscriptUnavailable && /window/.test(error.reason) ? 'too-large' : 'unreadable'
    refused.set(reason, (refused.get(reason) ?? 0) + 1)
    continue
  }
  const d = new DshLogDecoder(`dsh:${session}`, undefined, { expectedSession: session })
  const changes = [...d.feed(bytes), ...d.finish()]
  for (const c of changes) if (c.kind !== 'settle-assistant') total.events += c.entries.length; else if (c.entry) total.events++
  const st = d.stats()
  total.records += st.records
  total.bytes += st.bytes
  total.malformed += st.malformed
  for (const [kind, k] of Object.entries(st.byKind)) {
    if (k.unknown) unknown.set(kind, (unknown.get(kind) ?? 0) + k.unknown)
    if (k.mapped) mapped.set(kind, (mapped.get(kind) ?? 0) + k.mapped)
  }
  const u = d.unavailable()
  if (u) {
    const key = u.reason === 'unknown-surface' ? `${u.reason}:${u.detail}` : u.reason
    refused.set(key, (refused.get(key) ?? 0) + 1)
  }
}

const sum = m => [...m.values()].reduce((a, b) => a + b, 0)
const list = m => [...m.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k}:${n}`).join(' ') || '-'
const unexpected = [...refused.keys()].filter(k => k !== 'delegated' && k !== 'too-large')
console.log(`dsh corpus: logs-in-store=${logs.length} older-generation-only=${older} files=${total.files} compressed=${total.compressed} records=${total.records} bytes=${total.bytes} events=${total.events}`)
console.log(`malformed=${total.malformed} unknown=${sum(unknown)} refused=${sum(refused)} unexpected-refusals=${unexpected.reduce((n, k) => n + refused.get(k), 0)}`)
console.log(`unknown types: ${list(unknown)}`)
console.log(`refused by reason: ${list(refused)}`)
console.log(`mapped kinds: ${mapped.size}`)
process.exit(sum(unknown) === 0 && unexpected.length === 0 ? 0 : 1)
