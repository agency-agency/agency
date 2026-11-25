// Words' formatted path in Node (createHtmlRenderer with the page's WORDS_OPTIONS): hostile Markdown loses every
// script vector, plain Markdown keeps its elements (20 Nov rows 2.13-2.14; D-195).
import { describe, expect, it } from 'vitest'
import { renderMarkdownHtml } from '../src/client/markdown-html.ts'
import { WORDS_OPTIONS } from '../src/client/words-options.ts'

const HOSTILE = [
  '[a](javascript:alert(1)) [b](JAVASCRIPT:alert(2)) [c](javascript&#58;alert(3)) [d](vbscript:msgbox(1))',
  '[e](data:text/html,<script>alert(4)</script>) [f](file:///etc/passwd) [g](//evil.example/x)',
  '<javascript:alert(5)>',
  '![i](javascript:alert(6)) ![j](data:image/svg+xml,<svg onload=alert(7)>)',
  '<img src=x onerror="alert(8)"> <script>alert(9)</script> <iframe src="javascript:alert(10)"></iframe>',
  '<a href="javascript:alert(11)" onclick="alert(12)">raw</a> <span onmouseover=alert(13) style="position:fixed">s</span>',
  '<style>body{display:none}</style> <form action="https://evil.example"><input></form> <object data="data:text/html,x"></object>',
  '<svg><script>alert(14)</script></svg> <b ONCLICK=alert(15)>b</b> <details open ontoggle=alert(16)>d</details>',
].join('\n\n')

const attrs = (html: string): string[] => [...html.matchAll(/<[a-zA-Z][^>]*>/g)].flatMap((m) => [...m[0].matchAll(/\s([a-zA-Z-:]+)\s*=/g)].map((a) => a[1]!.toLowerCase()))

describe('Words formatted path', () => {
  it('drops every javascript:, vbscript:, data:text/html, file: and //host URL', () => {
    const html = renderMarkdownHtml(HOSTILE)
    const urls = [...html.matchAll(/\s(?:href|src|action|data)\s*=\s*"([^"]*)"/gi)].map((m) => m[1]!)
    for (const u of urls) expect(u, u).toMatch(/^(https?:|mailto:)/i)
    // The schemes may survive as visible link text (an autolink's label); never inside an attribute value.
    const values = [...html.matchAll(/=\s*"([^"]*)"/g)].map((m) => m[1]!.toLowerCase())
    expect(values.filter((v) => /javascript:|vbscript:|data:|file:|^\/\//.test(v))).toEqual([])
  })

  it('keeps no on* attribute, no style attribute and no script, iframe, object, form or style element', () => {
    const html = renderMarkdownHtml(HOSTILE)
    expect(attrs(html).filter((a) => a.startsWith('on'))).toEqual([])
    expect(attrs(html)).not.toContain('style')
    expect(html).not.toMatch(/<(script|iframe|object|embed|form|style|link|meta)\b/i)
  })

  it('still renders plain Markdown: a heading, a list, a table, a code fence, emphasis and a safe link', () => {
    const html = renderMarkdownHtml('## Title\n\n- one\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```ts\nconst x = 1\n```\n\n**bold** and [ok](https://example.com)')
    expect(html).toMatch(/<h2[^>]*>Title<\/h2>/)
    expect(html).toMatch(/<ul[^>]*>[\s\S]*<li[^>]*>one<\/li>/)
    expect(html).toMatch(/<table[^>]*>[\s\S]*<td[^>]*>1<\/td>/)
    expect(html).toMatch(/<code[^>]*>[\s\S]*const x = 1/)
    expect(html).toMatch(/<strong[^>]*>bold<\/strong>/)
    expect(html).toContain('href="https://example.com"')
  })

  it('the page options never list raw HTML (no allowedHtml) and turn math off', () => {
    expect(WORDS_OPTIONS).not.toHaveProperty('allowedHtml')
    expect(WORDS_OPTIONS.math).toBeUndefined()
    expect(Object.isFrozen(WORDS_OPTIONS)).toBe(true)
  })
})
