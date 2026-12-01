// Donors: packages/agency/repo-facts tests/read.spec.ts (a repository in a scratch folder, reached through a script `GIT_SSH_COMMAND` runs in place of ssh); packages/agency/account/src/repository.ts, which these tests are about.
// Changed: new file. What the reader the account's sync uses does with a repository that does not answer, and with the addresses the account service accepts for a Git entry that the reader's own parser does not take.
import { execFileSync } from 'node:child_process';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { plainly, printable, readableAddress, repoReader } from '../src/repository.ts';

describe('the addresses the account service accepts for a Git entry', () => {
  it('the hosting shorthands and the scp-like address are given to the reader as addresses it takes; the others are as written', () => {
    expect(readableAddress('gitlab:acme/addon')).toBe('https://gitlab.com/acme/addon.git');
    expect(readableAddress('bitbucket:acme/addon.git')).toBe('https://bitbucket.org/acme/addon.git');
    expect(readableAddress('git@git.example.invalid:acme/addon.git')).toBe('ssh://git@git.example.invalid/acme/addon.git');
    expect(readableAddress('github:acme/addon')).toBe('github:acme/addon');
    expect(readableAddress('git+ssh://git@git.example.invalid/acme/addon.git')).toBe('git+ssh://git@git.example.invalid/acme/addon.git');
  });
});

describe('text that came from a repository', () => {
  it('is one printable line: control characters and escape sequences become ?, and a long text is cut', () => {
    expect(printable('package.json is not JSON: Unexpected token \u001b, "\u001b[2J" is not valid JSON')).toBe('package.json is not JSON: Unexpected token ?, "?[2J" is not valid JSON');
    expect(printable('a\nb\u0085c')).toBe('a?b?c');
    expect(printable('x'.repeat(300))).toBe(`${'x'.repeat(160)}...`);
  });

  it('a package.json that is not JSON is read as one line with no control character in it', async () => {
    const base = mkdtempSync(join(realpathSync(tmpdir()), 'account-printable-'));
    const before = process.env.GIT_SSH_COMMAND;
    try {
      const repository = join(base, 'repositories', 'acme', 'bad.git');
      mkdirSync(repository, { recursive: true });
      const git = (...args: string[]): string => execFileSync('git', args, { cwd: repository, encoding: 'utf8' }).trim();
      git('init', '--initial-branch=main');
      writeFileSync(join(repository, 'package.json'), '\u001b[2Jnot json');
      git('add', '.');
      git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-m', 'one');
      const script = join(base, 'serve.sh');
      writeFileSync(script, `for last; do :; done\nexec sh -c "$(printf '%s' "$last" | sed "s#'/#'${join(base, 'repositories')}/#")"\n`);
      process.env.GIT_SSH_COMMAND = `sh ${script}`;
      const read = await repoReader().manifestAt('git+ssh://git@git.example.invalid/acme/bad.git', git('rev-parse', 'HEAD'));
      expect(read).toMatchObject({ ok: false, why: expect.stringMatching(/^package\.json is not JSON: /) });
      // eslint-disable-next-line no-control-regex
      expect((read as { why: string }).why).not.toMatch(/[\u0000-\u001f]/);
    } finally {
      if (before === undefined) delete process.env.GIT_SSH_COMMAND;
      else process.env.GIT_SSH_COMMAND = before;
      rmSync(base, { recursive: true, force: true });
    }
  });
});

describe('what is said when agency\'s index cannot be read', () => {
  it('a timeout and a file that is not JSON are said in plain words; anything else as it came', () => {
    expect(plainly('The operation was aborted due to timeout')).toBe('the index did not answer within 15 s');
    expect(plainly('Expected property name or \'}\' in JSON at position 1 (line 1 column 2)')).toBe('the index is not valid JSON');
    expect(plainly('the index answered HTTP 404')).toBe('the index answered HTTP 404');
  });

  it('the reader a core uses gives the plain line for an index that is not JSON', async () => {
    const server = http.createServer((_request, response) => { response.writeHead(200).end('{nope'); });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const read = await repoReader({ indexUrl: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/index.json` }).index();
      expect(read).toMatchObject({ ok: false, error: 'the index is not valid JSON' });
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
});

describe('a repository read over ssh, with the script `GIT_SSH_COMMAND` runs in place of ssh', () => {
  const base = mkdtempSync(join(realpathSync(tmpdir()), 'account-repository-'));
  const before = process.env.GIT_SSH_COMMAND;
  let commit = '';
  const script = (name: string, text: string): string => {
    const path = join(base, name);
    writeFileSync(path, text);
    return `sh ${path}`;
  };
  beforeAll(() => {
    const repository = join(base, 'repositories', 'acme', 'addon.git');
    mkdirSync(repository, { recursive: true });
    const git = (...args: string[]): string => execFileSync('git', args, { cwd: repository, encoding: 'utf8' }).trim();
    git('init', '--initial-branch=main');
    writeFileSync(join(repository, 'package.json'), '{"name":"addon","version":"1.2.3"}');
    git('add', '.');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-m', 'one');
    commit = git('rev-parse', 'HEAD');
  });
  afterAll(() => {
    if (before === undefined) delete process.env.GIT_SSH_COMMAND;
    else process.env.GIT_SSH_COMMAND = before;
    rmSync(base, { recursive: true, force: true });
  });
  const serve = `for last; do :; done\nexec sh -c "$(printf '%s' "$last" | sed "s#'/#'${join(base, 'repositories')}/#")"\n`;
  const address = 'git+ssh://git@git.example.invalid/acme/addon.git';

  it('answers the name and the version of the commit', async () => {
    process.env.GIT_SSH_COMMAND = script('serve.sh', serve);
    expect(await repoReader().manifestAt(address, commit)).toEqual({ ok: true, name: 'addon', version: '1.2.3' });
  });

  it('reads an entry written in the scp-like form the account service accepts, which the reader\'s own parser does not take', async () => {
    process.env.GIT_SSH_COMMAND = script('serve3.sh', serve);
    expect(await repoReader().manifestAt('git@git.example.invalid:acme/addon.git', commit)).toEqual({ ok: true, name: 'addon', version: '1.2.3' });
  });

  it('says of a commit that declares dsh.bundle and no agency.bundle that it is a DSH plugin, and not of one that declares both', async () => {
    const repository = join(base, 'repositories', 'acme', 'dsh.git');
    mkdirSync(repository, { recursive: true });
    const git = (...args: string[]): string => execFileSync('git', args, { cwd: repository, encoding: 'utf8' }).trim();
    const commitOf = (manifest: object): string => {
      writeFileSync(join(repository, 'package.json'), JSON.stringify(manifest));
      git('add', '.');
      git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-m', 'next');
      return git('rev-parse', 'HEAD');
    };
    git('init', '--initial-branch=main');
    git('config', 'uploadpack.allowReachableSHA1InWant', 'true');
    const only = commitOf({ name: 'dsh-only', version: '0.2.0', dsh: { bundle: { patch: './p.yml' } } });
    const both = commitOf({ name: 'dsh-only', version: '0.3.0', dsh: { bundle: { patch: './p.yml' } }, agency: { bundle: { patch: './p.yml' } } });
    process.env.GIT_SSH_COMMAND = script('serve4.sh', serve);
    expect(await repoReader().manifestAt('git+ssh://git@git.example.invalid/acme/dsh.git', only)).toEqual({ ok: true, name: 'dsh-only', version: '0.2.0', dsh: true });
    expect(await repoReader().manifestAt('git+ssh://git@git.example.invalid/acme/dsh.git', both)).toEqual({ ok: true, name: 'dsh-only', version: '0.3.0' });
  });

  it('says in one line that a repository that is gone, one that refuses this server, and a commit that is not there could not be read', async () => {
    process.env.GIT_SSH_COMMAND = script('gone.sh', 'echo "ERROR: Repository not found." >&2\nexit 128\n');
    expect(await repoReader().manifestAt(address, commit)).toEqual({ ok: false, why: 'git ls-remote failed: ERROR: Repository not found.' });
    process.env.GIT_SSH_COMMAND = script('private.sh', 'echo "git@git.example.invalid: Permission denied (publickey)." >&2\nexit 255\n');
    expect(await repoReader().manifestAt(address, commit)).toMatchObject({ ok: false, why: expect.stringContaining('Permission denied') });
    process.env.GIT_SSH_COMMAND = script('serve2.sh', serve);
    const read = await repoReader().manifestAt(address, 'a'.repeat(40));
    expect(read).toMatchObject({ ok: false, why: expect.stringContaining('git fetch failed') });
  });

  it('a host that takes the connection and never answers is given up after the limit, with a line that says so', async () => {
    process.env.GIT_SSH_COMMAND = script('hang.sh', 'exec sleep 20\n');
    const started = Date.now();
    const read = await repoReader({ readLimitMs: 1000 }).manifestAt(address, commit);
    expect(read).toEqual({ ok: false, why: 'the repository did not answer within 1 s' });
    expect(Date.now() - started).toBeLessThan(5000);
  });
});
