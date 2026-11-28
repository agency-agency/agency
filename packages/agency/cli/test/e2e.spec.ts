import { afterEach, describe, expect, it } from 'vitest'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../../../..')
const bin = join(repo, 'bin', 'agency')

const children: ChildProcess[] = []
let root = ''
let serveChild: ChildProcess | undefined
let socketPath = ''
let serveStderr = ''

afterEach(() => {
  for (const child of children) {
    try { child.kill('SIGTERM') } catch {}
  }
  children.length = 0
  serveChild = undefined
  serveStderr = ''
  if (root) {
    rmSync(root, { recursive: true, force: true })
    root = ''
  }
  socketPath = ''
})

function spawnBin(argv: string[], extraEnv: Record<string, string> = {}): ChildProcess {
  const child = spawn(bin, argv, {
    env: { PATH: process.env.PATH ?? '', ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  children.push(child)
  return child
}

function runBin(argv: string[], extraEnv: Record<string, string> = {}): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawnBin(argv, extraEnv)
    let stdout = ''
    let stderr = ''
    child.stdout!.on('data', (chunk: Buffer) => { stdout += chunk.toString() })
    child.stderr!.on('data', (chunk: Buffer) => { stderr += chunk.toString() })
    child.on('exit', (code: number | null) => { resolve({ code: code ?? 1, stdout, stderr }) })
  })
}

/** Wait for the serve socket file to exist, failing if the serve child exits first. */
function waitForSocket(timeoutMs = 20_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs
    const poll = (): void => {
      if (existsSync(socketPath)) { resolve(); return }
      if (serveChild !== undefined && serveChild.exitCode !== null && serveChild.signalCode === null) {
        reject(new Error(`serve exited ${serveChild.exitCode} before the socket appeared:\n${serveStderr}`))
        return
      }
      if (Date.now() > deadline) { reject(new Error(`socket never appeared at ${socketPath}:\n${serveStderr}`)); return }
      setTimeout(poll, 50)
    }
    poll()
  })
}

/** Wait for a substring to appear on the serve child's stderr. */
function waitForStderr(pattern: string, timeoutMs = 20_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs
    const poll = (): void => {
      if (serveStderr.includes(pattern)) { resolve(); return }
      if (serveChild !== undefined && serveChild.exitCode !== null && serveChild.signalCode === null) {
        reject(new Error(`serve exited ${serveChild.exitCode} before ${pattern}:\n${serveStderr}`))
        return
      }
      if (Date.now() > deadline) { reject(new Error(`timed out waiting for ${pattern}:\n${serveStderr}`)); return }
      setTimeout(poll, 50)
    }
    poll()
  })
}

describe('agency e2e: the one binary, run as the core', () => {
  it('--version prints agency <version> and exits 0', async () => {
    const base = tmpdir()
    root = mkdtempSync(join(base.length > 60 ? '/tmp' : base, 'agency-core-e2e-XXXXXX'))
    const { code, stdout } = await runBin(['--version'])
    expect(code).toBe(0)
    expect(stdout).toBe('agency 0.1.0\n')
  })

  it('plugin new creates a plugin directory and exits 0', async () => {
    const base = tmpdir()
    root = mkdtempSync(join(base.length > 60 ? '/tmp' : base, 'agency-core-e2e-XXXXXX'))
    const dir = join(root, 'plugins')
    const { code, stdout } = await runBin(['plugin', 'new', 'demo-plugin', '--dir', dir])
    expect(code).toBe(0)
    expect(stdout).toBe(`created ${join(dir, 'demo-plugin')}\n`)
    expect(existsSync(join(dir, 'demo-plugin', 'package.json'))).toBe(true)
  })

  it('plugin new with --kind service creates a service plugin', async () => {
    const base = tmpdir()
    root = mkdtempSync(join(base.length > 60 ? '/tmp' : base, 'agency-core-e2e-XXXXXX'))
    const dir = join(root, 'plugins')
    const { code } = await runBin(['plugin', 'new', 'demo-service', '--kind', 'service', '--dir', dir])
    expect(code).toBe(0)
    expect(existsSync(join(dir, 'demo-service', 'src', 'index.ts'))).toBe(true)
  })

  it('plugin new rejects a missing name with a non-zero exit', async () => {
    const base = tmpdir()
    root = mkdtempSync(join(base.length > 60 ? '/tmp' : base, 'agency-core-e2e-XXXXXX'))
    const { code, stderr } = await runBin(['plugin', 'new'])
    expect(code).not.toBe(0)
    expect(stderr.length).toBeGreaterThan(0)
  })

  it('serve boots, lists two agencies, shows 10 active rows, serves commands, then SIGTERM removes the socket', async () => {
    const base = tmpdir()
    root = mkdtempSync(join(base.length > 60 ? '/tmp' : base, 'agency-core-e2e-XXXXXX'))

    // AGENCY_FLOOR_HOME and AGENCY_FLOOR_SOCKET (the one scheme the floor and the core share) must both live inside the temp dir.
    const floorHome = join(root, 'floor-home')
    socketPath = join(root, 'core.sock')
    if (!floorHome.startsWith(`${root}/`)) throw new Error(`AGENCY_FLOOR_HOME ${floorHome} is not inside ${root}`)
    if (!socketPath.startsWith(`${root}/`)) throw new Error(`AGENCY_FLOOR_SOCKET ${socketPath} is not inside ${root}`)

    // Temp agencies tree containing two .agency folders.
    const agenciesTree = join(root, 'agencies')
    mkdirSync(join(agenciesTree, 'alpha', '.agency'), { recursive: true, mode: 0o700 })
    mkdirSync(join(agenciesTree, 'beta', '.agency'), { recursive: true, mode: 0o700 })

    // Temp profile: @agency/bundle-core bundle, cordis.patch.yml patches agencies.config.home.
    const profileDir = join(root, 'profile')
    mkdirSync(profileDir, { recursive: true })
    writeFileSync(join(profileDir, 'package.json'), JSON.stringify({
      private: true,
      type: 'module',
      agency: { profile: { bundles: ['@agency/bundle-core'] } },
    }))
    writeFileSync(join(profileDir, 'cordis.patch.yml'), [
      '- id: agencies',
      `  config: { home: ${JSON.stringify(agenciesTree)} }`,
    ].join('\n'))

    // Spawn serve with both env vars isolated inside the temp dir.
    serveChild = spawnBin(['serve', '--profile', profileDir], {
      AGENCY_FLOOR_HOME: floorHome,
      AGENCY_FLOOR_SOCKET: socketPath,
    })
    serveChild.stderr!.on('data', (chunk: Buffer) => { serveStderr += chunk.toString() })

    await waitForSocket()
    await waitForStderr('serving profile')
    expect(serveStderr).toMatch(/serving profile/)

    // agencies ls --json: two agencies discovered under the temp tree.
    const agencies = await runBin(['agencies', 'ls', '--json', '--socket', socketPath])
    expect(agencies.code).toBe(0)
    const agenciesBody = JSON.parse(agencies.stdout) as { columns: string[]; rows: string[][] }
    expect(agenciesBody.rows.map((row) => row[0]).sort()).toEqual(['alpha', 'beta'])

    // tree --json: 10 active loader rows.
    const tree = await runBin(['tree', '--json', '--socket', socketPath])
    expect(tree.code).toBe(0)
    const treeBody = JSON.parse(tree.stdout) as { columns: string[]; rows: string[][] }
    const activeRows = treeBody.rows.filter((row) => row[3] === 'active' && row[0] !== 'include')
    expect(activeRows.length).toBe(10)

    // commands ls: the command table is reachable over the socket.
    const commands = await runBin(['commands', 'ls', '--socket', socketPath])
    expect(commands.code).toBe(0)

    // SIGTERM the serve child; the socket file must be gone after exit.
    const exitPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((done) => {
      serveChild!.on('exit', (code, signal) => done({ code, signal }))
    })
    serveChild!.kill('SIGTERM')
    const { code, signal } = await exitPromise
    expect(code).toBe(0)
    expect(signal).toBeNull()
    expect(existsSync(socketPath)).toBe(false)
  }, 60_000)
})
