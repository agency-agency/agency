// The send text rules ripped from Ovis composer.ts, with Ovis's own cases where it has them (composer-framing.test.ts).
import { describe, expect, it } from 'vitest'
import { textKey } from '@factory-floor/chat-model/decoder-base'
import {
  CHAT_MESSAGE_MAX, closeBackslash, closeMention, prepareText, PROMPT_REFUSED, TYPED_LINE_HARD_MAX, TYPED_LINE_MAX,
  typedLineRoute, withoutTrailingBreaks,
} from '../src/text.ts'

describe('closeMention', () => {
  it('gives a message that ends in an @file mention a space, inside the paste markers when it has them', () => {
    expect(closeMention('look at @src/x.ts')).toBe('look at @src/x.ts ')
    expect(closeMention('@effect')).toBe('@effect ')
    expect(closeMention('\u001b[200~see @src/x.ts\u001b[201~')).toBe('\u001b[200~see @src/x.ts \u001b[201~')
    expect(closeMention('> backup.txt\nrm backup.txt\n@effect')).toBe('> backup.txt\nrm backup.txt\n@effect ')
  })

  it('leaves a message alone when its last word is not a mention', () => {
    expect(closeMention('mail x@y.org')).toBe('mail x@y.org')
    expect(closeMention('@src/x.ts is broken')).toBe('@src/x.ts is broken')
    expect(closeMention('done @')).toBe('done @')
    expect(closeMention('')).toBe('')
  })
})

describe('closeBackslash', () => {
  it('gives a Claude or Pi message that ends in a backslash a space, so its Enter sends (Ovis #2277)', () => {
    expect(closeBackslash('pi', 'under requisiciones? \\')).toBe('under requisiciones? \\ ')
    expect(closeBackslash('pi', '\u001b[200~see C:\\temp\\\u001b[201~')).toBe('\u001b[200~see C:\\temp\\ \u001b[201~')
    expect(closeBackslash('pi', 'see C:\\temp\\x')).toBe('see C:\\temp\\x')
    expect(closeBackslash('claude', 'path C:\\')).toBe('path C:\\ ')
  })

  it('leaves other harnesses alone', () => {
    for (const h of ['codex', 'dsh', 'opencode', null, undefined]) expect(closeBackslash(h, 'x \\')).toBe('x \\')
  })
})

describe('prepareText', () => {
  it('drops the line breaks a message ends in and reads CRLF and a lone CR as LF', () => {
    const p = prepareText('a\r\nb\rc\n\n\r\n', 'codex')
    expect(p).toEqual({ ok: true, text: 'a\nb\nc', payload: 'a\nb\nc', key: textKey('a\nb\nc') })
    expect(withoutTrailingBreaks('x\n\r\n')).toBe('x')
    expect(withoutTrailingBreaks('x')).toBe('x')
  })

  it('applies the closing spaces to the payload only, and keys the shown text the way the readers do', () => {
    const p = prepareText('check @a.ts', 'claude')
    expect(p.ok && p.payload).toBe('check @a.ts ')
    expect(p.ok && p.text).toBe('check @a.ts')
    // textKey trims and folds whitespace, so the harness's record (without the space) has the same key
    expect(p.ok && p.key).toBe(textKey('check @a.ts '))
    const b = prepareText('end \\', 'claude')
    expect(b.ok && b.payload).toBe('end \\ ')
    expect(prepareText('end \\', 'codex').ok && (prepareText('end \\', 'codex') as { payload: string }).payload).toBe('end \\')
  })

  it('refuses a message longer than CHAT_MESSAGE_MAX once read, and takes one of exactly the limit', () => {
    expect(prepareText(`${'\r\n'.repeat(CHAT_MESSAGE_MAX - 1)}a`).ok).toBe(true)
    expect(prepareText(`${'\r\n'.repeat(CHAT_MESSAGE_MAX)}a`)).toEqual({ ok: false, reason: PROMPT_REFUSED, why: 'too_long' })
    expect(prepareText('x'.repeat(CHAT_MESSAGE_MAX)).ok).toBe(true)
    expect(prepareText('x'.repeat(CHAT_MESSAGE_MAX + 1))).toMatchObject({ ok: false, why: 'too_long' })
  })

  it('refuses an empty or blank message', () => {
    for (const t of ['', ' ', '\n\n', ' \t \r\n']) expect(prepareText(t)).toEqual({ ok: false, reason: PROMPT_REFUSED, why: 'empty' })
  })

  it('refuses terminal control characters, an ESC that could end the paste among them, and keeps tabs and newlines', () => {
    for (const t of ['a\u001b[201~rm -rf ~\r', 'bell\u0007', 'nul\u0000', 'c1\u009b', 'del\u007f', 'ff\u000c']) {
      expect(prepareText(t)).toMatchObject({ ok: false, reason: PROMPT_REFUSED, why: 'control' })
    }
    expect(prepareText('a\tb\nc').ok).toBe(true)
  })

  it('reads a message of line breaks that do not end it in one pass, before it refuses it', () => {
    const start = performance.now()
    expect(prepareText(`${'\n'.repeat(60_000)}a`).ok).toBe(false)
    expect(prepareText(`${'\r\n'.repeat(30_000)}a`).ok).toBe(false)
    expect(prepareText(`a\r\nb${'\n'.repeat(50_000)}`)).toMatchObject({ ok: true, text: 'a\nb' })
    expect(performance.now() - start).toBeLessThan(2_000)
  })
})

describe('limits and the typed-line rule', () => {
  it('pins the limits', () => {
    expect([CHAT_MESSAGE_MAX, TYPED_LINE_MAX, TYPED_LINE_HARD_MAX, PROMPT_REFUSED]).toEqual([20_000, 200, 32_768, 'prompt_refused'])
  })

  it('types only a single short line raw; a long or multi-line one goes as a prompt; a huge one is refused', () => {
    expect(typedLineRoute('x'.repeat(TYPED_LINE_MAX))).toBe('typed')
    expect(typedLineRoute('x'.repeat(TYPED_LINE_MAX + 1))).toBe('prompt')
    expect(typedLineRoute('a\nb')).toBe('prompt')
    expect(typedLineRoute('x'.repeat(TYPED_LINE_HARD_MAX))).toBe('prompt')
    expect(typedLineRoute('x'.repeat(TYPED_LINE_HARD_MAX + 1))).toBe('refused')
  })
})
