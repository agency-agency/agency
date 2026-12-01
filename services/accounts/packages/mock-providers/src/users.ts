import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SyntheticUsers, type SyntheticUser } from '@cordis-accounts/contracts';

/** Synthetic people come from packages/contracts/fixtures/users.json only (validated against the frozen schema). */
export function loadFixtureUsers(): SyntheticUser[] {
  const path = fileURLToPath(import.meta.resolve('@cordis-accounts/contracts/fixtures/users.json'));
  return SyntheticUsers.parse(JSON.parse(readFileSync(path, 'utf8'))).users;
}

/**
 * Resolve a selection (user key, GitHub login, Google sub or numeric GitHub id) to a fixture user.
 * Never by email: ada and bram share one on purpose.
 */
export function findUser(users: readonly SyntheticUser[], selector: string | null | undefined): SyntheticUser | undefined {
  if (!selector) return undefined;
  const s = selector.trim();
  return users.find(
    (u) => u.key === s || u.github?.login === s || u.google?.sub === s || (u.github !== null && String(u.github.id) === s),
  );
}
