// Donors: cordis-accounts@bf7414f packages/variant-self-hosted/src/dev.ts (the self-hosted service with the mock providers, started as a child process on loopback port 0, which prints one JSON line with its address) and packages/mock-providers/src/cli.ts (the mock npm registry serving one package tarball); packages/demo/src/flows.ts `social` and `approveDevice` (the person's half of the device sign-in over HTTP with a cookie jar and no browser); packages/agency/bundle/tests/helper.ts for the sandbox and the way a child is killed when the suite ends.
// Changed: new file. It starts the real account service of services/accounts (not the fake of packages/agency/account/tests/helpers.ts) and the mock registry, in a scratch folder, and gives a suite the person's half of `agency login`. No suite starts it now: the restore suite of proof line 10, which did, went with the restore; it stays for a runtime suite of the plugin list against the real service and the mock registry. Nothing is deployed and no real provider is contacted: the sign-in goes through the mock GitHub the service starts, as the fixture person `ada`.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../../../', import.meta.url))
const service = join(root, 'services', 'accounts')

export interface Stack {
  /** The account service's address. */
  url: string
  /** The mock npm registry's address; it serves `@cordis-accounts/chain-greeter` 1.0.0. */
  registry: string
  scratch: string
  stop(): Promise<void>
}

/** A child's first line of standard output that holds JSON, parsed. */
function firstJson(child: ChildProcess, what: string): Promise<Record<string, any>> {
  return new Promise((resolve, reject) => {
    let text = ''
    let said = ''
    child.stderr!.on('data', (chunk: Buffer) => { said += chunk.toString('utf8') })
    child.stdout!.on('data', (chunk: Buffer) => {
      text += chunk.toString('utf8')
      for (const line of text.split('\n')) {
        if (!line.startsWith('{')) continue
        try { resolve(JSON.parse(line) as Record<string, any>); return } catch { /* a partial line */ }
      }
    })
    child.once('exit', code => { reject(new Error(`${what} exited ${String(code)} before it said where it listens:\n${text}${said}`)) })
  })
}

async function end(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return
  const done = new Promise<void>(resolve => child.once('exit', () => { resolve() }))
  child.kill('SIGTERM')
  const timer = setTimeout(() => { child.kill('SIGKILL') }, 5000)
  await done
  clearTimeout(timer)
}

/**
 * The account service (self-hosted variant, SQLite, the mock GitHub and Google) and the mock registry, both on loopback.
 * @param fixture - the folder of the one package the registry serves.
 * @returns the stack; `stop` ends both and removes the scratch folder.
 */
export async function startStack(fixture: string): Promise<Stack> {
  if (!existsSync(join(service, 'node_modules'))) {
    throw new Error('the account service is not installed: run `pnpm install --frozen-lockfile` in services/accounts (./check-runtime does)')
  }
  const scratch = mkdtempSync(join(realpathSync('/tmp'), 'agp-svc-'))
  const run = join(scratch, 'run')
  const home = join(scratch, 'home')
  for (const dir of [run, home]) mkdirSync(dir, { recursive: true, mode: 0o700 })
  // The registry's package is a tarball of the fixture, packed as npm packs: one `package/` folder.
  const stage = join(scratch, 'pack')
  cpSync(fixture, join(stage, 'package'), { recursive: true })
  const tarball = join(scratch, 'chain-greeter-1.0.0.tgz')
  execFileSync('tar', ['-czf', tarball, '-C', stage, 'package'])
  const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, '.config'), XDG_DATA_HOME: join(home, '.local', 'share'), XDG_STATE_HOME: join(home, '.local', 'state'), XDG_CACHE_HOME: join(home, '.cache') }
  const children: ChildProcess[] = []
  const stop = async (): Promise<void> => {
    for (const child of children.splice(0).reverse()) await end(child)
    rmSync(scratch, { recursive: true, force: true })
  }
  try {
    const mocks = spawn(process.execPath, [join(service, 'packages', 'mock-providers', 'src', 'cli.ts'), '--registry-port', '0', '--package', tarball], { cwd: join(service, 'packages', 'mock-providers'), env, stdio: ['ignore', 'pipe', 'pipe'] })
    children.push(mocks)
    const registry = ((await firstJson(mocks, 'the mock registry')).registry as { url: string }).url
    const dev = spawn(process.execPath, [join(service, 'packages', 'variant-self-hosted', 'src', 'dev.ts')], {
      cwd: join(service, 'packages', 'variant-self-hosted'),
      env: { ...env, CA_PROVIDERS: 'mock', CA_HOST: '127.0.0.1', CA_PORT: '0', CA_MOCK_GITHUB_PORT: '0', CA_MOCK_GOOGLE_PORT: '0', CA_DATABASE: 'sqlite', CA_BLOBS: 'db', CA_RUN_DIR: run, CA_SIGNIN_ALLOWLIST: 'open', CA_GOOGLE_SIGNIN: 'waitlist' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    children.push(dev)
    const url = (await firstJson(dev, 'the account service')).url as string
    writeFileSync(join(scratch, 'stack.json'), JSON.stringify({ url, registry }))
    return { url, registry, scratch, stop }
  } catch (error) {
    await stop()
    throw error
  }
}

/** Cookies, as a browser keeps them. */
class Jar {
  readonly cookies = new Map<string, string>()
  store(res: Response): void {
    for (const cookie of res.headers.getSetCookie()) {
      const [pair = ''] = cookie.split(';')
      const at = pair.indexOf('=')
      const name = pair.slice(0, at).trim()
      const value = pair.slice(at + 1).trim()
      if (value === '' || /max-age=0/i.test(cookie)) this.cookies.delete(name)
      else this.cookies.set(name, value)
    }
  }
  header(): string { return [...this.cookies].map(([key, value]) => `${key}=${value}`).join('; ') }
}

async function call(base: string, path: string, jar: Jar, body?: unknown): Promise<{ status: number; location: string; body: any }> {
  const headers = new Headers({ origin: base })
  if (jar.cookies.size > 0) headers.set('cookie', jar.header())
  if (body !== undefined) headers.set('content-type', 'application/json')
  const res = await fetch(new URL(path, base), { method: body === undefined ? 'GET' : 'POST', headers, ...body === undefined ? {} : { body: JSON.stringify(body) }, redirect: 'manual' })
  jar.store(res)
  const text = await res.text()
  let json: any = text
  try { json = text === '' ? null : JSON.parse(text) } catch { /* not JSON */ }
  return { status: res.status, location: res.headers.get('location') ?? '', body: json }
}

/**
 * What a person does in a browser when `agency login` prints an address: sign in to the service through GitHub (the mock one, as the
 * fixture person `person`), open the address, and approve the code.
 * @param address - the address `agency login` printed; it carries the user code.
 */
export async function approveInBrowser(address: string, person = 'ada'): Promise<void> {
  const url = new URL(address)
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) throw new Error(`not a loopback address: ${address}`)
  const userCode = url.searchParams.get('user_code')
  if (userCode === null) throw new Error(`no user code in ${address}`)
  const base = url.origin
  const jar = new Jar()
  const start = await call(base, '/api/auth/sign-in/social', jar, { provider: 'github', callbackURL: '/' })
  if (start.status !== 200 || typeof start.body?.url !== 'string') throw new Error(`the sign-in did not start: ${String(start.status)}`)
  const authorize = new URL(start.body.url as string)
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(authorize.hostname)) throw new Error(`the provider is not on loopback: ${authorize.origin}`)
  authorize.searchParams.set('user', person)
  const picked = await fetch(authorize, { redirect: 'manual' })
  await picked.arrayBuffer()
  const back = new URL(picked.headers.get('location') ?? '', base)
  if (back.origin !== base) throw new Error(`the callback left the service: ${back.origin}`)
  const done = await call(base, back.pathname + back.search, jar)
  if (done.status < 300 || done.status >= 400 || /error=/.test(done.location)) throw new Error(`the provider callback was refused: ${String(done.status)} ${done.location}`)
  await call(base, `/api/auth/device?user_code=${encodeURIComponent(userCode)}`, jar)
  const approved = await call(base, '/api/auth/device/approve', jar, { userCode })
  if (approved.status !== 200) throw new Error(`the approval was refused: ${String(approved.status)}`)
}
