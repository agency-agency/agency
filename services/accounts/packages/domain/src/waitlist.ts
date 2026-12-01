// The Google "join the waitlist" list. One row per address: the lower-cased email and when it first
// arrived. There is deliberately no read API: the operator reads the table with the hosting
// provider's own database tool. The service never sends mail to these addresses.

export interface WaitlistEntry {
  /** Lower-cased, trimmed address, at most 254 characters. */
  email: string;
  /** ISO 8601 time the address first joined. */
  createdAt: string;
}

export interface WaitlistStore {
  /**
   * Record the address once. Returns 'added' for a new address and 'exists' when it was already on
   * the list (the first createdAt is kept). Implementations must be safe under concurrent calls with
   * the same address: exactly one of them returns 'added'.
   */
  add(entry: WaitlistEntry): Promise<'added' | 'exists'>;
}

/** Normalise and check a submitted address: trim, lower-case, 3..254 chars, one '@', a dot in the domain, no spaces. Returns null when invalid. */
export function normaliseWaitlistEmail(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const email = input.trim().toLowerCase();
  if (email.length < 3 || email.length > 254) return null;
  // Whitespace and control characters (NUL would also make PostgreSQL refuse the row with a 500).
  if (/[\s\u0000-\u001f\u007f]/.test(email)) return null;
  const at = email.indexOf('@');
  if (at < 1 || email.indexOf('@', at + 1) !== -1) return null;
  const domain = email.slice(at + 1);
  if (!domain.includes('.') || domain.startsWith('.') || domain.endsWith('.')) return null;
  return email;
}

/** In-memory WaitlistStore for tests and the in-process demo. */
export class MemoryWaitlistStore implements WaitlistStore {
  /** Inspection for tests only. */
  readonly entries = new Map<string, WaitlistEntry>();
  async add(entry: WaitlistEntry): Promise<'added' | 'exists'> {
    const existing = this.entries.get(entry.email);
    if (existing) return 'exists';
    this.entries.set(entry.email, entry);
    return 'added';
  }
}
