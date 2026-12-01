// Donor: cordis-accounts@8072e55 (origin/main) packages/core/src/issues.ts.
// Changed: none; the file is as written.
// Issues name a rule and a relative path, never a value or a line.

/** A refusal or lint finding. `path` is tree-relative or a positional reference like `inventory[3]`. */
export interface Issue {
  rule: string;
  path?: string;
}

export const RULES = [
  'manifest.missing',
  'manifest.invalid',
  'format.future',
  'account.foreign',
  'path.absolute',
  'path.dotdot',
  'path.invalid',
  'path.case-collision',
  'path.symlink',
  'path.symlink-escape',
  'path.not-following',
  'inventory.unsorted',
  'inventory.duplicate',
  'inventory.missing-file',
  'inventory.unlisted-file',
  'inventory.sha256-mismatch',
  'inventory.bytes-mismatch',
  'profile.undeclared',
  'profile.files-mismatch',
  'profile.missing-package-json',
  'json.invalid',
  'deps.link',
  'deps.file',
  'lock.missing',
  'lock.unparseable',
  'lock.mismatch',
  'files.base64',
  'tree.too-large',
  'leak.private-key',
  'leak.github-token',
  'leak.google-api-key',
  'leak.sk-key',
  'leak.aws-access-key',
  'leak.slack-token',
  'leak.jwt',
  'leak.npm-auth',
  'leak.credential-field',
] as const;
export type Rule = (typeof RULES)[number];

const SAFE_PATH = /^[A-Za-z0-9._@+-]+(\/[A-Za-z0-9._@+-]+)*$/;

/**
 * Returns `p` when it is a plain relative path made of safe characters and does not itself
 * look like a secret; otherwise a positional reference, so no value is ever echoed.
 */
export function safePath(p: unknown, fallback: string, looksSecret?: (s: string) => boolean): string {
  if (typeof p !== 'string' || p.length === 0 || p.length > 200) return fallback;
  if (!SAFE_PATH.test(p) || p.split('/').includes('..')) return fallback;
  if (looksSecret && looksSecret(p)) return fallback;
  return p;
}
