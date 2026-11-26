# Gaps found by the Words guard matrix (Y32)

No open gaps. Row 1 (the formatted path kept `ftp:`, `tel:` and `xmpp:` targets beside http, https and mailto) was
fixed by G5 on 26 Nov 2026: `WORDS_OPTIONS.urlTransform` (`src/client/words-options.ts`) keeps http, https and mailto
only, for both renderers; `words-guard.spec.ts` "schemes outside http, https and mailto" holds it.

Everything holds (rows below as Y32 measured them at `68bc159`):
- 93 hostile inputs, one at a time, plus the whole corpus as one message, joined by blank lines and by spaces;
- a 200 KB plain line and a 200 KB hostile line;
- 10 000 quote levels, 50 000 brackets, 2 000 list levels, 100 000 `<`;
- plain Markdown, which keeps 27 element kinds;
- the source guards: no raw HTML sink, Words only through `@pierre/words/html`, both renderers on `{ ...WORDS_OPTIONS }`.

Not covered:
- The browser path. `createDomRenderer` in `client/words.ts` is held to the same options by a source guard, not by
  rendering in a DOM. 20 Nov row 2.14 and the C8/C11 screenshots are the only browser evidence.
- The source guards read code with a small tokenizer that does not understand regex literals. A sink hidden behind
  a regex literal holding a quote could be missed (a false negative, never a false failure).
