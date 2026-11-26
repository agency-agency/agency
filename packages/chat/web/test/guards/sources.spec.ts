// Source guards (Y32): the rules that keep the formatted path the only way prose reaches the DOM, read from the code
// itself so a later edit cannot drop them quietly. Comments and string contents are blanked before matching, so a
// comment that names a forbidden call does not trip a rule.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { WORDS_OPTIONS } from '../../src/client/words-options.ts'

const PKG = fileURLToPath(new URL('../../', import.meta.url))

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return files(path)
    return /\.(ts|mts|mjs|js)$/.test(name) ? [path] : []
  })
}

/** The code with comments removed and every string literal's contents blanked (template text included). */
function codeOnly(src: string): string {
  let out = ''
  let i = 0
  while (i < src.length) {
    const c = src[i]!
    const two = src.slice(i, i + 2)
    if (two === '//') {
      while (i < src.length && src[i] !== '\n') i++
    } else if (two === '/*') {
      const end = src.indexOf('*/', i + 2)
      i = end === -1 ? src.length : end + 2
    } else if (c === '"' || c === "'" || c === '`') {
      out += c
      i++
      while (i < src.length && src[i] !== c) {
        if (src[i] === '\\') i++
        else if (c === '`' && src[i] === '$' && src[i + 1] === '{') {
          // keep the code inside ${...} (one level is enough here)
          const end = src.indexOf('}', i)
          if (end === -1) break
          out += src.slice(i, end + 1)
          i = end
        }
        i++
      }
      out += c
      i++
    } else {
      out += c
      i++
    }
  }
  return out
}

/** Module specifiers each file imports, read from the raw text (they are string literals). */
function imports(src: string): string[] {
  return [...src.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s+)['"]([^'"]+)['"]/gm)].map((m) => m[1]!)
}

const SINKS = /\.(innerHTML|outerHTML)\s*[+]?=|\binsertAdjacentHTML\s*\(|\bdocument\.write(ln)?\s*\(|\bcreateContextualFragment\s*\(|\bDOMParser\b|\bsrcdoc\b|\bnew\s+Function\s*\(|(^|[^.\w])eval\s*\(|\bsetTimeout\s*\(\s*['"`]/

const PAGE_CODE = [...files(join(PKG, 'client')), ...files(join(PKG, 'src'))]
const read = (path: string) => readFileSync(path, 'utf8')

describe('page source guards', () => {
  it('the guard sees a sink in code and ignores one named in a comment or a string', () => {
    for (const bad of ['el.innerHTML = x', 'el.outerHTML += y', 'n.insertAdjacentHTML("beforeend", s)', 'document.write(s)', 'new Function(s)', 'x = eval(s)', 'setTimeout("go()", 1)', 'const t = `${el.innerHTML = s}`']) {
      expect(SINKS.test(codeOnly(bad)), bad).toBe(true)
    }
    for (const fine of ['// el.innerHTML = x', '/* document.write(s) */', 'const s = "el.innerHTML = x"', "log('eval(s)')", 'el.textContent = s', 'x.evaluate(s)', 'const t = `a ${b} c`']) {
      expect(SINKS.test(codeOnly(fine)), fine).toBe(false)
    }
  })

  it('reads every file of the page: client/ and src/', () => {
    const names = PAGE_CODE.map((p) => relative(PKG, p))
    for (const must of ['client/main.ts', 'client/render.ts', 'client/words.ts', 'src/client/markdown-html.ts', 'src/server/handler.ts']) {
      expect(names).toContain(must)
    }
  })

  it('no file writes raw HTML into the DOM or evaluates text as code', () => {
    const hits = PAGE_CODE.filter((p) => SINKS.test(codeOnly(read(p)))).map((p) => relative(PKG, p))
    expect(hits).toEqual([])
  })

  it('Words is used only through @pierre/words/html, never its core renderToHtml, never with allowedHtml', () => {
    for (const path of PAGE_CODE) {
      const src = read(path)
      const words = imports(src).filter((s) => s.startsWith('@pierre/words'))
      for (const s of words) expect(s, relative(PKG, path)).toBe('@pierre/words/html')
      expect(codeOnly(src), relative(PKG, path)).not.toMatch(/\brenderToHtml\b|\ballowedHtml\b|\ballowHtml\b|\bdangerously/i)
    }
  })

  it('both Words renderers take exactly a copy of WORDS_OPTIONS, and nothing else creates one', () => {
    const calls: { file: string; args: string }[] = []
    for (const path of PAGE_CODE) {
      for (const m of codeOnly(read(path)).matchAll(/\bcreate(?:Dom|Html)Renderer\s*\(([^)]*)\)/g)) calls.push({ file: relative(PKG, path), args: m[1]!.trim() })
    }
    expect(calls.map((c) => c.file).sort()).toEqual(['client/words.ts', 'src/client/markdown-html.ts'])
    for (const c of calls) expect(c.args, c.file).toMatch(/^(?:\w+\s*,\s*)?\{\s*\.\.\.WORDS_OPTIONS\s*\}$/)
  })

  it('WORDS_OPTIONS stays frozen and turns on nothing that adds raw HTML or inline styles', () => {
    expect(Object.isFrozen(WORDS_OPTIONS)).toBe(true)
    const keys = Object.keys(WORDS_OPTIONS)
    for (const k of ['allowedHtml', 'allowHtml', 'html', 'sanitize', 'math', 'highlighter', 'highlight', 'theme']) expect(keys, k).not.toContain(k)
  })

  it('tool output, notices, prompts and approval bodies reach the DOM only as textContent in the render code', () => {
    const render = codeOnly(read(join(PKG, 'client/render.ts')))
    const main = codeOnly(read(join(PKG, 'client/main.ts')))
    expect(render).toMatch(/\.textContent\s*=/)
    for (const src of [render, main]) expect(src).not.toMatch(/\.(innerHTML|outerHTML)\b/)
  })
})
