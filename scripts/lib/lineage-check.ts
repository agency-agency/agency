// The lineage gate: every lifted file's header has a LINEAGE.md row, every file row has its file and header,
// every donor pin is listed, and the repo holds none of the forbidden names or strings (plan P2 §2.4, F0).
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { basename, extname, join } from 'node:path'

export interface Problem {
  file: string
  line?: number
  message: string
}

export interface Report {
  files: number
  headers: number
  rows: number
  problems: Problem[]
}

/** Modes whose row names a file in this repo that must exist and carry a header. */
const FILE_MODES = new Set(['verbatim', 'near-verbatim', 'port'])
/** Modes whose row records a donor decision without a lifted file. */
const RECORD_MODES = new Set(['concept', 'pending', 'dropped'])

const HEADER_LINES = 5
const MARKER = 'Derived from '
const HEADER = /Derived from ([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)@([^\s(]+) \(([^)]+)\), (\S+)/

/** Files that can carry a comment header. JSON and extensionless data files cannot. */
const COMMENTABLE = new Set([
  '.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs', '.sh', '.bash', '.yml', '.yaml', '.md', '.rs', '.py',
  '.toml', '.nix', '.css', '.html',
])

const FORBIDDEN_NAMES = new Set(['AGENTS.md', 'CLAUDE.md'])

// Built from fragments so this file does not trip its own scan.
const FORBIDDEN: { pattern: RegExp; label: string }[] = [
  { pattern: new RegExp(`\\b(${'TO' + 'DO'}|${'FIX' + 'ME'})\\b`), label: 'a work marker' },
  { pattern: new RegExp(`\\bctx\\.(${'her' + 'dr'}|${'ov' + 'is'}|${'d' + 'b'})\\b`), label: 'a retired Context service name' },
  { pattern: new RegExp(`\\b${'tm' + 'ux'}\\b`, 'i'), label: 'a terminal multiplexer the floor does not use' },
]

/** Paths whose content is not scanned for forbidden strings: verbatim upstream docs and generated files. */
const CONTENT_EXEMPT = [/^docs\/upstream\//, /(^|\/)pnpm-lock\.yaml$/]

interface PinRow {
  donor: string
  pin: string
  licence: string
}

interface FileRow {
  line: number
  floorPath: string
  donor: string
  pin: string
  donorPath: string
  mode: string
}

const cell = (raw: string) => raw.trim().replace(/^`(.*)`$/, '$1').trim()

/** Reads every markdown table whose header row starts with `first` into objects keyed by lowercased header. */
function tables(text: string, first: string): { line: number; cells: Record<string, string> }[] {
  const out: { line: number; cells: Record<string, string> }[] = []
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const head = lines[i]!.trim()
    if (!head.startsWith('|')) continue
    const keys = head.slice(1, -1).split('|').map((k) => cell(k).toLowerCase())
    if (keys[0] !== first.toLowerCase() || !/^\|[\s:|-]+\|$/.test(lines[i + 1]?.trim() ?? '')) continue
    let j = i + 2
    for (; j < lines.length && lines[j]!.trim().startsWith('|'); j++) {
      const values = lines[j]!.trim().slice(1, -1).split('|').map(cell)
      const cells: Record<string, string> = {}
      keys.forEach((k, n) => (cells[k] = values[n] ?? ''))
      out.push({ line: j + 1, cells })
    }
    i = j
  }
  return out
}

/** Two pins agree when one is a prefix of the other (short and long shas), or when they are equal. */
function samePin(a: string, b: string): boolean {
  const hex = /^[0-9a-f]{7,40}$/
  if (hex.test(a) && hex.test(b)) return a.startsWith(b) || b.startsWith(a)
  return a === b
}

function covers(floorPath: string, file: string): boolean {
  if (floorPath.endsWith('/**')) return file.startsWith(floorPath.slice(0, -2))
  return floorPath === file
}

function listFiles(root: string): string[] {
  const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: root,
    encoding: 'utf8',
  })
  return [...new Set(out.split('\0').filter(Boolean))]
    .filter((f) => existsSync(join(root, f)) && statSync(join(root, f)).isFile())
    .sort()
}

function isBinary(bytes: Buffer): boolean {
  return bytes.subarray(0, 8000).includes(0)
}

function commentable(file: string, text: string): boolean {
  const ext = extname(file)
  if (ext) return COMMENTABLE.has(ext)
  return text.startsWith('#!')
}

export function checkTree(root: string): Report {
  const problems: Problem[] = []
  const lineagePath = join(root, 'LINEAGE.md')
  if (!existsSync(lineagePath)) {
    return { files: 0, headers: 0, rows: 0, problems: [{ file: 'LINEAGE.md', message: 'missing' }] }
  }
  const lineage = readFileSync(lineagePath, 'utf8')

  const pins: PinRow[] = tables(lineage, 'Donor').map(({ cells }) => ({
    donor: cells['donor'] ?? '',
    pin: cells['pin'] ?? '',
    licence: cells['licence'] ?? '',
  }))
  const rows: FileRow[] = tables(lineage, 'Floor path').map(({ line, cells }) => ({
    line,
    floorPath: cells['floor path'] ?? '',
    donor: cells['donor'] ?? '',
    pin: cells['pin'] ?? '',
    donorPath: cells['donor path'] ?? '',
    mode: cells['mode'] ?? '',
  }))
  const pinOf = (donor: string, pin: string) => pins.find((p) => p.donor === donor && samePin(p.pin, pin))

  for (const row of rows) {
    const at = { file: 'LINEAGE.md', line: row.line }
    if (!FILE_MODES.has(row.mode) && !RECORD_MODES.has(row.mode)) {
      problems.push({ ...at, message: `unknown mode "${row.mode}"` })
    }
    if (!pinOf(row.donor, row.pin)) problems.push({ ...at, message: `${row.donor}@${row.pin} is not in the pins table` })
  }

  const files = listFiles(root)
  let headers = 0
  const headed = new Set<string>()
  for (const file of files) {
    if (FORBIDDEN_NAMES.has(basename(file))) problems.push({ file, message: 'forbidden file name' })
    const bytes = readFileSync(join(root, file))
    if (isBinary(bytes)) continue
    const text = bytes.toString('utf8')
    const lines = text.split('\n')

    lines.slice(0, HEADER_LINES).forEach((line, n) => {
      if (!line.includes(MARKER)) return
      const m = HEADER.exec(line)
      if (!m) {
        problems.push({ file, line: n + 1, message: 'malformed lineage header' })
        return
      }
      headers++
      headed.add(file)
      const [, donor, pin, licence, donorPath] = m as unknown as [string, string, string, string, string]
      const known = pinOf(donor, pin)
      if (!known) problems.push({ file, line: n + 1, message: `${donor}@${pin} is not in the pins table` })
      else if (known.licence.toLowerCase() !== licence.trim().toLowerCase()) {
        problems.push({ file, line: n + 1, message: `licence "${licence}" differs from the pins table ("${known.licence}")` })
      }
      const row = rows.find((r) => FILE_MODES.has(r.mode) && covers(r.floorPath, file))
      if (!row) problems.push({ file, line: n + 1, message: 'lineage header has no LINEAGE.md row' })
      else if (row.donor !== donor || !samePin(row.pin, pin)) {
        problems.push({ file, line: n + 1, message: `header names ${donor}@${pin}, LINEAGE.md row says ${row.donor}@${row.pin}` })
      } else if (!row.floorPath.endsWith('/**') && row.donorPath !== donorPath) {
        problems.push({ file, line: n + 1, message: `header names ${donorPath}, LINEAGE.md row says ${row.donorPath}` })
      }
    })

    if (CONTENT_EXEMPT.some((re) => re.test(file))) continue
    lines.forEach((line, n) => {
      for (const { pattern, label } of FORBIDDEN) {
        if (pattern.test(line)) problems.push({ file, line: n + 1, message: `forbidden string (${label})` })
      }
    })
  }

  for (const row of rows) {
    if (!FILE_MODES.has(row.mode)) continue
    const matched = files.filter((f) => covers(row.floorPath, f))
    if (matched.length === 0) {
      problems.push({ file: 'LINEAGE.md', line: row.line, message: `no file at ${row.floorPath}` })
      continue
    }
    for (const f of matched) {
      if (headed.has(f)) continue
      const text = readFileSync(join(root, f), 'utf8')
      if (commentable(f, text)) problems.push({ file: f, message: `LINEAGE.md row ${row.line} claims it, but it has no lineage header` })
    }
  }

  return { files: files.length, headers, rows: rows.length, problems }
}
