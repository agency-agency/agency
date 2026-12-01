// Snapshot validation on upload, behind an injected interface. @cordis-accounts/core provides checkTree,
// which the validator below uses; `integrityValidator` checks the closed inventory with Web Crypto.
// A rejection names a rule and a relative path only, never a value or a line.
import type { TreeManifest } from '@cordis-accounts/contracts';
import { checkTree } from '@cordis-accounts/core';

export type ValidationResult = { ok: true } | { ok: false; rule: string; path?: string };

export interface SnapshotInput {
  accountId: string;
  manifest: TreeManifest;
  /** relative path -> decoded bytes (the closed list the upload carried) */
  files: ReadonlyMap<string, Uint8Array>;
}

export interface SnapshotValidator {
  validate(input: SnapshotInput): Promise<ValidationResult>;
}

const hex = (buf: ArrayBuffer): string => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  return hex(await globalThis.crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>));
}

/** Structural integrity: manifest account, closed inventory, digests and sizes, profile file lists. */
export const integrityValidator: SnapshotValidator = {
  async validate({ accountId, manifest, files }) {
    if (manifest.accountId !== accountId) return { ok: false, rule: 'manifest.account' };
    const inventory = new Map(manifest.inventory.map((e) => [e.path, e]));
    if (inventory.size !== manifest.inventory.length) return { ok: false, rule: 'inventory.duplicate' };
    const sorted = manifest.inventory.map((e) => e.path);
    for (let i = 1; i < sorted.length; i++) if (sorted[i - 1] >= sorted[i]) return { ok: false, rule: 'inventory.sorted', path: sorted[i] };
    for (const path of files.keys()) if (!inventory.has(path)) return { ok: false, rule: 'inventory.closed', path };
    for (const entry of manifest.inventory) {
      const bytes = files.get(entry.path);
      if (!bytes) return { ok: false, rule: 'inventory.missing', path: entry.path };
      if (bytes.byteLength !== entry.bytes) return { ok: false, rule: 'inventory.bytes', path: entry.path };
      if ((await sha256Hex(bytes)) !== entry.sha256) return { ok: false, rule: 'inventory.sha256', path: entry.path };
    }
    for (const profile of manifest.profiles)
      for (const f of profile.files) if (!inventory.has(f)) return { ok: false, rule: 'profile.file-not-in-inventory', path: f };
    return { ok: true };
  },
};

/** Runs validators in order; the first rejection wins. */
export function composeValidators(...validators: SnapshotValidator[]): SnapshotValidator {
  return {
    async validate(input) {
      for (const v of validators) {
        const r = await v.validate(input);
        if (!r.ok) return r;
      }
      return { ok: true };
    },
  };
}

/** Shared upload policy on every host: integrity plus the core's closed tree and secret lint. */
export const accountSnapshotValidator: SnapshotValidator = composeValidators(integrityValidator, {
  async validate({ accountId, manifest, files }) {
    const checked = checkTree({ manifest, files: new Map(files) }, { expectedAccountId: accountId });
    if (checked.ok) return { ok: true };
    const issue = checked.issues[0];
    return { ok: false, rule: issue.rule, path: issue.path };
  },
});
