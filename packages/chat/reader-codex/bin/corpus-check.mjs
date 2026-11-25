#!/usr/bin/env node
// corpus-check --root <codex sessions dir> [--limit N]: a read-only pass of the Codex reader over the newest N rollouts
// (sessions/YYYY/MM/DD/rollout-*.jsonl, newest day folders and names first). It prints counts and record-type names
// only, never message text or paths, and writes nothing. Exit 0 when no record type is unknown and no line is malformed
// (an unterminated final line of a live rollout is not counted).
import { readdir, readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { parseArgs } from 'node:util'
import { CodexRolloutDecoder, interactiveCodexRollout } from '../src/index.ts'

const { values } = parseArgs({ options: { root: { type: 'string' }, limit: { type: 'string', default: '100' } } })
if (!values.root) { console.error('usage: corpus-check --root <codex sessions dir> [--limit N]'); process.exit(2) }
const root = values.root
const limit = Math.max(1, Number(values.limit) || 100)
const WINDOW = 16 * 1024 * 1024

const desc = async (dir) => (await readdir(dir).catch(() => [])).sort().reverse()
const picked = []
let inStore = 0
outer: for (const y of await desc(root)) for (const m of await desc(join(root, y))) for (const d of await desc(join(root, y, m))) {
  const names = (await desc(join(root, y, m, d))).filter(n => /^rollout-.*\.jsonl$/.test(n))
  inStore += names.length
  for (const n of names) { if (picked.length < limit) picked.push(join(root, y, m, d, n)); else if (inStore > limit * 4) break outer }
}

const total = { files: 0, records: 0, bytes: 0, malformed: 0, events: 0, overWindow: 0, interactive: 0, ordinalGaps: 0 }
const unknown = new Map()
const versions = new Map()
const ends = new Map()
for (const path of picked) {
  const bytes = await readFile(path).catch(() => null)
  if (bytes === null) continue
  total.files++
  if (bytes.length > WINDOW) total.overWindow++
  const d = new CodexRolloutDecoder('codex:corpus')
  const changes = d.feed(bytes)
  // an unterminated final line belongs to a rollout still being written: leave it, as a live reader would
  for (const c of changes) if (c.kind !== 'settle-assistant') total.events += c.entries.length; else if (c.entry) total.events++
  const st = d.stats()
  const state = d.checkpoint()
  total.records += st.records
  total.bytes += st.bytes
  total.malformed += st.malformed
  total.ordinalGaps += state.ordinalGaps
  for (const [kind, k] of Object.entries(st.byKind)) if (k.unknown) unknown.set(kind, (unknown.get(kind) ?? 0) + k.unknown)
  const meta = d.meta()
  if (meta?.cliVersion) versions.set(meta.cliVersion, (versions.get(meta.cliVersion) ?? 0) + 1)
  const first = bytes.subarray(0, Math.max(0, bytes.indexOf(0x0a)))
  try { const h = JSON.parse(first.toString('utf8')); if (h.type === 'session_meta' && interactiveCodexRollout(h.payload, basename(path))) total.interactive++ } catch { /* no header line */ }
  const end = d.turnEnd() ?? 'none'
  ends.set(end, (ends.get(end) ?? 0) + 1)
}

const sum = m => [...m.values()].reduce((a, b) => a + b, 0)
const list = m => [...m.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k}:${n}`).join(' ') || '-'
console.log(`codex corpus: files=${total.files} interactive=${total.interactive} records=${total.records} bytes=${total.bytes} events=${total.events} over-16MiB=${total.overWindow} ordinal-gaps=${total.ordinalGaps}`)
console.log(`malformed=${total.malformed} unknown=${sum(unknown)}`)
console.log(`unknown types: ${list(unknown)}`)
console.log(`cli versions: ${list(versions)}`)
console.log(`last turn: ${list(ends)}`)
process.exit(sum(unknown) === 0 && total.malformed === 0 ? 0 : 1)
