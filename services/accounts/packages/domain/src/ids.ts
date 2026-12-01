// Opaque ids. acct_/dev_/snap_/link_ come from the contracts generator; evt_ and blob keys use the same
// 22-char lowercase base32 body from the platform CSPRNG. Nothing is derived from an email or a subject.
import { newId } from '@cordis-accounts/contracts';

export { newId };

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';

export function opaqueId(prefix: string): string {
  const bytes = new Uint8Array(22);
  globalThis.crypto.getRandomValues(bytes);
  let body = '';
  for (const b of bytes) body += BASE32[b & 31];
  return `${prefix}_${body}`;
}

const ADJECTIVES = ['quiet', 'brisk', 'amber', 'gentle', 'lucid', 'nimble', 'sunny', 'mellow', 'tidy', 'bold', 'calm', 'clever', 'merry', 'vivid', 'witty', 'plain'];
const ANIMALS = ['otter', 'heron', 'lynx', 'badger', 'finch', 'marten', 'ibex', 'puffin', 'gecko', 'koala', 'tapir', 'wren', 'egret', 'bison', 'newt', 'stoat'];

/** Generated device alias such as `quiet-otter-41`. Never a hostname. */
export function deviceAlias(): string {
  const r = new Uint8Array(3);
  globalThis.crypto.getRandomValues(r);
  return `${ADJECTIVES[r[0] % ADJECTIVES.length]}-${ANIMALS[r[1] % ANIMALS.length]}-${(r[2] % 99) + 1}`;
}
