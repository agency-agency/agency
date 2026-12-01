import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { Account, CONTRACTS_VERSION, DeviceCapabilityReport, SyntheticUsers, newId } from '../src/index.ts';
import { renderContractsDoc, schemaFiles } from '../src/emit.ts';

const pkg = join(import.meta.dirname, '..');
const readJson = (p: string) => JSON.parse(readFileSync(join(pkg, p), 'utf8'));

function ajv() {
  const a = new (Ajv2020 as unknown as typeof Ajv2020.default)({ strict: false, allErrors: true });
  (addFormats as unknown as typeof addFormats.default)(a);
  return a;
}

describe('capabilities', () => {
  it('device report fixtures validate', () => {
    const linux = DeviceCapabilityReport.parse(readJson('fixtures/capability/linux.json'));
    const darwin = DeviceCapabilityReport.parse(readJson('fixtures/capability/darwin.json'));
    expect(linux.platform).toBe('linux');
    expect(darwin.provenance).toBe('declared');
    expect(darwin.capabilities.some((c) => c.startsWith('desktop.'))).toBe(false);
  });
});

describe('account', () => {
  it('has no key-slot field', () => {
    const id = newId('acct');
    const doc = { id, createdAt: '2026-11-04T22:00:00Z', displayName: 'Ada Fixture', links: [] };
    expect(Account.safeParse(doc).success).toBe(true);
    expect(Account.safeParse({ ...doc, e2eKeySlot: null }).success).toBe(false);
  });
});

describe('fixtures and ids', () => {
  it('users are synthetic and share one email on purpose', () => {
    const { users } = SyntheticUsers.parse(readJson('fixtures/users.json'));
    expect(users.map((u) => u.key)).toEqual(['ada', 'bram']);
    expect(new Set(users.map((u) => u.email)).size).toBe(1);
  });
  it('ids are opaque base32', () => {
    const id = newId('acct');
    expect(id).toMatch(/^acct_[a-z2-7]{22}$/);
    expect(newId('acct')).not.toBe(id);
  });
  it('CONTRACTS_VERSION is frozen', () => expect(CONTRACTS_VERSION).toBe('2026-11-04.1'));
});

describe('emitted artifacts are committed and current', () => {
  it('schema/*.json match emission', () => {
    for (const [file, text] of Object.entries(schemaFiles())) expect(readFileSync(join(pkg, 'schema', file), 'utf8'), file).toBe(text);
  });
  it('docs/CONTRACTS.md matches emission', () => {
    expect(readFileSync(join(pkg, '../../docs/CONTRACTS.md'), 'utf8')).toBe(renderContractsDoc());
  });
  it('every emitted schema compiles under draft 2020-12', () => {
    const a = ajv();
    for (const [file, text] of Object.entries(schemaFiles())) expect(() => a.compile(JSON.parse(text)), file).not.toThrow();
  });
});
