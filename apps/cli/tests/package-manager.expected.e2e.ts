/**
 * Built-launcher acceptance for the pnpm that the installation hands to the plugin manager.
 * Donor: apps/desktop-host/src/index.ts:63-73 at deepseek-harness 841f76d3, which supplies `packageManager`
 * to the launcher; style and helpers follow plugin-compatibility.expected.e2e.ts.
 */
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execa } from 'execa'
import { expect, it, onTestFinished } from 'vitest'

const bin = fileURLToPath(new URL('../lib/bin.js', import.meta.url))

function scratch(): string {
  const home = mkdtempSync(join(tmpdir(), 'agency-package-manager-cli-'))
  onTestFinished(() => { rmSync(home, { recursive: true, force: true }) })
  return home
}

const plugin = (home: string, env: Record<string, string>) => execa(
  process.execPath, ['--expose-internals', bin, 'plugin', '--profile', 'pm', 'why', 'nothing'],
  { cwd: home, env: { AGENCY_HOME: home, ...env }, extendEnv: false, reject: false, timeout: 60_000 },
)

it('runs the pnpm named by AGENCY_PNPM on this Node, with --expose-internals', async () => {
  const home = scratch()
  const pnpm = join(home, 'fake-pnpm.mjs')
  writeFileSync(pnpm, 'console.log(`FAKE_PNPM_FROM_ENV ${process.execArgv.join(",")} ${process.argv.slice(2).join(" ")}`)\n')
  const result = await plugin(home, { AGENCY_PNPM: pnpm, PATH: '' })
  expect(result.stdout).toContain('FAKE_PNPM_FROM_ENV --expose-internals ')
  expect(result.stdout).toContain(' why nothing')
})

it('runs pnpm from PATH when AGENCY_PNPM is unset', async () => {
  const home = scratch()
  const dir = join(home, 'path')
  mkdirSync(dir)
  writeFileSync(join(dir, 'pnpm'), '#!/bin/sh\necho "FAKE_PNPM_FROM_PATH $*"\n')
  chmodSync(join(dir, 'pnpm'), 0o755)
  const result = await plugin(home, { PATH: dir })
  expect(result.stdout).toContain('FAKE_PNPM_FROM_PATH')
  expect(result.stdout).toContain('why nothing')
})
