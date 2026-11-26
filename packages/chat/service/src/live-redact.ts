// The live preview's redaction filter (N3b). Every preview text goes through redactLive before it leaves the chat
// service (the `live` event and snapshot.live), so the obvious secret shapes a terminal screen can show are masked on
// the page. It is a pure function of the text: no state, no I/O.
//
// It catches KNOWN SHAPES ONLY: the token prefixes below, PEM private key blocks, bearer values, `name=value`
// assignments whose name ends in key/secret/token/password, and long mixed-case runs that look generated. A secret of
// any other shape (a short password in prose, a token cut so its prefix is gone and its rest is short) passes through.
// It is not chat-redact (packages/chat/redact), which scrambles whole transcripts into test fixtures offline, and it
// does not touch the conversation turns: the transcript turn that replaces the preview is shown verbatim, as before.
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
}

export interface Redacted {
  text: string
  /** How many spans were masked. */
  redactions: number
  /** Whether the cap cut the text's start. */
  capped: boolean
}

// A generated token's own characters. The screen hard-wraps a long token at its width (the reader strips the indent),
// so a token that runs to the end of a full-width line goes on over the next line's leading run (see wrapped()). A
// line is full width when it is at least `wrapCols - 1` long (LiveTail passes the screen's width less the indent);
// with no width given, when it is at least WRAP_MIN_COLS and within 2 of the text's longest line. A shorter line
// ended by itself, and its next line (perhaps `2. …`) is left alone.
const TOKEN = '[A-Za-z0-9_-]'
const WRAP_MIN_COLS = 60
const CONTINUATION = /\n[ \t]*[A-Za-z0-9_-]+/y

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
const PEM_END_ONLY = /^[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/

/** `Bearer <value>` (an Authorization header, a curl line): the word stays, the value goes. */
const BEARER = /\b(bearer)(\s+)[A-Za-z0-9._~+/=-]{6,}/gi

// `name=value` / `name: value` where the name ends in key, secret, token, password (FOO_API_KEY=…, "client_secret": "…",
// --password=…). `=` masks any value; `:` masks only a quoted value or one with no space that holds a digit, so prose
// like "the key: idea" stays.
// (The name's prefix is bounded, so a long `a.a.a…` costs linear time, not quadratic.)
const NAME = '[A-Za-z0-9_.-]{0,64}(?:key|secret|token|passw(?:or)?d|pwd)'
const ASSIGN_EQ = new RegExp(`(\\b${NAME}["']?\\s*=(?![=>])\\s*)(?:"[^"\\n]*"|'[^'\\n]*'|[^\\s"',;&]+)`, 'gi')
const ASSIGN_COLON = new RegExp(`(\\b${NAME}["']?\\s*:\\s*)(?:"[^"\\n]+"|'[^'\\n]+'|(?=[^\\s"']*\\d)[^\\s"',;]{6,})`, 'gi')

/** A long generated-looking run: 32+ token characters (no `/`, so a URL path stays) holding a lower case letter, an upper case letter and a digit. */
const LONG_RUN = /[A-Za-z0-9_+=-]{32,}/g
const MIXED = (s: string) => /[a-z]/.test(s) && /[A-Z]/.test(s) && /[0-9]/.test(s)

// eslint-disable-next-line no-control-regex
const ESCAPES = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-_]/g
// eslint-disable-next-line no-control-regex
const INVISIBLE = /[\u0000-\u0008\u000b-\u001f\u007f­​-‏⁠-⁤﻿]/g

/** Masks each match of a token pattern, carried over the screen's hard wraps of a long line. */
function wrapped(text: string, pattern: RegExp, wrapAt: number, mask: () => string): string {
  let out = ''
  let from = 0
  pattern.lastIndex = 0
  for (let m = pattern.exec(text); m !== null; m = pattern.exec(text)) {
    let end = m.index + m[0].length
    for (;;) {
      const lineStart = text.lastIndexOf('\n', end - 1) + 1
      if (text[end] !== '\n' || end - lineStart < wrapAt) break
      CONTINUATION.lastIndex = end
      const next = CONTINUATION.exec(text)
      if (!next) break
      end += next[0].length
    }
    out += text.slice(from, m.index) + mask()
    from = end
    pattern.lastIndex = end
  }
  return out + text.slice(from)
}

/** Masks the known secret shapes in a preview text, then caps it. Pure. */
export function redactLive(input: string, opts: RedactOptions = {}): Redacted {
  const maxChars = Math.max(1, opts.maxChars ?? LIVE_PREVIEW_MAX)
  let n = 0
  const mask = (keep = '') => { n += 1; return keep + REDACTED }

  let text = input.normalize('NFKC').replace(/\r\n?/g, '\n').replace(ESCAPES, '').replace(INVISIBLE, '')
  text = text.replace(PEM_BEGIN, () => mask())
  if (/-----END [A-Z0-9 ]*PRIVATE KEY-----/.test(text)) text = text.replace(PEM_END_ONLY, () => mask())
  let longest = 0
  for (const line of text.split('\n')) longest = Math.max(longest, line.length)
  const wrapAt = opts.wrapCols !== undefined && opts.wrapCols > 1 ? opts.wrapCols - 1 : Math.max(WRAP_MIN_COLS, longest - 2)
  text = wrapped(text, PREFIXED, wrapAt, () => mask())
  text = text.replace(AWS_KEY_ID, () => mask())
  text = text.replace(BEARER, (_m, word: string, gap: string) => mask(word + gap))
  text = text.replace(ASSIGN_EQ, (m, name: string) => (m.slice(name.length).startsWith(REDACTED) ? m : mask(name)))
  text = text.replace(ASSIGN_COLON, (m, name: string) => (m.slice(name.length).startsWith(REDACTED) ? m : mask(name)))
  text = text.replace(LONG_RUN, (m) => (MIXED(m) ? mask() : m))

  let capped = false
  if (text.length > maxChars) {
    capped = true
    const tail = text.slice(text.length - maxChars)
    const nl = tail.indexOf('\n')
    // cut at a line start, so no partial first line (perhaps a token's tail) is kept; one huge line is cut as it is
    text = '…\n' + (nl >= 0 && nl < tail.length - 1 ? tail.slice(nl + 1) : tail)
  }
  return { text, redactions: n, capped }
}
