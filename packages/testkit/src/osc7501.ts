// OSC 7501 (the Program Status Protocol) reports for tests: an encoder that refuses anything a terminal would
// discard, and a validator that mirrors the parser herdr-core runs (Ghostty's program_status), so a spec can
// check what a fake program printed. Limits count bytes, and one violation discards the whole report.
export const OSC7501_STATES = ['idle', 'working', 'done', 'blocked', 'error', 'clear'] as const
export type Osc7501State = (typeof OSC7501_STATES)[number]

export const OSC7501_KINDS = ['permission', 'question', 'auth'] as const
export type Osc7501Kind = (typeof OSC7501_KINDS)[number]

export const LIMITS = {
  sequenceBytes: 4096,
  bodyBytes: 4087,
  keyBytes: 16,
  appBytes: 32,
  idBytes: 128,
  idSegmentBytes: 32,
  idDepth: 8,
  titleEncodedBytes: 256,
  titleBytes: 192,
  msgEncodedBytes: 2732,
  msgBytes: 2048,
} as const

export interface Osc7501Report {
  state: Osc7501State
  id?: string
  kind?: Osc7501Kind
  progress?: number
  app?: string
  title?: string
  msg?: string
}

export class Osc7501Error extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'Osc7501Error'
  }
}

const OSC_PREFIX = '\x1b]7501;'
const ST = '\x1b\\'
const BEL = '\x07'
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/
const NAME = /^[A-Za-z0-9_.+-]+$/
const VALUE_ALPHABET = /^[A-Za-z0-9_.+,/=-]*$/
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/
const ASCII_WHITESPACE = /^[\t\n\v\f\r ]+|[\t\n\v\f\r ]+$/g

function trimAscii(value: string): string {
  return value.replace(ASCII_WHITESPACE, '')
}

function isName(value: string): boolean {
  return NAME.test(value)
}

function isState(value: string): value is Osc7501State {
  return (OSC7501_STATES as readonly string[]).includes(value)
}

function isKind(value: string): value is Osc7501Kind {
  return (OSC7501_KINDS as readonly string[]).includes(value)
}

function isValidId(id: string): boolean {
  if (Buffer.byteLength(id, 'utf8') > LIMITS.idBytes) return false
  const segments = id.split('/')
  if (segments.length > LIMITS.idDepth) return false
  for (const segment of segments) {
    if (Buffer.byteLength(segment, 'utf8') > LIMITS.idSegmentBytes) return false
    if (!isName(segment)) return false
  }
  return true
}

function encodeText(name: string, text: string, maxBytes: number, maxEncodedBytes: number): string {
  if (CONTROL_CHARS.test(text)) throw new Osc7501Error(`${name} contains a control character`)
  if (Buffer.byteLength(text, 'utf8') > maxBytes) throw new Osc7501Error(`${name} is too long`)
  const encoded = Buffer.from(text, 'utf8').toString('base64')
  if (encoded.length > maxEncodedBytes) throw new Osc7501Error(`${name} encoded is too long`)
  return encoded
}

/** The body of a report (after `7501;`); throws Osc7501Error when a terminal would discard it. */
export function reportBody(report: Osc7501Report): string {
  if (!isState(report.state)) throw new Osc7501Error(`unknown state: ${report.state}`)

  const pairs = [`state=${report.state}`]

  if (report.id !== undefined) {
    if (!isValidId(report.id)) throw new Osc7501Error(`invalid id: ${report.id}`)
    pairs.push(`id=${report.id}`)
  }

  if (report.kind !== undefined) {
    if (report.state !== 'blocked') throw new Osc7501Error('kind is only valid with blocked')
    if (!isKind(report.kind)) throw new Osc7501Error(`unknown kind: ${report.kind}`)
    pairs.push(`kind=${report.kind}`)
  }

  if (report.progress !== undefined) {
    if (report.state !== 'working' && report.state !== 'blocked') {
      throw new Osc7501Error('progress is only valid with working or blocked')
    }
    if (!Number.isInteger(report.progress) || report.progress < 0 || report.progress > 100) {
      throw new Osc7501Error(`invalid progress: ${report.progress}`)
    }
    pairs.push(`progress=${report.progress}`)
  }

  if (report.app !== undefined) {
    if (!isName(report.app)) throw new Osc7501Error(`invalid app: ${report.app}`)
    if (Buffer.byteLength(report.app, 'utf8') > LIMITS.appBytes) throw new Osc7501Error(`app is too long: ${report.app}`)
    pairs.push(`app=${report.app}`)
  }

  if (report.title !== undefined) {
    pairs.push(`title=${encodeText('title', report.title, LIMITS.titleBytes, LIMITS.titleEncodedBytes)}`)
  }

  if (report.msg !== undefined) {
    pairs.push(`msg=${encodeText('msg', report.msg, LIMITS.msgBytes, LIMITS.msgEncodedBytes)}`)
  }

  const body = pairs.join(':')
  if (Buffer.byteLength(body, 'utf8') > LIMITS.bodyBytes) throw new Osc7501Error('body is too long')
  return body
}

/** The whole escape sequence of a report, ended by ST (`ESC \\`) or BEL. */
export function encodeReport(report: Osc7501Report, terminator: 'st' | 'bel' = 'st'): string {
  return OSC_PREFIX + reportBody(report) + (terminator === 'st' ? ST : BEL)
}

/** The support query a program may send; a terminal that speaks 7501 answers it. */
export const PROBE = '\x1b]7501;?\x1b\\'

export type BodyCheck = { ok: true; state: Osc7501State } | { ok: false; reason: string }

function values(data: string, key: string): string[] {
  const out: string[] = []
  for (const pair of data.split(':')) {
    const eq = pair.indexOf('=')
    if (eq < 0) continue
    if (trimAscii(pair.slice(0, eq)) !== key) continue
    const value = trimAscii(pair.slice(eq + 1))
    if (!VALUE_ALPHABET.test(value)) continue
    out.push(value)
  }
  return out
}

function lastValue(data: string, key: string): string | undefined {
  const all = values(data, key)
  return all.length > 0 ? all[all.length - 1] : undefined
}

function isValidBase64(value: string): boolean {
  if (!BASE64.test(value)) return false
  const padding = value.length - value.replace(/=+$/, '').length
  const bodyLength = value.length - padding
  if (padding > 0) {
    if (value.length % 4 !== 0) return false
    if (padding === 1 && bodyLength % 4 !== 3) return false
    if (padding === 2 && bodyLength % 4 !== 2) return false
  } else if (bodyLength % 4 === 1) {
    return false
  }
  return true
}

type DecodedText = { ok: true; text: string } | { ok: false; reason: string }

function decodeText(value: string): DecodedText {
  if (!isValidBase64(value)) return { ok: false, reason: 'invalid base64' }
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(value, 'base64'))
  } catch {
    return { ok: false, reason: 'invalid utf-8' }
  }
  if (CONTROL_CHARS.test(text)) return { ok: false, reason: 'control character' }
  return { ok: true, text }
}

/** The parser's verdict on a body: the state it keeps, or why it discards the report. */
export function validateBody(body: string): BodyCheck {
  if (Buffer.byteLength(body, 'utf8') > LIMITS.bodyBytes) return { ok: false, reason: 'body is too long' }

  for (const pair of body.split(':')) {
    const eq = pair.indexOf('=')
    if (eq < 0) continue
    const key = trimAscii(pair.slice(0, eq))
    if (Buffer.byteLength(key, 'utf8') > LIMITS.keyBytes) return { ok: false, reason: 'key is too long' }
  }

  for (const id of values(body, 'id')) {
    if (!isValidId(id)) return { ok: false, reason: `invalid id: ${id}` }
  }

  for (const app of values(body, 'app')) {
    if (Buffer.byteLength(app, 'utf8') > LIMITS.appBytes) return { ok: false, reason: 'app is too long' }
  }

  for (const title of values(body, 'title')) {
    if (title.length > LIMITS.titleEncodedBytes) return { ok: false, reason: 'title encoded is too long' }
  }

  for (const msg of values(body, 'msg')) {
    if (msg.length > LIMITS.msgEncodedBytes) return { ok: false, reason: 'msg encoded is too long' }
  }

  const title = lastValue(body, 'title')
  if (title !== undefined) {
    const decoded = decodeText(title)
    if (!decoded.ok) return { ok: false, reason: `title: ${decoded.reason}` }
    if (Buffer.byteLength(decoded.text, 'utf8') > LIMITS.titleBytes) return { ok: false, reason: 'title is too long' }
  }

  const msg = lastValue(body, 'msg')
  if (msg !== undefined) {
    const decoded = decodeText(msg)
    if (!decoded.ok) return { ok: false, reason: `msg: ${decoded.reason}` }
    if (Buffer.byteLength(decoded.text, 'utf8') > LIMITS.msgBytes) return { ok: false, reason: 'msg is too long' }
  }

  const state = lastValue(body, 'state')
  if (state === undefined || !isState(state)) return { ok: false, reason: 'missing or unknown state' }
  return { ok: true, state }
}

/** Every 7501 body in a chunk of terminal output, in order. */
export function parseSequences(output: string): string[] {
  const bodies: string[] = []
  let index = 0
  while (index <= output.length) {
    const start = output.indexOf(OSC_PREFIX, index)
    if (start < 0) break
    const bodyStart = start + OSC_PREFIX.length
    const st = output.indexOf(ST, bodyStart)
    const bel = output.indexOf(BEL, bodyStart)
    const end = st < 0 ? bel : bel < 0 ? st : Math.min(st, bel)
    if (end < 0) break
    bodies.push(output.slice(bodyStart, end))
    index = end + 1
  }
  return bodies
}
