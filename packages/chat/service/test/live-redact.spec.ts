// N3b: the live preview's redaction filter. Every token below is built at run time from pieces and random-looking
// filler, so no secret-shaped literal sits in the repository (a push scan would flag one); none is a real credential.
import { describe, expect, it } from 'vitest'

import { LIVE_PREVIEW_MAX, REDACTED, redactLive, type StickyLine } from '../src/live-redact.ts'

const fill = (n: number, seed = 7) => {
  const abc = 'aB3dE5fG7hJ9kL2mN4pQ6rS8tU0vW1xY'
  let s = ''
  for (let i = 0; i < n; i++) s += abc[(i * seed + 3) % abc.length]
  return s
}
const T = {
  anthropic: ['sk', 'ant', 'api03', fill(60) + '-' + fill(20, 5) + 'AA'].join('-'),
  ghp: 'ghp' + '_' + fill(36),
  pat: 'github' + '_pat_' + '11A' + fill(19) + '_' + fill(59, 11),
  aws: 'AK' + 'IA' + 'IOSFODNN7EXAMPL3',
  slack: 'xo' + 'xb-' + '1234567890-0987654321-' + fill(24),
  pemBegin: '-----BEGIN ' + 'OPENSSH PRIVATE KEY-----',
  pemEnd: '-----END ' + 'OPENSSH PRIVATE KEY-----',
}
const r = (text: string, maxChars?: number) => redactLive(text, maxChars === undefined ? {} : { maxChars })

describe('redactLive: the token shapes', () => {
  it.each([
    ['an Anthropic key', T.anthropic],
    ['a GitHub classic token', T.ghp],
    ['a GitHub fine-grained token', T.pat],
    ['an AWS access key id', T.aws],
    ['a Slack token', T.slack],
  ])('masks %s in prose and keeps the words around it', (_name, token) => {
    const got = r(`1. Here is the value ${token} for the deploy.\n2. Next line.`)
    expect(got.text).not.toContain(token)
    expect(got.text).not.toContain(token.slice(-12))
    expect(got.text).toBe(`1. Here is the value ${REDACTED} for the deploy.\n2. Next line.`)
    expect(got.redactions).toBe(1)
  })

  it('masks a PEM private key block whole, and one still being drawn (no END line yet) to the end', () => {
    const body = [fill(64), fill(64, 3), fill(20, 9)].join('\n')
    const whole = r(`Key:\n${T.pemBegin}\n${body}\n${T.pemEnd}\nDone.`)
    expect(whole.text).toBe(`Key:\n${REDACTED}\nDone.`)
    const streaming = r(`Key:\n${T.pemBegin}\n${fill(64)}\n${fill(30, 3)}`)
    expect(streaming.text).toBe(`Key:\n${REDACTED}`)
  })

  it('masks from the top when only the END line shows (the BEGIN line scrolled off the screen)', () => {
    const got = r(`${fill(64, 3)}\n${fill(20, 9)}\n${T.pemEnd}\nThat was the key.`)
    expect(got.text).toBe(`${REDACTED}\nThat was the key.`)
  })

  it('masks a bearer value and keeps the word', () => {
    const got = r(`curl -H "Authorization: Bearer ${fill(40)}" https://api.example.test/v1`)
    expect(got.text).toBe(`curl -H "Authorization: Bearer ${REDACTED}" https://api.example.test/v1`)
  })

  it('masks key=, secret=, token= and password= values in env, flag, JSON and YAML forms', () => {
    expect(r('export OPENAI_API_KEY=abc123def456').text).toBe(`export OPENAI_API_KEY=${REDACTED}`)
    expect(r('run --password=hunter2 now').text).toBe(`run --password=${REDACTED} now`)
    expect(r('"client_secret": "s3cr3t-value"').text).toBe(`"client_secret": ${REDACTED}`)
    expect(r("aws_secret_access_key = 'wJalrXUtnFEMI/K7MDENG'").text).toBe(`aws_secret_access_key = ${REDACTED}`)
    expect(r('db_password: Pa55word!').text).toBe(`db_password: ${REDACTED}`)
    expect(r('?token=9f8e7d6c&x=1').text).toBe(`?token=${REDACTED}&x=1`)
  })

  it('masks a long generated-looking run (mixed case and digits) of no known prefix', () => {
    const run = fill(40)
    expect(r(`the value is ${run} here`).text).toBe(`the value is ${REDACTED} here`)
  })
})

describe('redactLive: what it leaves alone', () => {
  it('keeps ordinary prose, code, git hashes, paths and short words', () => {
    const plain = [
      '1. The key: an idea worth keeping.',
      '2. Commit 2086c98f0e1d2c3b4a5968778695a4b3c2d1e0f9 landed.',
      '3. See packages/chat/reader-claude/test/screens/working-no-text-2.1.331.txt',
      '4. if (key === other) return key => key',
      '5. apiKey: string and token: number in the type.',
      '6. Asianization is a word; so is AKIAN, short.',
      '7. https://github.com/Owner/Repo123/blob/main/packages/Some2File.ts',
    ].join('\n')
    const got = r(plain)
    expect(got.text).toBe(plain)
    expect(got.redactions).toBe(0)
  })
})

describe('redactLive: hostile cases', () => {
  it('a token the screen wrapped onto the next line is masked across the wrap (and the reader\'s indent)', () => {
    const head = T.anthropic.slice(0, 60)
    const tail = T.anthropic.slice(60)
    for (const sep of ['\n', '\n  ']) {
      const got = r(`1. The key is ${head}${sep}${tail} and more.`)
      expect(got.text).not.toContain(tail)
      expect(got.text).toBe(`1. The key is ${REDACTED} and more.`)
    }
  })

  it('a line that ends in a token short of the wrap width is not a wrap: the next line stays', () => {
    expect(r(`1. key ${T.ghp}\n2. next`).text).toBe(`1. key ${REDACTED}\n2. next`)
    const line = `1. the key is ${T.anthropic}`
    expect(redactLive(`${line}\n2. next`, { wrapCols: 118 }).text).toBe(`1. the key is ${REDACTED}\n2. next`)
    // at the screen's width it is a wrap: the tail on the next line goes too
    const cols = 70
    const head = line.slice(0, cols)
    expect(redactLive(`${head}\n${line.slice(cols)} rest`, { wrapCols: cols }).text).toBe(`1. the key is ${REDACTED} rest`)
  })

  it('a prefix split by an escape sequence, a zero-width space or full-width letters is still masked', () => {
    const rest = T.anthropic.slice('sk-ant-'.length)
    for (const split of [`sk-\u001b[0mant-${rest}`, `sk-​ant-${rest}`, `ｓｋ-ａｎｔ-${rest}`, `gh­p_${fill(36)}`]) {
      const got = r(`value: ${split} end`)
      expect(got.text, JSON.stringify(split)).not.toContain(rest.slice(-12))
      expect(got.text).toContain(REDACTED)
    }
  })

  it('a token half drawn (the poll caught it mid-stream) is masked from its prefix', () => {
    expect(r('the key is sk-ant-api0').text).toBe(`the key is ${REDACTED}`)
    expect(r(`and ${T.ghp.slice(0, 10)}`).text).toBe(`and ${REDACTED}`)
  })

  it('several secrets on one line and secrets back to back are each masked', () => {
    const got = r(`${T.ghp} ${T.aws},${T.slack};Bearer ${fill(30)}`)
    expect(got.text).toBe(`${REDACTED} ${REDACTED},${REDACTED};Bearer ${REDACTED}`)
    expect(got.redactions).toBe(4)
  })

  it('a value already masked by a token rule is not counted twice by an assignment rule', () => {
    const got = r(`ANTHROPIC_API_KEY=${T.anthropic}`)
    expect(got.text).toBe(`ANTHROPIC_API_KEY=${REDACTED}`)
    expect(got.redactions).toBe(1)
  })

  it('a pathological input (a very long run of token characters) ends quickly', () => {
    const big = 'sk-ant-' + 'a'.repeat(200_000) + '\n' + 'b'.repeat(200_000)
    const started = Date.now()
    const got = r(big)
    expect(Date.now() - started).toBeLessThan(1_000)
    expect(got.text).toBe(REDACTED)
    // many word boundaries (`a.a.a…`) once made the assignment rule quadratic: 40 KB took 5.8 s
    const dots = 'a.'.repeat(20_000)
    const t0 = Date.now()
    expect(r(dots).redactions).toBe(0)
    expect(Date.now() - t0).toBeLessThan(1_000)
  })
})

describe('redactLive: the cap', () => {
  it('keeps the end, cut at a line start, after redaction, and marks the cut', () => {
    const lines = Array.from({ length: 200 }, (_, i) => `${i + 1}. a line of the streamed answer`)
    const got = r(lines.join('\n'))
    expect(got.capped).toBe(true)
    expect(got.text.length).toBeLessThanOrEqual(LIVE_PREVIEW_MAX + 2)
    expect(got.text.startsWith('…\n')).toBe(true)
    expect(got.text.split('\n')[1]).toMatch(/^\d+\. a line of the streamed answer$/)
    expect(got.text.endsWith('200. a line of the streamed answer')).toBe(true)
  })

  it('redacts before it cuts, so a token across the cut never shows its tail', () => {
    // the token starts just before the last 60 characters: a cut first would keep only its tail, with no prefix
    const text = `intro line\nkey ${T.anthropic} end`
    expect(text.length).toBeGreaterThan(80)
    const got = r(text, 40)
    // cut first, the last 40 characters would be the token's tail and "end"; redacted first, the whole text fits
    expect(got.text).toBe(`intro line\nkey ${REDACTED} end`)
    expect(got.capped).toBe(false)
  })

  it('a short text is not capped', () => {
    expect(r('short')).toEqual({ text: 'short', redactions: 0, capped: false, sticky: [] })
  })
})

// FXR: the review's probes (review-N3b-live-preview.md, finding 1). Every value is a fake: `hunter2` and
// `correcthorse` are the stock examples, the tokens are fill().
/** Feeds `full` one character at a time, as polls catching it mid-stream would, the sticky lines carried over as LiveTail does. */
function stream(full: string, opts: { wrapCols?: number; from?: number } = {}): string[] {
  let sticky: StickyLine[] = []
  const shown: string[] = []
  for (let i = opts.from ?? 1; i <= full.length; i++) {
    const got = redactLive(full.slice(0, i), { sticky, ...(opts.wrapCols !== undefined ? { wrapCols: opts.wrapCols } : {}) })
    sticky = [...sticky, ...got.sticky]
    shown.push(got.text)
  }
  return shown
}
/** The value's 4-character windows with no space: none may show. */
const windows = (value: string) => Array.from({ length: value.length - 3 }, (_, i) => value.slice(i, i + 4)).filter((w) => !/\s/.test(w))

describe('redactLive: a value half drawn or wrapped (FXR)', () => {
  it('`PASSWORD="hunter2 and` before its closing quote: the open quote runs to the line\'s end', () => {
    expect(r('Put this in .env:\nPASSWORD="hunter2 and').text).toBe(`Put this in .env:\nPASSWORD=${REDACTED}`)
    expect(r(`"client_secret": "GOCSPX-${fill(9)}`).text).toBe(`"client_secret": ${REDACTED}`)
    // closed, the whole quoted value goes as before
    expect(r('PASSWORD="hunter2 and more" # dev only').text).toBe(`PASSWORD=${REDACTED} # dev only`)
  })

  it('`password: correcthorse` before its digit: the last line\'s named value is masked with no digit test', () => {
    expect(r('The config:\npassword: correcthorse').text).toBe(`The config:\npassword: ${REDACTED}`)
    expect(r('password: correcthorse9\nnext').text).toBe(`password: ${REDACTED}\nnext`)
  })

  it('an unprefixed token of 31 characters (still being drawn) is masked', () => {
    const token = fill(48)
    expect(r(`the value is ${token.slice(0, 31)}`).text).toBe(`the value is ${REDACTED}`)
    expect(r(`the value is ${token}`).text).toBe(`the value is ${REDACTED}`)
  })

  it('a wrapped quoted value is masked over the wrap', () => {
    const value = fill(40) + fill(20, 5)
    const head = `"client_secret": "${value.slice(0, 40)}`
    const got = redactLive(`${head}\n${value.slice(40)}"\nnext`, { wrapCols: head.length + 1 })
    expect(got.text).toBe(`"client_secret": ${REDACTED}"\nnext`)
    expect(got.text).not.toContain(value.slice(40))
  })

  it('an assignment, a bearer value and a long run are followed over a hard wrap', () => {
    const a = fill(30, 3)
    const b = fill(24, 5)
    const env = `API_KEY=${a}`
    expect(redactLive(`${env}\n${b}\nnext`, { wrapCols: env.length + 1 }).text).toBe(`API_KEY=${REDACTED}\nnext`)
    const bearer = `Bearer ${fill(27, 3)}`
    expect(redactLive(`${bearer}\n${b} x`, { wrapCols: bearer.length + 1 }).text).toBe(`Bearer ${REDACTED} x`)
    const run = `id ${fill(40, 3)}`
    expect(redactLive(`${run}\n${b} x`, { wrapCols: run.length + 1 }).text).toBe(`id ${REDACTED} x`)
  })

  it('a `DB_PASS=hunter2` line (a diff\'s, say) is masked', () => {
    expect(r('12 + DB_PASS=hunter2\n13 + PORT=8080').text).toBe(`12 + DB_PASS=${REDACTED}\n13 + PORT=8080`)
  })

  it('a line masked once stays masked on later polls, though the finished value no longer matches a rule', () => {
    const first = r('Use:\npassword: correcthorse')
    expect(first.text).toBe(`Use:\npassword: ${REDACTED}`)
    // finished and followed by prose, the value has no digit: only the sticky line masks it
    const later = 'Use:\npassword: correcthorse and nothing else\nDone.'
    expect(r(later).text).toBe(later)
    expect(redactLive(later, { sticky: first.sticky }).text).toBe(`Use:\npassword: ${REDACTED} and nothing else\nDone.`)
    // a line that starts otherwise is not touched
    expect(redactLive('Use:\npasswords are hashed.', { sticky: first.sticky }).text).toBe('Use:\npasswords are hashed.')
  })
})

describe('redactLive: a secret fed one character at a time never shows (FXR)', () => {
  it.each([
    ['a quoted env value', 'Put this in .env:\nPASSWORD="hunter2 and more"\nThen restart.', 'hunter2 and more', 'PASSWORD="'],
    ['a named value with no digit', 'The config:\npassword: correcthorse\nThat is all.', 'correcthorse', 'password: '],
    ['a named value whose digit comes last', 'The config:\ndb_password: correcthorse9 for dev\nThat is all.', 'correcthorse9', 'db_password: '],
    ['a JSON secret', `Here:\n{"client_secret": "GOCSPX-${fill(24)}"}\nok`, `GOCSPX-${fill(24)}`, '"client_secret": "'],
  ])('%s', (_name, full, value, name) => {
    // from the poll that drew the name and the value's first character on
    const shown = stream(full, { from: full.indexOf(name) + name.length + 1 })
    for (const text of shown) for (const w of windows(value)) expect(text, text).not.toContain(w)
    expect(shown.at(-1)).toContain(REDACTED)
  })

  it('an unprefixed generated token shows at most its first 19 characters, and only until its 20th is drawn', () => {
    const token = fill(44)
    const full = `The new id is ${token} for the deploy.`
    const shown = stream(full)
    for (const text of shown) expect(text).not.toContain(token.slice(0, 20))
    expect(shown.at(-1)).toBe(`The new id is ${REDACTED} for the deploy.`)
  })
})
