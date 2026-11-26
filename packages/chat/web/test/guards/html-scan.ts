// A strict reader of the HTML Words serialises, for the guard matrix (Y32). It does not repair anything: every `<` in
// the output must start a well-formed start or end tag, or it is reported as stray markup. Each tag's attributes are
// checked against the page's rules: no forbidden element, no event-handler or style attribute, and every URL-bearing
// attribute either relative (not protocol-relative) or with a scheme on the allow-list.

export interface Attr {
  name: string
  value: string | null
}

export interface Tag {
  name: string
  close: boolean
  attrs: Attr[]
  at: number
}

const OPEN = /<([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^\s"'<>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*\/?>/y
const CLOSE = /<\/([a-zA-Z][a-zA-Z0-9-]*)\s*>/y
const ATTR = /\s+([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g

/** The tags of `html`, and the offsets of every `<` that does not start a well-formed tag. */
export function scan(html: string): { tags: Tag[]; stray: number[] } {
  const tags: Tag[] = []
  const stray: number[] = []
  let i = html.indexOf('<')
  while (i !== -1) {
    OPEN.lastIndex = i
    CLOSE.lastIndex = i
    const open = OPEN.exec(html)
    const close = open ? null : CLOSE.exec(html)
    if (open) {
      const attrs: Attr[] = [...open[2]!.matchAll(ATTR)].map((m) => ({ name: m[1]!.toLowerCase(), value: m[2] ?? m[3] ?? m[4] ?? null }))
      tags.push({ name: open[1]!.toLowerCase(), close: false, attrs, at: i })
      i = html.indexOf('<', i + open[0].length)
    } else if (close) {
      tags.push({ name: close[1]!.toLowerCase(), close: true, attrs: [], at: i })
      i = html.indexOf('<', i + close[0].length)
    } else {
      stray.push(i)
      i = html.indexOf('<', i + 1)
    }
  }
  return { tags, stray }
}

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", colon: ':', tab: '\t', newline: '\n', nbsp: ' ', sol: '/', bsol: '\\', lpar: '(', rpar: ')', semi: ';', period: '.', comma: ',', num: '#', excl: '!', equals: '=' }

/** One level of HTML character references, as a browser decodes an attribute value. */
export function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);?/gi, (whole, ref: string) => {
    if (ref[0] === '#') {
      const code = ref[1] === 'x' || ref[1] === 'X' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '�'
    }
    return NAMED[ref.toLowerCase()] ?? whole
  })
}

/** Elements that must never come out of the formatted path, whatever the input. */
export const FORBIDDEN_ELEMENTS = new Set([
  'script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'style', 'link', 'meta', 'base', 'form',
  'svg', 'math', 'template', 'noscript', 'portal', 'xmp', 'plaintext', 'listing',
])

/** Attributes that must never come out, besides every `on*`. */
export const FORBIDDEN_ATTRS = new Set(['style', 'srcdoc', 'formaction', 'action', 'xlink:href', 'background', 'dynsrc', 'lowsrc'])

/** Attributes that hold a URL a browser follows or fetches. */
export const URL_ATTRS = new Set(['href', 'src', 'srcset', 'poster', 'cite', 'data', 'ping', 'action', 'formaction', 'xlink:href', 'background'])

export const ALLOWED_SCHEMES = new Set(['http', 'https', 'mailto'])

/** What a browser does to a URL attribute before it reads the scheme: strip C0 and space at the ends, drop tab and newlines. */
export function normalizeUrl(value: string): string {
  return decodeEntities(value).replace(/^[\u0000- ]+|[\u0000- ]+$/g, '').replace(/[\t\n\r]/g, '')
}

/** Why one URL value is refused, or null when it is fine. */
export function urlProblem(value: string): string | null {
  const url = normalizeUrl(value)
  const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(url)
  if (scheme) return ALLOWED_SCHEMES.has(scheme[1]!.toLowerCase()) ? null : `scheme ${scheme[1]}:`
  if (/^[/\\]{2}/.test(url)) return 'protocol-relative URL'
  return null
}

/** Every rule the page's prose must keep; an empty list means the output is safe. */
export function violations(html: string): string[] {
  const out: string[] = []
  const { tags, stray } = scan(html)
  for (const at of stray) out.push(`stray markup at ${at}: ${JSON.stringify(html.slice(at, at + 40))}`)
  if (/<!--|<!\[CDATA\[|<\?/.test(html)) out.push('comment, CDATA or processing instruction')
  for (const tag of tags) {
    if (FORBIDDEN_ELEMENTS.has(tag.name)) out.push(`element <${tag.close ? '/' : ''}${tag.name}>`)
    for (const a of tag.attrs) {
      if (a.name.startsWith('on')) out.push(`attribute ${a.name} on <${tag.name}>`)
      if (FORBIDDEN_ATTRS.has(a.name)) out.push(`attribute ${a.name} on <${tag.name}>`)
      if (URL_ATTRS.has(a.name) && a.value !== null) {
        const values = a.name === 'srcset' ? a.value.split(',').map((c) => c.trim().split(/\s+/)[0] ?? '') : [a.value]
        for (const v of values) {
          const why = urlProblem(v)
          if (why) out.push(`${a.name}=${JSON.stringify(a.value)} on <${tag.name}>: ${why}`)
        }
      }
    }
  }
  return out
}

/** The element names present, for the cases that check plain Markdown still renders. */
export function elementNames(html: string): Set<string> {
  return new Set(scan(html).tags.filter((t) => !t.close).map((t) => t.name))
}
