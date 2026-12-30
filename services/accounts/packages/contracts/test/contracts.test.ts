import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import {
  Account,
  CAPABILITIES,
  CONTRACTS_VERSION,
  DeviceCapabilityReport,
  KeyName,
  PLUGIN_LIST_MAX_BYTES,
  PLUGIN_LIST_MAX_ENTRIES,
  ProviderLink,
  SkillName,
  SyntheticUsers,
  checkPluginEntries,
  checkPluginEntry,
  newId,
} from '../src/index.ts';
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

  it('names only the two capabilities agency has, and refuses the old names', () => {
    expect([...CAPABILITIES]).toEqual(['plugins.install', 'device-code.signin']);
    const linux = readJson('fixtures/capability/linux.json') as Record<string, unknown>;
    for (const old of ['chat', 'web-gui', 'profile.restore', 'profile.capture', 'desktop.window-manager']) {
      expect(DeviceCapabilityReport.safeParse({ ...linux, capabilities: [old] }).success, old).toBe(false);
      expect(DeviceCapabilityReport.safeParse({ ...linux, requiresDomicile: [old] }).success, old).toBe(false);
    }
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

describe('provider link', () => {
  it('carries the identity\'s login, name and avatar, and no e-mail field', () => {
    const link = { id: newId('link'), accountId: newId('acct'), provider: 'github', subject: '4100001', providerLogin: 'ada-gh', displayName: 'Ada Fixture', avatarUrl: 'https://example.invalid/a.png', linkedAt: '2026-11-04T22:00:00Z', lastSeenAt: '2026-11-04T22:00:00Z' };
    expect(ProviderLink.safeParse(link).success).toBe(true);
    expect(ProviderLink.safeParse({ ...link, emailAtLink: 'shared-person@example.invalid' }).success).toBe(false);
  });
});

describe('plugin entries', () => {
  const COMMIT = '0123456789abcdef0123456789abcdef01234567';
  const reg = (over: Record<string, unknown> = {}) => ({ name: '@scope/greeter', spec: '^1.2.0', source: 'registry', location: null, enabled: true, ...over });
  const git = (over: Record<string, unknown> = {}) => ({ name: 'greeter', spec: COMMIT, source: 'git', location: 'https://example.invalid/owner/greeter.git', enabled: false, ...over });

  it('the ceilings are 1000 entries and 256 KiB', () => {
    expect(PLUGIN_LIST_MAX_ENTRIES).toBe(1000);
    expect(PLUGIN_LIST_MAX_BYTES).toBe(262_144);
  });

  it('accepts registry versions and ranges, with the default or a named registry, and pinned Git commits', () => {
    for (const e of [
      reg(),
      reg({ spec: '1.2.3' }),
      reg({ spec: '>=1.0.0 <3' }),
      reg({ spec: '1.x || ^2.0.0-beta.1' }),
      reg({ location: 'https://registry.example.invalid/' }),
      reg({ location: 'http://127.0.0.1:4873/' }),
      reg({ location: 'http://localhost:4873/' }),
      reg({ location: 'http://[::1]:4873/' }),
      reg({ name: 'a'.repeat(214) }),
      git(),
      git({ location: 'git+https://example.invalid/owner/greeter.git' }),
      git({ location: 'git+ssh://git@example.invalid/owner/greeter.git' }),
      git({ location: 'ssh://git@example.invalid/owner/greeter.git' }),
      git({ location: 'git@example.invalid:owner/greeter.git' }),
      git({ location: 'github:owner/greeter' }),
      git({ spec: COMMIT.toUpperCase() }),
    ])
      expect(checkPluginEntry(e), JSON.stringify(e)).toBeNull();
  });

  it('names the check an entry fails', () => {
    const cases: [unknown, string][] = [
      [null, 'shape'],
      [reg({ enabled: 'yes' }), 'shape'],
      [reg({ source: 'folder' }), 'shape'],
      [reg({ installedAt: '2026-11-04' }), 'shape'],
      [{ name: 'greeter', spec: '1.0.0', source: 'registry', enabled: true }, 'shape'],
      [reg({ name: 'Greeter' }), 'name'],
      [reg({ name: '../greeter' }), 'name'],
      [reg({ name: 'a'.repeat(215) }), 'name'],
      [reg({ name: '' }), 'name'],
      [reg({ spec: 'latest' }), 'spec'],
      [reg({ spec: '' }), 'spec'],
      [reg({ spec: ' 1.0.0' }), 'spec'],
      [reg({ spec: 'npm:other@1.0.0' }), 'spec'],
      [reg({ spec: 'file:../greeter' }), 'spec'],
      [git({ spec: 'main' }), 'spec'],
      [git({ spec: COMMIT.slice(0, 7) }), 'spec'],
      [git({ location: null }), 'location'],
      [git({ location: 'file:///srv/greeter' }), 'location'],
      [git({ location: '/srv/greeter' }), 'location'],
      [git({ location: 'https://example.invalid/' }), 'location'],
      [git({ location: 'https://example.invalid/owner/greeter.git#main' }), 'location'],
      [reg({ location: 'ftp://registry.example.invalid/' }), 'location'],
      [reg({ location: 'http://registry.example.invalid/' }), 'location'],
      [reg({ location: 'http://127.0.0.1.example.invalid:4873/' }), 'location'],
      [reg({ location: 'http://localhost.example.invalid/' }), 'location'],
      [git({ location: 'http://127.0.0.1:4873/owner/greeter.git' }), 'location'],
      [git({ location: 'http://example.invalid/owner/greeter.git' }), 'location'],
      [git({ location: 'git+http://example.invalid/owner/greeter.git' }), 'location'],
      [git({ location: 'git://example.invalid/owner/greeter.git' }), 'location'],
      [git({ location: 'git+git://example.invalid/owner/greeter.git' }), 'location'],
      [reg({ location: 'registry.example.invalid' }), 'location'],
      [reg({ location: 'https://registry.example.invalid/#x' }), 'location'],
      [reg({ location: 'https://user:secret@example.invalid/registry/' }), 'credentials'],
      [reg({ location: 'https://token@example.invalid/registry/' }), 'credentials'],
      [reg({ location: 'https://registry.example.invalid/?token=secret' }), 'credentials'],
      [git({ location: 'https://token@example.invalid/owner/greeter.git' }), 'credentials'],
      [git({ location: 'https://example.invalid/owner/greeter.git?access_token=secret' }), 'credentials'],
      [git({ location: 'ssh://git:secret@example.invalid/owner/greeter.git' }), 'credentials'],
      [git({ location: 'git@example.invalid:owner/greeter.git?token=secret' }), 'credentials'],
      [reg({ spec: 'https://user:secret@example.invalid/registry/greeter.tgz' }), 'credentials'],
      [reg({ spec: '1.0.0?token=secret' }), 'credentials'],
    ];
    for (const [e, check] of cases) expect(checkPluginEntry(e), JSON.stringify(e)).toBe(check);
  });

  it('names must be unique; the first refusal names the entry, and its name only when the name passed', () => {
    expect(checkPluginEntries([reg(), git()])).toBeNull();
    expect(checkPluginEntries([reg(), git(), reg({ spec: '2.0.0' })])).toEqual({ entry: 2, name: '@scope/greeter', check: 'duplicate' });
    expect(checkPluginEntries([reg(), git({ spec: 'main' })])).toEqual({ entry: 1, name: 'greeter', check: 'spec' });
    expect(checkPluginEntries([reg({ name: 'Bad Name' })])).toEqual({ entry: 0, name: null, check: 'name' });
    expect(checkPluginEntries([42])).toEqual({ entry: 0, name: null, check: 'shape' });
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
  it('CONTRACTS_VERSION is frozen', () => expect(CONTRACTS_VERSION).toBe('2026-12-10.1'));
  it('a skill name is the registry\'s (isSkillName) and at most 64 characters; a key name is never ., .. or vault', () => {
    for (const ok of ['a', 'notes', 'my-notes-2', 'a'.repeat(64)]) expect(SkillName.safeParse(ok).success, ok).toBe(true);
    for (const bad of ['', '-a', 'a-', 'a--b', 'A', 'a_b', 'a'.repeat(65)]) expect(SkillName.safeParse(bad).success, bad).toBe(false);
    for (const ok of ['OPENAI_API_KEY', 'anthropic.key', '...', 'vaults', '.env']) expect(KeyName.safeParse(ok).success, ok).toBe(true);
    for (const bad of ['', '.', '..', 'vault', 'a/b', 'k'.repeat(65)]) expect(KeyName.safeParse(bad).success, bad).toBe(false);
  });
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
