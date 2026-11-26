# Gaps found by the Words guard matrix (Y32)

1. **The formatted path keeps three schemes beyond http, https and mailto.** Cases: `words-guard.spec.ts`, "a ftp: /
   tel: / xmpp: link or image target is dropped" (three `it.fails` cases).
   - Measured on `@pierre/words` 0.3.0 with the page's `WORDS_OPTIONS`. Over 50 schemes, `[x](<scheme>:foo)` and
     `![y](<scheme>://h/i.png)` keep their target only for `http`, `https`, `mailto`, `ftp`, `tel` and `xmpp`, in any
     letter case.
   - Measured: `href="ftp:x.example/f" on <a>: scheme ftp:` and `src="tel://x.example/i.png" on <img>: scheme tel:`.
   - None of the three runs script. A click hands the URL to the operating system's handler (a dialer, an FTP or
     XMPP client), and `img-src 'self' data:` already blocks the image fetch.
   - The plan asks for http, https and mailto only. If that rule stands, the page can drop these links after Words
     renders, in `client/words.ts`. That is C14's `src`, or a Words option if one exists. If the rule is relaxed, move
     the three schemes into `ALLOWED_SCHEMES` in `html-scan.ts` and delete the cases.

Everything else holds against `main` at `68bc159`:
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
