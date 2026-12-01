// Donor: agency-agency/agency packages/agency/store-verbs/src/index.ts (the command layer's own error words); deepseek-ai/deepseek-harness@841f76d3 apps/plugin-market-generator/src/fetchers.ts (the `${url}: ...` message form); ECMA-262 `JSON.stringify` (QuoteJSONString: a control character is written as `\u` and four hex digits, the notation the command line already prints results in).
// Changed: `printable` writes, in that notation, the characters JSON leaves as they are and a terminal acts on: C1 controls, format characters (the bidirectional ones among them) and the line and paragraph separators.
/** Why a read of a repository or of agency's index failed, in a code a caller can branch on. */
export type RepoFactsErrorCode =
  | 'invalid-address'
  | 'short-commit'
  | 'ref-not-found'
  | 'git-failed'
  | 'invalid-manifest'

export class RepoFactsError extends Error {
  constructor(readonly code: RepoFactsErrorCode, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'RepoFactsError'
  }
}

/**
 * Text read from a repository, a registry or a remote, as it may be printed to a terminal: each control character,
 * format character (bidirectional ones included), line separator or paragraph separator is written as `\u` and its
 * hex digits, as JSON writes a control character. Nothing in the result moves the cursor, hides or reorders text, or
 * starts a line of its own.
 * @param text - text from outside agency.
 * @returns the text, with those characters written out.
 */
export function printable(text: string): string {
  return text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (character) => {
    const code = character.codePointAt(0) as number
    return code > 0xffff ? `\\u{${code.toString(16)}}` : `\\u${code.toString(16).padStart(4, '0')}`
  })
}
