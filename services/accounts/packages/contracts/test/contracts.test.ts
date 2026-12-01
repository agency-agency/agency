import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import {
  ACCOUNT_STATE_V1_JSON_SCHEMA,
  AccountStateV1,
  AccountStateV1Emitted,
  CONTRACTS_VERSION,
  DeviceCapabilityReport,
  FOLLOWS,
  PLATFORM_CAPABILITIES,
  STAYS_LOCAL,
  SyntheticUsers,
  newId,
  openAccountUrl,
  toAccountStateCapabilities,
} from '../src/index.ts';
import { renderContractsDoc, schemaFiles } from '../src/emit.ts';

const pkg = join(import.meta.dirname, '..');
const readJson = (p: string) => JSON.parse(readFileSync(join(pkg, p), 'utf8'));
const stateDir = 'fixtures/account-state/v1';
const stateFixtures = readdirSync(join(pkg, stateDir)).filter((f) => f.endsWith('.json'));

function ajv() {
  const a = new (Ajv2020 as unknown as typeof Ajv2020.default)({ strict: false, allErrors: true });
  (addFormats as unknown as typeof addFormats.default)(a);
  return a;
}

describe('account-state/v1', () => {
  const validate = ajv().compile(ACCOUNT_STATE_V1_JSON_SCHEMA);

  it('has all seven seam fixtures', () => {
    expect(stateFixtures.sort()).toEqual(
      [
        'device-registered.darwin.json',
        'device-registered.linux.json',
        'error.service-unreachable.json',
        'signed-in.json',
        'signed-out.json',
        'signed-out.revoked.json',
        'signing-in.json',
      ].sort(),
    );
  });

  for (const f of stateFixtures) {
    it(`fixture ${f} validates against the JSON Schema, zod and the emitted-state rules`, () => {
      const doc = readJson(`${stateDir}/${f}`);
      expect(validate(doc), JSON.stringify(validate.errors)).toBe(true);
      expect(AccountStateV1.safeParse(doc).success).toBe(true);
      const strict = AccountStateV1Emitted.safeParse(doc);
      expect(strict.success, JSON.stringify(strict.error?.issues)).toBe(true);
    });
  }

  it('the committed schema file is the seam schema verbatim', () => {
    expect(readJson('schema/account-state.v1.schema.json')).toEqual(ACCOUNT_STATE_V1_JSON_SCHEMA);
    const seam = readFileSync(join(pkg, '../../docs/EXTENSION-SEAM.md'), 'utf8');
    const block = seam.split('### 2.1 JSON Schema (draft 2020-12)')[1].split('```json')[1].split('```')[0];
    expect(JSON.parse(block)).toEqual(ACCOUNT_STATE_V1_JSON_SCHEMA);
  });

  it('rejects an email in displayName or device label', () => {
    const doc = readJson(`${stateDir}/device-registered.linux.json`);
    expect(AccountStateV1Emitted.safeParse({ ...doc, account: { ...doc.account, displayName: 'someone@example.invalid' } }).success).toBe(false);
    expect(AccountStateV1Emitted.safeParse({ ...doc, device: { ...doc.device, label: 'a@b' } }).success).toBe(false);
  });

  it('rejects state-table violations and wrong v', () => {
    const out = readJson(`${stateDir}/signed-out.json`);
    expect(validate({ ...out, v: 2 })).toBe(false);
    expect(AccountStateV1Emitted.safeParse({ ...out, capabilities: ['account.manage'] }).success).toBe(false);
    const mac = readJson(`${stateDir}/device-registered.darwin.json`);
    expect(AccountStateV1Emitted.safeParse({ ...mac, capabilities: ['account.manage', 'desktop.wlroots'] }).success).toBe(false);
    expect(validate({ ...out, openAccount: { path: '/elsewhere', sections: [] } })).toBe(false);
  });

  it('readers ignore unknown top-level fields', () => {
    const doc = { ...readJson(`${stateDir}/signed-out.json`), futureField: 1 };
    expect(validate(doc)).toBe(true);
    expect(AccountStateV1.safeParse(doc).success).toBe(true);
  });

  it('openAccountUrl follows §4', () => {
    const doc = readJson(`${stateDir}/signed-in.json`);
    expect(openAccountUrl('http://127.0.0.1:3080/', doc, 'devices')).toBe('http://127.0.0.1:3080/account#devices');
    expect(openAccountUrl('http://127.0.0.1:3080', doc, 'bogus')).toBe('http://127.0.0.1:3080/account');
    expect(openAccountUrl('http://127.0.0.1:3080', null)).toBe('http://127.0.0.1:3080/account');
    expect(() => openAccountUrl('chrome-extension://x', null)).toThrow();
  });
});

describe('capabilities', () => {
  it('fixtures validate and match the platform sets', () => {
    const linux = DeviceCapabilityReport.parse(readJson('fixtures/capability/linux.json'));
    const darwin = DeviceCapabilityReport.parse(readJson('fixtures/capability/darwin.json'));
    expect(linux.requiresDomicile).toEqual(PLATFORM_CAPABILITIES.linux.domicile);
    expect(darwin.unavailableOnPlatform).toEqual(PLATFORM_CAPABILITIES.darwin.never);
    expect(darwin.provenance).toBe('declared');
    expect(darwin.capabilities.some((c) => c.startsWith('desktop.'))).toBe(false);
  });
  it('maps to account-state names', () => {
    expect(toAccountStateCapabilities('darwin', PLATFORM_CAPABILITIES.darwin.always)).toEqual(['account.manage', 'profile.restore']);
    expect(toAccountStateCapabilities('linux', [...PLATFORM_CAPABILITIES.linux.always, 'desktop.window-manager'])).toContain('desktop.wlroots');
  });
});

describe('fixtures and ids', () => {
  it('users are synthetic and share one email on purpose', () => {
    const { users } = SyntheticUsers.parse(readJson('fixtures/users.json'));
    expect(users.map((u) => u.key)).toEqual(['ada', 'bram']);
    expect(new Set(users.map((u) => u.email)).size).toBe(1);
  });
  it('follows.json equals the constants', () => {
    expect(readJson('fixtures/follows.json')).toEqual({ follows: [...FOLLOWS], staysLocal: [...STAYS_LOCAL] });
  });
  it('ids are opaque base32 and satisfy the seam patterns', () => {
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
