// The guard matrix is only as good as its reader. These cases feed ./html-scan.ts hand-written unsafe HTML (what a
// broken sanitiser would emit) and require a violation for each, so the matrix cannot pass by reading nothing.
import { describe, expect, it } from 'vitest'
import { decodeEntities, scan, urlProblem, violations } from './html-scan.ts'

describe('html-scan flags what the page must never get', () => {
  it.each([
    ['<p>x</p><script>alert(1)</script>', 'element <script>'],
    ['<IFRAME src="https://ok"></IFRAME>', 'element <iframe>'],
    ['<p><style>p{}</style></p>', 'element <style>'],
    ['<link rel=stylesheet href=https://x>', 'element <link>'],
    ['<meta http-equiv=refresh content=0>', 'element <meta>'],
    ['<form><input></form>', 'element <form>'],
    ['<object data=x></object><embed src=x>', 'element <object>'],
    ['<svg><circle/></svg>', 'element <svg>'],
    ['<img src=x onerror=alert(1)>', 'attribute onerror'],
    ['<b ONCLICK="x">b</b>', 'attribute onclick'],
    ["<b onmouseover='x'>b</b>", 'attribute onmouseover'],
    ['<p style="color:red">x</p>', 'attribute style'],
    ['<a href="javascript:alert(1)">a</a>', 'scheme javascript:'],
    ['<a href="&#106;avascript:alert(1)">a</a>', 'scheme javascript:'],
    ['<a href="java&#x09;script:alert(1)">a</a>', 'scheme javascript:'],
    ['<a href=" JAVASCRIPT:alert(1)">a</a>', 'scheme JAVASCRIPT:'],
    ['<a href="javascript&colon;alert(1)">a</a>', 'scheme javascript:'],
    ['<img src="data:image/svg+xml,x">', 'scheme data:'],
    ['<a href="//evil.example">a</a>', 'protocol-relative'],
    ['<a href="\\\\evil.example">a</a>', 'protocol-relative'],
    ['<img srcset="https://ok 1x, javascript:x 2x">', 'scheme javascript:'],
    ['<p>a <b <i>x</i></p>', 'stray markup'],
    ['<p>x</p><!-- c -->', 'stray markup'],
  ])('%s is flagged (%s)', (html, want) => {
    const found = violations(html)
    expect(found.some((v) => v.includes(want)), found.join('; ')).toBe(true)
  })

  it('passes what Words emits for safe Markdown: data-* attributes, boolean attributes, escaped text', () => {
    const html = '<p data-markdown="p">a &lt;script&gt; b <a data-markdown="a" href="#w-fn-1" id="w-fnref-1" data-footnote-ref>1</a> <input data-markdown="input" disabled="" type="checkbox" readonly=""></p>'
    expect(violations(html)).toEqual([])
    expect(scan(html).tags.map((t) => t.name)).toEqual(['p', 'a', 'a', 'input', 'p'])
  })

  it('decodes one level of character references and refuses only unsafe URLs', () => {
    expect(decodeEntities('&#106;&#x61;&colon;&amp;lt;')).toBe('ja:&lt;')
    expect(urlProblem('https://ok.example')).toBeNull()
    expect(urlProblem('MAILTO:me@example.com')).toBeNull()
    expect(urlProblem('#top')).toBeNull()
    expect(urlProblem('/x/y?z=1')).toBeNull()
    expect(urlProblem('%5Cevil.example/p')).toBeNull()
    expect(urlProblem('\u0001javascript:x')).toBe('scheme javascript:')
    expect(urlProblem('tel:+1')).toBe('scheme tel:')
  })
})
