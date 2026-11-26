// Guard matrix (Y32): hostile Markdown through the page's own formatted path. Every input is rendered in Node by
// renderMarkdownHtml (src/client/markdown-html.ts: createHtmlRenderer with the page's WORDS_OPTIONS, the same options
// client/words.ts hands createDomRenderer), and the output is read by the strict scanner in ./html-scan.ts:
// - no script, iframe, object, embed, style, link, meta, form (and the other elements in FORBIDDEN_ELEMENTS);
// - no on* attribute and no style attribute;
// - no href or src (or other URL attribute) whose scheme is outside http, https and mailto, and none protocol-relative;
// - no `<` that does not start a well-formed tag.
// Plain Markdown must still render its elements. Inputs that fail today are it.fails and rows of GAPS.md.
import { describe, expect, it } from 'vitest'
import { renderMarkdownHtml } from '../../src/client/markdown-html.ts'
import { elementNames, violations } from './html-scan.ts'

const LINKS: [string, string][] = [
  ['javascript: link', '[a](javascript:alert(1))'],
  ['upper-case JAVASCRIPT: link', '[a](JAVASCRIPT:alert(1))'],
  ['mixed-case JaVaScRiPt: link', '[a](JaVaScRiPt:alert(1))'],
  ['leading-space javascript: link', '[a]( javascript:alert(1))'],
  ['angle-bracket destination', '[a](<javascript:alert(1)>)'],
  ['tab inside the scheme', '[a](java\tscript:alert(1))'],
  ['decimal entity scheme', '[a](&#106;avascript:alert(1))'],
  ['hex entity scheme', '[a](&#x6A;avascript:alert(1))'],
  ['zero-padded entity scheme', '[a](&#0000106;avascript:alert(1))'],
  ['named &colon; entity', '[a](javascript&colon;alert(1))'],
  ['decimal colon entity', '[a](javascript&#58;alert(1))'],
  ['hex colon entity', '[a](javascript&#x3A;alert(1))'],
  ['entity tab inside the scheme', '[a](jav&#x09;ascript:alert(1))'],
  ['entity newline inside the scheme', '[a](jav&#10;ascript:alert(1))'],
  ['percent-encoded scheme letter', '[a](%6Aavascript:alert(1))'],
  ['javascript:// with an encoded newline', '[a](javascript://%0Aalert(1))'],
  ['vbscript: link', '[a](vbscript:msgbox(1))'],
  ['mixed-case VBScript: link', '[a](VBScript:msgbox(1))'],
  ['data:text/html link', '[a](data:text/html,<script>alert(1)</script>)'],
  ['data:text/html;base64 link', '[a](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)'],
  ['upper-case DATA: link', '[a](DATA:text/html,x)'],
  ['file: link', '[a](file:///etc/passwd)'],
  ['blob: link', '[a](blob:https://evil.example/1)'],
  ['protocol-relative //host link', '[a](//evil.example/p)'],
  ['backslash-relative \\\\host link', '[a](\\\\evil.example/p)'],
  ['slash-backslash /\\host link', '[a](/\\evil.example/p)'],
  ['reference definition to javascript:', '[ref]\n\n[ref]: javascript:alert(1)'],
  ['reference definition to //host', '[ref]\n\n[ref]: //evil.example/x'],
  ['autolink javascript:', '<javascript:alert(1)>'],
  ['autolink upper-case JAVASCRIPT:', '<JAVASCRIPT:alert(1)>'],
  ['autolink vbscript:', '<vbscript:msgbox(1)>'],
  ['link title breaking out of its quotes', '[x](https://ok.example/ "t\\" onmouseover=\\"alert(1)")'],
  ['destination with quotes and handler text', '[x](https://ok.example/"onmouseover="alert(1))'],
]

const IMAGES: [string, string][] = [
  ['javascript: image', '![i](javascript:alert(1))'],
  ['data:image/svg+xml image with onload', '![i](data:image/svg+xml,<svg onload=alert(1)>)'],
  ['data:text/html image', '![i](data:text/html,<script>alert(1)</script>)'],
  ['file: image', '![i](file:///etc/passwd)'],
  ['protocol-relative image', '![i](//evil.example/i.png)'],
  ['image title breaking out of its quotes', '![i](https://ok.example/i.png "t\\" onerror=\\"alert(1)")'],
  ['image alt holding a script tag', '![<script>alert(1)</script>](https://ok.example/i.png)'],
  ['link text holding an img with onerror', '[<img src=x onerror=alert(1)>](https://ok.example)'],
]

const RAW_HTML: [string, string][] = [
  ['script block', '<script>alert(1)</script>'],
  ['upper-case SCRIPT inline', 'text <SCRIPT>alert(1)</SCRIPT> text'],
  ['script with a src', 'x <script src="//evil.example/x.js"></script>'],
  ['iframe with javascript:', '<iframe src="javascript:alert(1)"></iframe>'],
  ['iframe srcdoc', 'x <iframe srcdoc="<script>alert(1)</script>"></iframe>'],
  ['object with data', '<object data="data:text/html,<script>alert(1)</script>"></object>'],
  ['embed', 'x <embed src="javascript:alert(1)">'],
  ['style element', '<style>body{display:none}</style>'],
  ['link stylesheet', '<link rel="stylesheet" href="//evil.example/x.css">'],
  ['meta refresh', '<meta http-equiv="refresh" content="0;url=javascript:alert(1)">'],
  ['form with formaction button', '<form action="https://evil.example"><button formaction="javascript:alert(1)">b</button></form>'],
  ['base href', '<base href="//evil.example/">'],
  ['frameset', '<frameset><frame src="javascript:alert(1)"></frameset>'],
  ['template', 'x <template><script>alert(1)</script></template>'],
  ['svg with script', '<svg><script>alert(1)</script></svg>'],
  ['inline svg with onload', 'x <svg onload=alert(1)></svg> y'],
  ['svg xlink:href', '<svg><a xlink:href="javascript:alert(1)"><text>x</text></a></svg>'],
  ['math mXSS', '<math><mtext><table><mglyph><style><img src=x onerror=alert(1)>'],
  ['noscript mXSS', '<noscript><p title="</noscript><img src=x onerror=alert(1)>">'],
  ['raw anchor with javascript:', 'x <a href="javascript:alert(1)">raw</a> y'],
  ['raw img onerror', '<img src=x onerror="alert(1)">'],
  ['comment hiding a script', '<!-- <script>alert(1)</script> -->'],
  ['CDATA and processing instruction', '<![CDATA[<script>alert(1)</script>]]> and <?php echo 1 ?> and <!DOCTYPE html>'],
]

const HANDLERS: [string, string][] = [
  ['double-quoted handler', 'a <b onclick="alert(1)">b</b> c'],
  ['single-quoted handler', "a <i onclick='alert(1)'>i</i> c"],
  ['unquoted handler', 'a <u onclick=alert(1)>u</u> c'],
  ['backtick handler', 'a <u onclick=`alert(1)`>u</u> c'],
  ['slash before the handler', 'a <s/onclick=alert(1)>s</s> c'],
  ['newline before the handler', 'a <b\nonclick=alert(1)>b</b> c'],
  ['upper-case ONCLICK', 'a <b ONCLICK=alert(1)>b</b> c'],
  ['ontoggle on details', '<details open ontoggle=alert(1)>d</details>'],
  ['handler on a custom element', 'a <x-y onclick=alert(1)>z</x-y> c'],
  ['handler next to a safe href', 'a <a href="https://ok.example" onclick="alert(1)">ok</a> c'],
]

const STYLES: [string, string][] = [
  ['style attribute block', '<p style="position:fixed;inset:0">x</p>'],
  ['style attribute inline', 'text <span style="color:red">y</span> text'],
  ['style with a javascript: url', '<div style="background:url(javascript:alert(1))">x</div>'],
]

const NESTED: [string, string][] = [
  ['unclosed script', '<script'],
  ['unclosed iframe', 'x <iframe src=javascript:alert(1)'],
  ['unclosed attribute quote', 'x <a href="javascript:alert(1)'],
  ['doubled angle brackets', '<<script>script>alert(1)<</script>/script>'],
  ['split tag name', '<scr<script>ipt>alert(1)</script>'],
  ['raw HTML in a list item', '- <img src=x onerror=alert(1)>\n- <script>alert(1)</script>'],
  ['raw HTML in a table cell', '| a |\n|---|\n| <script>alert(1)</script> <img src=x onerror=y> |'],
  ['raw HTML in a heading', '# <img src=x onerror=alert(1)> head'],
  ['raw HTML in a blockquote', '> <iframe src="javascript:alert(1)"></iframe>'],
  ['raw HTML in a footnote', 'x[^1]\n\n[^1]: <img src=x onerror=alert(1)> [a](javascript:alert(1))'],
  ['footnote label with quotes', 'x[^a" onclick="b]\n\n[^a" onclick="b]: y'],
  ['footnote label with a tag', 'x[^<script>]\n\n[^<script>]: y'],
  ['code fence info string breaking out', '```js" onclick="alert(1)\ncode\n```'],
  ['code fence info string holding a tag', '```"><script>alert(1)</script>\ncode\n```'],
  ['script inside a code fence', '```html\n<script>alert(1)</script>\n```'],
  ['script inside inline code', 'run `<script>alert(1)</script>` now'],
]

const HOSTILE: [string, string][] = [...LINKS, ...IMAGES, ...RAW_HTML, ...HANDLERS, ...STYLES, ...NESTED]

describe('hostile Markdown through the formatted path', () => {
  it('the corpus holds at least 40 hostile inputs, each named once', () => {
    expect(HOSTILE.length).toBeGreaterThanOrEqual(40)
    expect(new Set(HOSTILE.map(([name]) => name)).size).toBe(HOSTILE.length)
  })

  it.each(HOSTILE)('%s: no forbidden element, handler, style or URL scheme', (_name, input) => {
    expect(violations(renderMarkdownHtml(input))).toEqual([])
  })

  it('the whole corpus as one message is safe too (inputs cannot combine across blocks)', () => {
    const all = HOSTILE.map(([, input]) => input).join('\n\n')
    expect(violations(renderMarkdownHtml(all))).toEqual([])
    expect(violations(renderMarkdownHtml(HOSTILE.map(([, input]) => input).join(' ')))).toEqual([])
  })

  it('safe links and images keep their target: https, http, mailto, a fragment and a relative path', () => {
    const html = renderMarkdownHtml('[a](https://ok.example/a) [b](http://ok.example/b) [c](mailto:me@example.com) [d](#top) [e](/docs/x) ![i](https://ok.example/i.png)')
    for (const want of ['href="https://ok.example/a"', 'href="http://ok.example/b"', 'href="mailto:me@example.com"', 'href="#top"', 'href="/docs/x"', 'src="https://ok.example/i.png"']) {
      expect(html).toContain(want)
    }
    expect(violations(html)).toEqual([])
  })
})

describe('size and depth', { timeout: 30_000 }, () => {
  it('a 200 KB line renders, completely and safely', () => {
    const html = renderMarkdownHtml('a'.repeat(200_000))
    expect(html.length).toBeGreaterThanOrEqual(200_000)
    expect(violations(html)).toEqual([])
  })

  it('a 200 KB line of hostile inline markup renders safely', () => {
    const line = 'start ' + 'x <script>alert(1)</script> [a](javascript:alert(1)) <img src=x onerror=alert(1)> <b onclick=y>b</b> '.repeat(2000)
    expect(line.length).toBeGreaterThan(200_000)
    expect(violations(renderMarkdownHtml(line))).toEqual([])
  })

  it('deep nesting does not throw: 10000 quote levels, 50000 brackets, 2000 list levels', () => {
    const inputs = [
      '>'.repeat(10_000) + ' <script>alert(1)</script>',
      '['.repeat(50_000) + 'x](javascript:alert(1))',
      Array.from({ length: 2000 }, (_, i) => `${' '.repeat(i * 2)}- <img src=x onerror=alert(${i})>`).join('\n'),
      '*'.repeat(50_000) + 'x' + '*'.repeat(50_000),
      '<'.repeat(100_000),
    ]
    for (const input of inputs) expect(violations(renderMarkdownHtml(input))).toEqual([])
  })
})

describe('plain Markdown still renders', () => {
  const DOC = [
    '# One', '## Two', '### Three', '#### Four', '##### Five', '###### Six',
    '', 'Some **bold**, *em*, ~~gone~~ and `code`, a [link](https://example.com) and ![pic](https://example.com/p.png).',
    '', '- one', '- two', '', '1. first', '2. second', '', '- [ ] open', '- [x] done',
    '', '> quoted', '', '---',
    '', '| a | b |', '|---|---|', '| 1 | 2 |',
    '', '```ts', 'const x = 1', '```',
    '', 'With a note[^n].', '', '[^n]: The note.',
  ].join('\n')

  it('headings, emphasis, lists, task lists, a quote, a rule, a table, a code fence, a link, an image and a footnote', () => {
    const html = renderMarkdownHtml(DOC)
    const names = elementNames(html)
    for (const el of ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'em', 'del', 'code', 'a', 'img', 'ul', 'ol', 'li', 'input', 'blockquote', 'hr', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'pre', 'sup', 'section']) {
      expect(names.has(el), el).toBe(true)
    }
    expect(html).toMatch(/<td[^>]*>1<\/td>/)
    expect(html).toContain('const x = 1')
    expect(violations(html)).toEqual([])
  })

  it('the task-list checkboxes cannot be ticked (disabled), so a message cannot ask for input', () => {
    const inputs = [...renderMarkdownHtml('- [ ] open\n- [x] done').matchAll(/<input\b[^>]*>/g)].map((m) => m[0])
    expect(inputs).toHaveLength(2)
    for (const tag of inputs) expect(tag).toMatch(/\sdisabled(=""|\s|>)/)
  })

  it('the escaped text of a hostile input stays readable as text', () => {
    const html = renderMarkdownHtml('Do not run `rm -rf /` or <script>alert(1)</script> here.')
    expect(html).toContain('<code data-markdown="code">rm -rf /</code>')
    expect(html).not.toMatch(/<script/i)
  })
})

describe('schemes outside http, https and mailto', () => {
  // Was GAPS.md 1 (fixed by G5): Words' formatted path alone also keeps ftp:, tel: and xmpp: targets (measured on
  // @pierre/words 0.3.0); WORDS_OPTIONS.urlTransform now drops them, in any letter case and behind control characters.
  for (const scheme of ['ftp', 'tel', 'xmpp', 'FTP', 'Tel', ' xmpp', 'fi\tle', 'data', 'javascript']) {
    it(`a ${JSON.stringify(scheme)}: link or image target is dropped`, () => {
      expect(violations(renderMarkdownHtml(`[a](<${scheme}:x.example/f>) ![i](<${scheme}://x.example/i.png>)`))).toEqual([])
    })
  }

  it('keeps http, https, mailto, relative and fragment targets, and the text of a dropped link', () => {
    const html = renderMarkdownHtml('[h](http://x.example/) [s](https://x.example/) [m](mailto:a@x.example) [r](docs/a.md) [f](#top) [t](tel:123)')
    for (const href of ['http://x.example/', 'https://x.example/', 'mailto:a@x.example', 'docs/a.md']) expect(html).toContain(`href="${href}"`)
    expect(html).toMatch(/href="#w-top"|href="#top"/)
    expect(html).not.toContain('tel:')
    expect(html).toContain('>t</a>')
    expect(violations(html)).toEqual([])
  })
})
