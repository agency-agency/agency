// Assistant prose to HTML through Words' formatted path, outside a DOM (Node tests, a future server render). The page
// itself uses createDomRenderer with the same WORDS_OPTIONS; the output of the two is the same (M2a §6, C2 rows).
import { createHtmlRenderer } from '@pierre/words/html'
import { WORDS_OPTIONS } from './words-options.ts'

export function renderMarkdownHtml(text: string): string {
  const renderer = createHtmlRenderer({ ...WORDS_OPTIONS })
  try {
    return renderer.render(text, false).html
  } finally {
    renderer.dispose()
  }
}
