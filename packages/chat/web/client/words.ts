// Words in the browser: loaded as its own chunk (esbuild splitting), Wasm compiled under `'wasm-unsafe-eval'`
// (20 Nov row 2.15). If it cannot load, assistant prose falls back to preformatted textContent and the page goes on.
import { WORDS_OPTIONS } from '../src/client/words-options.ts'

type WordsHtml = typeof import('@pierre/words/html')

export interface ProseView {
  readonly el: HTMLElement
  update(text: string, incomplete: boolean): void
}

let loading: Promise<WordsHtml | null> | undefined
let loaded: WordsHtml | null = null
let failure: string | null = null

export function loadWords(): Promise<WordsHtml | null> {
  loading ??= import('@pierre/words/html').then(
    (m) => (loaded = m),
    (err: unknown) => {
      failure = err instanceof Error ? err.message : String(err)
      console.warn('chat: Words could not load; prose is shown as plain text:', failure)
      return null
    },
  )
  return loading
}

export function wordsFailure(): string | null {
  return failure
}

/** A prose block: Words' DOM renderer (formatted path, WORDS_OPTIONS only), or plain text when Words is missing. */
export function createProse(): ProseView {
  const el = document.createElement('div')
  el.className = 'prose'
  if (loaded) {
    const renderer = loaded.createDomRenderer(el, { ...WORDS_OPTIONS })
    renderer.connect()
    let last: string | null = null
    return {
      el,
      update(text, incomplete) {
        if (text === last) return
        last = text
        renderer.update(text, incomplete)
      },
    }
  }
  el.classList.add('plain')
  return {
    el,
    update(text) {
      el.textContent = text
    },
  }
}
