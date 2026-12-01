// Donor: cordis-accounts@8072e55 (origin/main) packages/core/src/lint.ts.
// Changed: none; the file is as written.
// Leak lint. Scans stored bytes as text with fixed regular expressions. It never parses YAML,
// never resolves tags (`!!js/function` is just bytes), never imports or runs anything.
import type { Issue } from './issues.ts';
import { safePath } from './issues.ts';
import type { Tree } from './tree.ts';

// Patterns are assembled from fragments so this source file never contains a secret-shaped literal.
const LEAK_PATTERNS: Array<{ rule: string; re: RegExp }> = [
  { rule: 'leak.private-key', re: new RegExp('-----BEGIN ' + '[A-Z0-9 ]*' + 'PRIVATE KEY' + '-----') },
  { rule: 'leak.github-token', re: new RegExp('(?<![A-Za-z0-9])(?:gh[pousr]_[A-Za-z0-9]{30,}|github' + '_pat_[A-Za-z0-9_]{30,})') },
  { rule: 'leak.google-api-key', re: new RegExp('AI' + 'za[0-9A-Za-z_-]{35}') },
  { rule: 'leak.sk-key', re: /(?<![A-Za-z0-9])sk-(?:[a-z]+-)?[A-Za-z0-9_-]{20,}/ },
  { rule: 'leak.aws-access-key', re: new RegExp('(?<![A-Z0-9])(?:AK' + 'IA|AS' + 'IA)[0-9A-Z]{16}(?![A-Z0-9])') },
  { rule: 'leak.slack-token', re: /(?<![A-Za-z0-9])xox[abprs]-[A-Za-z0-9-]{10,}/ },
  { rule: 'leak.jwt', re: /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/ },
  { rule: 'leak.npm-auth', re: /(?:_authToken|_auth|_password)["']?\s*[=:]/ },
  {
    rule: 'leak.credential-field',
    re: /(?<![A-Za-z0-9])["']?(?:api[_-]?key|client[_-]?secret|secret|password|passwd|access[_-]?token|auth[_-]?token|refresh[_-]?token|bearer|token)["']?\s*[:=]\s*["']?(?![$\{<])[^\s"'#,}\]]{8,}/i,
  },
];

/** True when `s` matches any leak pattern. Used to avoid echoing secret-shaped paths. */
export function looksSecret(s: string): boolean {
  return LEAK_PATTERNS.some(({ re }) => re.test(s));
}

/** Lints raw text; returns the matching rules only (never the match). */
export function lintText(text: string): string[] {
  const rules: string[] = [];
  for (const { rule, re } of LEAK_PATTERNS) if (re.test(text)) rules.push(rule);
  return rules;
}

export type LintResult = { ok: true; findings: [] } | { ok: false; findings: Issue[] };

/**
 * Leak lint over every file in the tree and over the manifest JSON. Findings are `{rule, path}`;
 * no value, line or offset is reported.
 */
export function lintTree(tree: Tree): LintResult {
  const findings: Issue[] = [];
  const keys = [...tree.files.keys()].sort();
  keys.forEach((p, i) => {
    const text = Buffer.from(tree.files.get(p)!).toString('latin1');
    const ref = safePath(p, `files[${i}]`, looksSecret);
    for (const rule of lintText(text)) findings.push({ rule, path: ref });
    if (ref !== p && looksSecret(p)) findings.push({ rule: 'leak.credential-field', path: ref });
  });
  let manifestText = '';
  try {
    manifestText = JSON.stringify(tree.manifest) ?? '';
  } catch {
    manifestText = '';
  }
  for (const rule of lintText(manifestText)) findings.push({ rule, path: 'manifest.json' });
  return findings.length ? { ok: false, findings } : { ok: true, findings: [] };
}
