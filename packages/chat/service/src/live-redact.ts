// The live preview's redaction filter (N3b). Every preview text goes through redactLive before it leaves the chat
// service (the `live` event and snapshot.live), so the obvious secret shapes a terminal screen can show are masked on
// the page. It is a pure function of its arguments: no state of its own, no I/O.
//
// It catches KNOWN SHAPES ONLY: the token prefixes below, PEM private key blocks, bearer values, `name=value`
// assignments whose name ends in key/secret/token/password, and long mixed-case runs that look generated. A secret of
// any other shape (a short password in prose, a token cut so its prefix is gone and its rest is short) passes through.
// It is not chat-redact (packages/chat/redact), which scrambles whole transcripts into test fixtures offline, and it
// does not touch the conversation turns: the transcript turn that replaces the preview is shown verbatim, as before.
//
// FXR: a preview is always half drawn, so the rules do not wait for a value to finish. An open quote runs to the
// line's end; the assignment, bearer and long-run rules follow a hard wrap like the token prefixes; on the text's last
// line (the one being drawn) a sensitive name's value is masked with no digit or length test, and so is a trailing
// mixed run of 20+ characters. And a line masked once stays masked: redactLive hands back each masked line's start
// (`sticky`), LiveTail hands those back on its next poll, and a line that still starts the same way is masked from the
// same column on, so a value that stops matching once it is finished (`password: correcthorse` and then prose) is not
// shown then. The function stays pure: that state goes in and out through its arguments.
//
// Order: the text is normalised (NFKC, zero-width and control characters out, so `ｓｋ-ａｎｔ-` or an escape sequence
// cannot split a prefix), redacted whole, and only then capped to its last `maxChars` (cut at a line start), so the cap
// can only cut a `[redacted]`, never leave a token's tail without the head that made it recognisable.

export const REDACTED = '[redacted]'
/** The preview's length cap, in characters, after redaction (the reader already keeps at most 4,000). */
export const LIVE_PREVIEW_MAX = 2_000

export interface RedactOptions {
  /** Keep at most this many characters, the end of the text (LIVE_PREVIEW_MAX). */
  maxChars?: number
  /** The text's wrap width, if known: a line this long (less 1) was hard-wrapped by the screen. */
  wrapCols?: number
  /** Lines masked on earlier polls (Redacted.sticky): a line that still starts with one is masked from its column on. */
  sticky?: readonly StickyLine[]
}

/**
 * A line masked once: its normalised text up to the masked span's end, and the column the span began at. It holds the
 * secret's start, so it is as private as the raw screen text: LiveTail keeps it, never hands it out.
 */
export interface StickyLine {
  readonly head: string
  readonly col: number
}

export interface Redacted {
  text: string
  /** How many spans were masked. */
  redactions: number
  /** Whether the cap cut the text's start. */
  capped: boolean
  /** The lines this call masked, for the next poll's `sticky`. */
  sticky: StickyLine[]
}

// A masked character, while the rules run: each rule masks into a copy of the text of the same length, so a later
// rule sees an earlier one's mask (and does not match across or into it) and every position still means the same
// character of the input. Each run of it becomes one `[redacted]` at the end. It is stripped from the input first.
const HIDE = ''

// A generated token's own characters. The screen hard-wraps a long token at its width (the reader strips the indent),
// so a value that runs to the end of a full-width line goes on over the next line's leading run (see follow()). A
// line is full width when it is at least `wrapCols - 1` long (LiveTail passes the screen's width less the indent);
// with no width given, when it is at least WRAP_MIN_COLS and within 2 of the text's longest line. A shorter line
// ended by itself, and its next line (perhaps `2. …`) is left alone.
const TOKEN = '[A-Za-z0-9_-]'
const WRAP_MIN_COLS = 60
const CONTINUATION = /\n[ \t]*[A-Za-z0-9_+/=.~-]+/y

/** Token prefixes: Anthropic, GitHub (classic, fine-grained, OAuth, app, refresh), AWS access key ids, Slack. */
const PREFIXED = new RegExp(
  [
    `sk-ant-${TOKEN}*`,
    `\\bgh[pousr]_[A-Za-z0-9]+`,
    `\\bgithub_pat_[A-Za-z0-9_]+`,
    `\\bxox[abposr]-[A-Za-z0-9-]+`,
  ].join('|'),
  'gi',
)
/** AWS access key ids, case-sensitive (so "Asianization" stays). */
const AWS_KEY_ID = /\b(?:AKIA|ASIA)[0-9A-Z]{8,}\b/g

/** A PEM private key block: BEGIN to END; to the text's end while the END line is not drawn yet; from the start when only END shows. */
const PEM_BEGIN = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g
const PEM_END_ONLY = /^[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g

/** `Bearer <value>` (an Authorization header, a curl line): the word stays, the value goes. */
const BEARER = /(\bbearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi

// `name=value` / `name: value` where the name ends in key, secret, token, password, pass, passphrase (FOO_API_KEY=…,
// "client_secret": "…", --password=…, DB_PASS=…). `=` masks any value; `:` masks only a quoted value or one with no
// space that holds a digit, so prose like "the key: idea" stays (but see LAST_NAMED). A quote not closed yet runs to
// the line's end: the poll may have caught the value half drawn.
// (The name's prefix is bounded, so a long `a.a.a…` costs linear time, not quadratic.)
const NAME = '[A-Za-z0-9_.-]{0,64}(?:key|secret|token|passw(?:or)?d|pwd|pass(?:phrase)?)'
const ASSIGN_EQ = new RegExp(`(\\b${NAME}["']?\\s*=(?![=>])\\s*)(?:"[^"\\n]*"?|'[^'\\n]*'?|[^\\s"',;&${HIDE}]+)`, 'gi')
const ASSIGN_COLON = new RegExp(`(\\b${NAME}["']?\\s*:\\s*)(?:"[^"\\n]+"?|'[^'\\n]+'?|(?=[^\\s"'${HIDE}]*\\d)[^\\s"',;${HIDE}]{6,})`, 'gi')
/** On the text's last line, the one being drawn: a sensitive name's value with no digit or length test (`password: correcthorse` before its `9`). */
const LAST_NAMED = new RegExp(`(\\b${NAME}["']?[ \\t]*[:=][ \\t]*)[^\\s"',;${HIDE}]+(?=[ \\t]*$)`, 'gi')

/** A long generated-looking run: 32+ token characters (no `/`, so a URL path stays) holding a lower case letter, an upper case letter and a digit. */
const LONG_RUN = /[A-Za-z0-9_+=-]{32,}/g
/** The same, 20+ characters, at the very end of the text: a generated token half drawn. */
const LAST_RUN = /(?<![A-Za-z0-9_+=-])[A-Za-z0-9_+=-]{20,}(?=[ \t]*$)/g
const MIXED = (s: string) => /[a-z]/.test(s) && /[A-Z]/.test(s) && /[0-9]/.test(s)
/** What a sticky line's span still covers past its old end: the value going on being drawn. */
const VALUE_CHAR = /[^\s"',;]/

// eslint-disable-next-line no-control-regex
const ESCAPES = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-_]/g
// eslint-disable-next-line no-control-regex
const INVISIBLE = /[\u0000-\u0008\u000b-\u001f\u007f­​-‏⁠-⁤﻿]/g

interface Rule {
  pattern: RegExp
  /** Mask after the first group (a name, `Bearer `), not the whole match. */
  keepHead?: boolean
  /** Follow the screen's hard wrap of a value that runs to a full-width line's end. */
  follow?: boolean
  /** Mask only a match that passes. */
  test?: (value: string) => boolean
}

const RULES: readonly Rule[] = [
  { pattern: PREFIXED, follow: true },
  { pattern: AWS_KEY_ID },
  { pattern: BEARER, keepHead: true, follow: true },
  { pattern: ASSIGN_EQ, keepHead: true, follow: true },
  { pattern: ASSIGN_COLON, keepHead: true, follow: true },
  { pattern: LONG_RUN, follow: true, test: MIXED },
  { pattern: LAST_NAMED, keepHead: true },
  { pattern: LAST_RUN, test: MIXED },
]

/** The end of a value at `end`, carried over the screen's hard wraps of a long line. */
function follow(view: string, end: number, wrapAt: number): number {
  for (;;) {
    const lineStart = view.lastIndexOf('\n', end - 1) + 1
    if (view[end] !== '\n' || end - lineStart < wrapAt) return end
    CONTINUATION.lastIndex = end
    const next = CONTINUATION.exec(view)
    if (!next) return end
    end += next[0].length
  }
}

/** Masks [start, end) spans of `view` (in order, not overlapping) with HIDE, and marks them in `masked`. */
function hide(view: string, spans: ReadonlyArray<readonly [number, number]>, masked: Uint8Array): string {
  if (spans.length === 0) return view
  let out = ''
  let from = 0
  for (const [start, end] of spans) {
    const s = Math.max(start, from)
    if (end <= s) continue
    out += view.slice(from, s) + HIDE.repeat(end - s)
    masked.fill(1, s, end)
    from = end
  }
  return out + view.slice(from)
}

function spansOf(view: string, rule: Rule, wrapAt: number): Array<[number, number]> {
  const spans: Array<[number, number]> = []
  const p = rule.pattern
  p.lastIndex = 0
  for (let m = p.exec(view); m !== null; m = p.exec(view)) {
    const matchEnd = m.index + m[0].length
    if (m[0].length === 0) {
      p.lastIndex += 1
      continue
    }
    const start = m.index + (rule.keepHead ? (m[1]?.length ?? 0) : 0)
    if (start >= matchEnd || (rule.test && !rule.test(view.slice(start, matchEnd)))) continue
    const end = rule.follow ? follow(view, matchEnd, wrapAt) : matchEnd
    spans.push([start, end])
    p.lastIndex = Math.max(p.lastIndex, end)
  }
  return spans
}

/** Each line's span from an earlier poll, on a line that still starts the same way, run on over the value's characters. */
function stickySpans(orig: string, sticky: readonly StickyLine[]): Array<[number, number]> {
  const spans: Array<[number, number]> = []
  if (sticky.length === 0) return spans
  let lineStart = 0
  while (lineStart <= orig.length) {
    let lineEnd = orig.indexOf('\n', lineStart)
    if (lineEnd === -1) lineEnd = orig.length
    for (const line of sticky) {
      if (lineStart + line.head.length > lineEnd || !orig.startsWith(line.head, lineStart)) continue
      let end = lineStart + line.head.length
      while (end < lineEnd && VALUE_CHAR.test(orig[end]!)) end += 1
      spans.push([lineStart + line.col, end])
    }
    lineStart = lineEnd + 1
  }
  return spans.sort((a, b) => a[0] - b[0])
}

/** The masked lines' starts, for the next poll. */
function stickyOf(orig: string, masked: Uint8Array): StickyLine[] {
  const out: StickyLine[] = []
  let lineStart = 0
  while (lineStart <= orig.length) {
    let lineEnd = orig.indexOf('\n', lineStart)
    if (lineEnd === -1) lineEnd = orig.length
    let first = -1
    let last = -1
    for (let i = lineStart; i < lineEnd; i++) {
      if (masked[i] === 1) {
        if (first === -1) first = i
        last = i
      }
    }
    if (first !== -1) {
      const head = orig.slice(lineStart, last + 1)
      if (head.trim().length >= 3) out.push({ head, col: first - lineStart })
    }
    lineStart = lineEnd + 1
  }
  return out
}

/** Masks the known secret shapes in a preview text (and the lines `sticky` names), then caps it. Pure. */
export function redactLive(input: string, opts: RedactOptions = {}): Redacted {
  const maxChars = Math.max(1, opts.maxChars ?? LIVE_PREVIEW_MAX)

  const orig = input.normalize('NFKC').replace(/\r\n?/g, '\n').replace(ESCAPES, '').replace(INVISIBLE, '')
  const masked = new Uint8Array(orig.length)
  let view = orig
  const whole = (pattern: RegExp) => {
    const spans: Array<[number, number]> = []
    pattern.lastIndex = 0
    for (let m = pattern.exec(view); m !== null; m = pattern.exec(view)) {
      if (m[0].length === 0) {
        pattern.lastIndex += 1
        continue
      }
      spans.push([m.index, m.index + m[0].length])
      if (!pattern.global) break
    }
    view = hide(view, spans, masked)
  }
  whole(PEM_BEGIN)
  if (/-----END [A-Z0-9 ]*PRIVATE KEY-----/.test(view)) whole(PEM_END_ONLY)
  let longest = 0
  for (const line of view.split('\n')) longest = Math.max(longest, line.length)
  const wrapAt = opts.wrapCols !== undefined && opts.wrapCols > 1 ? opts.wrapCols - 1 : Math.max(WRAP_MIN_COLS, longest - 2)
  for (const rule of RULES) view = hide(view, spansOf(view, rule, wrapAt), masked)
  view = hide(view, stickySpans(orig, opts.sticky ?? []), masked)

  const sticky = stickyOf(orig, masked)
  let n = 0
  let text = view.replace(/+/g, () => {
    n += 1
    return REDACTED
  })

  let capped = false
  if (text.length > maxChars) {
    capped = true
    const tail = text.slice(text.length - maxChars)
    const nl = tail.indexOf('\n')
    // cut at a line start, so no partial first line (perhaps a token's tail) is kept; one huge line is cut as it is
    text = '…\n' + (nl >= 0 && nl < tail.length - 1 ? tail.slice(nl + 1) : tail)
  }
  return { text, redactions: n, capped, sticky }
}
