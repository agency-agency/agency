/** A Node that exposes internals only through `--expose-internals` still follows an edited package manifest. */
import { spawn } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, it } from 'vitest'

const cleanup: Array<() => void> = []
afterEach(() => { for (const dispose of cleanup.splice(0).reverse()) dispose() })

it('resolves the edited main of a linked package with --expose-internals alone', async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'dsh-hmr-expose-')))
  cleanup.push(() => { rmSync(root, { recursive: true, force: true }) })
  const child = spawn(process.execPath, [
    '--expose-internals',
    fileURLToPath(new URL('./fixtures/package-main-edit.mjs', import.meta.url)),
    root,
  ], { stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = '', stderr = ''
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk })
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk })
  const result = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (code, signal) => { resolve({ code, signal }) })
  })
  expect(result.signal, stderr).toBeNull()
  expect(result.code, stderr).toBe(0)
  expect(stdout).toBe('main follows the edited manifest\n')
})
