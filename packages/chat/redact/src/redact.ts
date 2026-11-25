import { createHmac } from 'node:crypto'
import { resolve, sep } from 'node:path'

export const KEPT_KEYS = [
  'type',
  'role',
  'kind',
  'subtype',
  'name',
  'version',
  'state',
  'status',
  'stop_reason',
] as const

export interface RedactOptions {
  seed: string
  keepKeys?: string[]
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const HEX_DIGITS = '0123456789abcdef'

function keystream(value: string, seed: string): Buffer {
  const stream = Buffer.alloc(value.length)
  let offset = 0
  let blockIndex = 0
  while (offset < value.length) {
    const block = createHmac('sha256', seed).update(value + '\u0000' + blockIndex).digest()
    const take = Math.min(block.length, value.length - offset)
    block.copy(stream, offset, 0, take)
    offset += take
    blockIndex += 1
  }
  return stream
}

export function redactString(value: string, seed: string): string {
  const stream = keystream(value, seed)
  let out = ''
  if (UUID_PATTERN.test(value)) {
    for (let index = 0; index < value.length; index += 1) {
      if (value.charAt(index) === '-') out += '-'
      else out += HEX_DIGITS.charAt((stream[index] ?? 0) % 16)
    }
    return out
  }
  for (let index = 0; index < value.length; index += 1) {
    if (/\s/.test(value.charAt(index))) out += ' '
    else out += String.fromCharCode(97 + ((stream[index] ?? 0) % 26))
  }
  return out
}

export function redactValue(v: unknown, seed: string, keep: ReadonlySet<string>, key?: string): unknown {
  if (typeof v === 'string') {
    if (key !== undefined && keep.has(key)) return v
    return redactString(v, seed)
  }
  if (v === null) return null
  if (typeof v === 'number' || typeof v === 'boolean') return v
  if (Array.isArray(v)) return v.map((item) => redactValue(item, seed, keep, key))
  if (typeof v === 'object') {
    // A null-prototype object keeps a `__proto__` key as an ordinary key (JSON.parse makes it an own property).
    const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>
    for (const [childKey, childValue] of Object.entries(v as Record<string, unknown>)) {
      out[childKey] = redactValue(childValue, seed, keep, childKey)
    }
    return out
  }
  return v
}

export function redactJsonl(text: string, opts: RedactOptions): string {
  if (opts.seed === '') throw new Error('redact: seed must not be empty')
  const keep = new Set<string>([...KEPT_KEYS, ...(opts.keepKeys ?? [])])
  const lines = text.split('\n')
  const out: string[] = []
  for (const rawLine of lines) {
    let line = rawLine
    let carriageReturn = false
    if (line.endsWith('\r')) {
      line = line.slice(0, -1)
      carriageReturn = true
    }
    let result: string
    if (line.trim() === '') {
      result = ''
    } else {
      try {
        const parsed: unknown = JSON.parse(line)
        result = JSON.stringify(redactValue(parsed, opts.seed, keep)) ?? 'null'
      } catch {
        result = '"unparsed"'
      }
    }
    out.push(carriageReturn ? result + '\r' : result)
  }
  return out.join('\n')
}

export const FORBIDDEN_DIRS = ['.claude', '.claude-work', '.codex', '.dsh'] as const

export function outPathRefusal(inPath: string, outPath: string): string | null {
  const resolvedOut = resolve(outPath)
  if (resolvedOut === resolve(inPath)) return 'output path is the same as the input'
  const segments = resolvedOut.split(sep)
  for (const dir of FORBIDDEN_DIRS) {
    if (segments.includes(dir)) return `output path is under a harness store (${dir})`
  }
  return null
}
