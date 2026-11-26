// The one set of Words options the page renders assistant prose with, shared by the browser (createDomRenderer) and the
// Node guard tests (createHtmlRenderer): the formatted path's defaults (D-195, 20 Nov rows 2.13-2.15), plus a URL rule.
// - Never core renderToHtml and never an `allowedHtml`: raw HTML is dropped, and URL schemes are checked here and by
//   Words' own default check, which runs after `urlTransform` on whatever it returns.
// - `urlTransform` keeps http, https and mailto targets only. Words alone also keeps ftp:, tel: and xmpp: (measured on
//   0.3.0, YT guards gap 1); a dropped link keeps its text and loses its href, a dropped image goes.
// - No math and no highlighter: both style through inline `style` attributes, which the page's `style-src 'self'`
//   blocks (20 Nov row 2.19). Table alignment is lost for the same reason; a debug page accepts that.
// This file imports no value from Words, so the page's main chunk stays free of it (Words loads as its own chunk).
import type { HtmlOptions } from '@pierre/words/html'

/** The URL schemes a link or image in assistant prose may keep. */
export const PROSE_SCHEMES: ReadonlySet<string> = new Set(['http', 'https', 'mailto'])

/**
 * A link's or image's target as the page keeps it: unchanged when it has no scheme (a relative path, `#`, `?`) or one of
 * PROSE_SCHEMES, else null (dropped). The scheme is read as Words and browsers read it: C0, space and C1 dropped
 * first, then the text before the first `:` that comes before any `/`, `?` or `#`.
 */
export function proseUrl(url: string): string | null {
  const normalized = url.replace(/[\u0000- \u007f-\u009f]/g, '')
  const scheme = /^([^:/?#]*):/.exec(normalized)
  return !scheme || PROSE_SCHEMES.has(scheme[1]!.toLowerCase()) ? url : null
}

export const WORDS_OPTIONS: Readonly<HtmlOptions> = Object.freeze({ idPrefix: 'w-', urlTransform: proseUrl })
