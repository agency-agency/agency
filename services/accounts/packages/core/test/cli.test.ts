// Runs the real CLI as a child process (no sockets) for the fixture journey.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { RestoreEvent } from '@cordis-accounts/contracts';
import { tmp } from './helpers.ts';

const CLI = path.join(import.meta.dirname, '..', 'src', 'cli.ts');
function run(args: string[]) {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', timeout: 20000 });
  const lines = r.stdout.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  return { code: r.status, lines, stderr: r.stderr };
}

describe('accounts-core CLI', () => {
  it('apply-fixture twice, an injected failure, restore-fixture and recover', async () => {
    const root = await tmp('cli');
    const home = path.join(root, 'home');
    const st = path.join(root, 'stage');
    const acct = 'acct_' + 'c'.repeat(22);
    const a1 = run(['apply-fixture', '--home', home, '--stage-root', st, '--account', acct, '--greeting', 'one']);
    expect(a1.code).toBe(0);
    expect(a1.stderr).toBe('');
    const evs = a1.lines.filter((l) => l.type);
    expect(evs.map((e) => e.type)).toEqual(['checking', 'staging', 'ready', 'committing', 'applied']);
    for (const e of evs) expect(RestoreEvent.safeParse(e).success).toBe(true);
    const g1 = a1.lines.at(-1).receipt.activeGenerationId;

    const a2 = run(['apply-fixture', '--home', home, '--stage-root', st, '--account', acct, '--greeting', 'two']);
    expect(a2.code).toBe(0);
    const g2 = a2.lines.at(-1).receipt.activeGenerationId;

    const bad = run(['apply-fixture', '--home', home, '--stage-root', st, '--account', acct, '--greeting', 'three', '--inject', 'after-install']);
    expect(bad.code).toBe(1);
    expect(bad.lines.find((l) => l.type === 'failed')).toMatchObject({ stage: 'install', rolledBack: true });
    expect(bad.lines.at(-1).receipt.activeGenerationId).toBe(g2);

    const poison = run(['apply-fixture', '--home', home, '--stage-root', st, '--account', acct, '--fixture', 'link-dep']);
    expect(poison.code).toBe(1);
    expect(poison.lines.find((l) => l.type === 'failed')).toMatchObject({ stage: 'checking', rule: 'deps.link', path: 'profiles/web/package.json' });

    const r = run(['restore-fixture', '--home', home]);
    expect(r.code).toBe(0);
    expect(r.lines.map((l) => l.type).filter(Boolean)).toEqual(['committing', 'restored']);
    expect(r.lines.at(-1)).toMatchObject({ ok: true, activeGenerationId: g1, previousGenerationId: g2 });

    const rec = run(['recover', '--home', home]);
    expect(rec.lines.at(-1)).toMatchObject({ action: 'none', activeGenerationId: g1 });
    const state = run(['state', '--home', home]);
    expect(state.lines[0]).toMatchObject({ activeGenerationId: g1, previousGenerationId: g2, pending: null });
  });

  it('usage errors exit 2', () => {
    expect(run([]).code).toBe(2);
    expect(run(['bogus']).code).toBe(2);
    expect(run(['apply-fixture', '--home']).code).toBe(2);
  });
});
