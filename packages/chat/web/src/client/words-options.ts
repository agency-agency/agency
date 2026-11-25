// The one set of Words options the page renders assistant prose with, shared by the browser (createDomRenderer) and the
// Node guard tests (createHtmlRenderer): the formatted path's defaults (D-195, 20 Nov rows 2.13-2.15).
// - Never core renderToHtml and never an `allowedHtml`: raw HTML is dropped and URL schemes are checked only here.
// - No math and no highlighter: both style through inline `style` attributes, which the page's `style-src 'self'`
//   blocks (20 Nov row 2.19). Table alignment is lost for the same reason; a debug page accepts that.
import type { HtmlOptions } from '@pierre/words/html'

export const WORDS_OPTIONS: Readonly<HtmlOptions> = Object.freeze({ idPrefix: 'w-' })
