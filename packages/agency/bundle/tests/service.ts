// Donors: cordis-accounts@bf7414f packages/variant-self-hosted/src/dev.ts (the self-hosted service with the mock providers, started as a child process on loopback port 0, which prints one JSON line with its address) and packages/mock-providers/src/cli.ts (the mock npm registry serving package tarballs); packages/demo/src/flows.ts `social` and `approveDevice` (the person's half of the device sign-in over HTTP with a cookie jar and no browser); packages/agency/bundle/tests/helper.ts for the sandbox and the way a child is killed when the suite ends.
// Changed: new file. It starts the real account service of services/accounts (not the fake of packages/agency/account/tests/helpers.ts) and the mock registry, in a scratch folder, and gives a suite what a person does in a browser: sign in with the mock GitHub or the mock Google (as a fixture person such as `ada`), approve a device code, link the other provider, take over an empty account, remove a server, delete the account. Used by the line 10 sync suite. Nothing is deployed and no real provider is contacted. The variant is one switch, `AGENCY_ACCOUNTS_VARIANT`: `self-hosted` (the default) or `cloudflare`, the Worker under `wrangler dev --local` (services/accounts/packages/variant-cloudflare/scripts/dev.ts) with a local D1 made by its migration, the Durable Object, the rate-limit binding and a file of Cloudflare's request metadata; the approval page's Deny (`deny`). `lapse` ends a server's sign-in as six months unused would, in the service's own database (SQLite, or the local D1 through the package's wrangler).
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../../../', import.meta.url))
const service = join(root, 'services', 'accounts')

/** The variants of the account service a suite can start. */
export const VARIANTS = ['self-hosted', 'cloudflare'] as const
export type Variant = typeof VARIANTS[number]

/**
 * The variant `startStack` starts, chosen by `AGENCY_ACCOUNTS_VARIANT`: `self-hosted` (the default; Node and SQLite) or `cloudflare`
 * (the Worker as `wrangler dev --local` builds and runs it in workerd, with a local D1 database made by applying the migrations,
 * the Durable Object and the rate-limit binding).
 */
export function variant(): Variant {
  const chosen = process.env.AGENCY_ACCOUNTS_VARIANT ?? ''
  if (chosen === '') return 'self-hosted'
  if (!(VARIANTS as readonly string[]).includes(chosen)) throw new Error(`AGENCY_ACCOUNTS_VARIANT must be one of ${VARIANTS.join(', ')}, not ${chosen}`)
  return chosen as Variant
}

/** Where a request is, as the service records it: Cloudflare's rough location of the client's address. */
export interface Location { city?: string; region?: string; country?: string }

/** Cloudflare's request metadata the local runtime gives every request to the Worker (in place of the edge's), as the location it names. */
const LOCAL_LOCATION: Location = { city: 'Lisbon', region: 'Lisbon', country: 'PT' }

export interface Stack {
  variant: Variant
  /** The account service's address. */
  url: string
  /** The location the service records for a request from this machine: Cloudflare's, on the Worker; none when self-hosted. */
  location: Location | null
  /** The mock npm registry's address; it serves one tarball of each fixture handed to `startStack`. */
  registry: string
  scratch: string
  /**
   * Ends a server's sign-in as six months without use would: the expiry the auth layer keeps and the account's view of it both
   * pass, nothing else changes. It writes the service's database, as a person running the service could.
   * @param token - the server's credential, as its credentials file holds it.
   */
  lapse(token: string): Promise<void>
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
 * The account service (the variant `variant()` names, with the mock GitHub and Google) and the mock registry, all on loopback.
 * @param fixtures - the folders of the packages the registry serves, each packed as npm packs.
 * @returns the stack; `stop` ends both and removes the scratch folder.
 */
export async function startStack(...fixtures: string[]): Promise<Stack> {
  if (!existsSync(join(service, 'node_modules'))) {
    throw new Error('the account service is not installed: run `pnpm install --frozen-lockfile` in services/accounts (./check-runtime does)')
  }
  const scratch = mkdtempSync(join(realpathSync('/tmp'), 'agp-svc-'))
  const run = join(scratch, 'run')
  const home = join(scratch, 'home')
  for (const dir of [run, home]) mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tarballs: string[] = []
  fixtures.forEach((fixture, i) => {
    const stage = join(scratch, `pack-${String(i)}`)
    cpSync(fixture, join(stage, 'package'), { recursive: true })
    const tarball = join(scratch, `package-${String(i)}.tgz`)
    execFileSync('tar', ['-czf', tarball, '-C', stage, 'package'])
    tarballs.push(tarball)
  })
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, '.config'), XDG_DATA_HOME: join(home, '.local', 'share'), XDG_STATE_HOME: join(home, '.local', 'state'), XDG_CACHE_HOME: join(home, '.cache') }
  const children: ChildProcess[] = []
  const stop = async (): Promise<void> => {
    for (const child of children.splice(0).reverse()) await end(child)
    rmSync(scratch, { recursive: true, force: true })
  }
  const which = variant()
  try {
    const mocks = spawn(process.execPath, [join(service, 'packages', 'mock-providers', 'src', 'cli.ts'), '--registry-port', '0', ...tarballs.flatMap(tarball => ['--package', tarball])], { cwd: join(service, 'packages', 'mock-providers'), env, stdio: ['ignore', 'pipe', 'pipe'] })
    children.push(mocks)
    const said = await firstJson(mocks, 'the mock registry') as { registry: { url: string }; google: { issuer: string }; github: { url: string } }
    const registry = said.registry.url
    const metadata = join(scratch, 'cf.json')
    if (which === 'cloudflare') writeFileSync(metadata, JSON.stringify(LOCAL_LOCATION))
    const dev = which === 'cloudflare'
      // The Worker under workerd with its local D1, Durable Object and rate-limit binding, the mock Google and GitHub above, the scheduled
      // trigger served at /__scheduled, and Cloudflare's request metadata read from a file here (the local runtime would fetch it otherwise).
      ? spawn(process.execPath, [join(service, 'packages', 'variant-cloudflare', 'scripts', 'dev.ts'), '--test-scheduled'], {
          cwd: join(service, 'packages', 'variant-cloudflare'),
          env: { ...env, CA_PROVIDERS: 'mock', PORT: '0', CA_STATE_DIR: run, MOCK_GOOGLE_ISSUER: said.google.issuer, MOCK_GITHUB_URL: said.github.url, CLOUDFLARE_CF_FETCH_PATH: metadata },
          stdio: ['ignore', 'pipe', 'pipe'],
        })
      : spawn(process.execPath, [join(service, 'packages', 'variant-self-hosted', 'src', 'dev.ts')], {
          cwd: join(service, 'packages', 'variant-self-hosted'),
          env: { ...env, CA_PROVIDERS: 'mock', CA_HOST: '127.0.0.1', CA_PORT: '0', CA_MOCK_GITHUB_PORT: '0', CA_MOCK_GOOGLE_PORT: '0', CA_RUN_DIR: run },
          stdio: ['ignore', 'pipe', 'pipe'],
        })
    children.push(dev)
    const url = (await firstJson(dev, 'the account service')).url as string
    const lapse = async (token: string): Promise<void> => {
      const quoted = (value: string): string => `'${value.replace(/'/g, "''")}'`
      // The bearer is the auth layer's session token, signed after a dot.
      const session = `(select id from session where token = ${quoted(token.split('.')[0]!)})`
      const past = quoted(new Date(Date.now() - 60_000).toISOString())
      const view = which === 'cloudflare'
        ? `update ca_sessions set data = json_set(data, '$.expiresAt', ${past}) where id = ${session}`
        : `update ca_session set expires_at = ${past} where id = ${session}`
      for (const statement of [view, `update session set "expiresAt" = ${past} where id = ${session}`]) await database(which, run, statement)
    }
    return { variant: which, url, location: which === 'cloudflare' ? LOCAL_LOCATION : null, registry, scratch, lapse, stop }
  } catch (error) {
    await stop()
    throw error
  }
}

/** Runs one statement on the database of the service `startStack` started (its run folder is `run`). */
async function database(which: Variant, run: string, statement: string): Promise<void> {
  if (which === 'self-hosted') {
    const { DatabaseSync } = await import('node:sqlite')
    const db = new DatabaseSync(join(run, 'accounts.sqlite'))
    try {
      db.exec('PRAGMA busy_timeout = 5000;')
      db.prepare(statement).run()
    } finally {
      db.close()
    }
    return
  }
  // The local D1 database `wrangler dev` serves, through the package's own wrangler; no Cloudflare account is used.
  const cloudflare = join(service, 'packages', 'variant-cloudflare')
  const env: NodeJS.ProcessEnv = { ...process.env, WRANGLER_SEND_METRICS: 'false' }
  for (const key of ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID', 'CF_API_TOKEN', 'CF_ACCOUNT_ID']) delete env[key]
  execFileSync(process.execPath, [join(cloudflare, 'node_modules', 'wrangler', 'bin', 'wrangler.js'), 'd1', 'execute', 'DB', '--local', '--persist-to', join(run, 'bindings'), '--config', join(run, 'runtime', 'wrangler.toml'), '--command', statement], { cwd: cloudflare, env, stdio: ['ignore', 'pipe', 'pipe'] })
}

const LOOPBACK = ['127.0.0.1', 'localhost', '[::1]']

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

export interface Answer { status: number; location: string; body: any; headers: Headers }

/**
 * A person's browser: one cookie jar and the requests a page of the account service makes. Every request carries the service's own
 * origin, as a page of the service sends it.
 */
export class Browser {
  private readonly jar = new Jar()
  constructor(readonly base: string) {}

  /** One request with this browser's cookies. */
  async send(method: string, path: string, body?: unknown): Promise<Answer> {
    const headers = new Headers({ origin: this.base })
    if (this.jar.cookies.size > 0) headers.set('cookie', this.jar.header())
    if (body !== undefined) headers.set('content-type', 'application/json')
    const res = await fetch(new URL(path, this.base), { method, headers, ...body === undefined ? {} : { body: JSON.stringify(body) }, redirect: 'manual' })
    this.jar.store(res)
    const text = await res.text()
    let json: any = text
    try { json = text === '' ? null : JSON.parse(text) } catch { /* not JSON */ }
    return { status: res.status, location: res.headers.get('location') ?? '', body: json, headers: res.headers }
  }
  get(path: string): Promise<Answer> { return this.send('GET', path) }
  post(path: string, body: unknown = {}): Promise<Answer> { return this.send('POST', path, body) }
  delete(path: string): Promise<Answer> { return this.send('DELETE', path) }

  /**
   * Sign in through a provider's page (the mock one, as the fixture person `person`), as the sign-in page and the account page do it.
   * @param start - the path that starts it: the sign-in, or the link of another provider.
   * @returns where the service sent the browser at the end (a path of the service, with `?error=` when it refused).
   */
  private async throughProvider(start: string, provider: 'github' | 'google', person: string): Promise<string> {
    const began = await this.post(start, { provider, callbackURL: '/', errorCallbackURL: '/' })
    if (began.status !== 200 || typeof began.body?.url !== 'string') throw new Error(`${start} did not start: ${String(began.status)} ${JSON.stringify(began.body)}`)
    const authorize = new URL(began.body.url as string)
    if (!LOOPBACK.includes(authorize.hostname)) throw new Error(`the provider is not on loopback: ${authorize.origin}`)
    authorize.searchParams.set('user', person)
    const picked = await fetch(authorize, { redirect: 'manual' })
    await picked.arrayBuffer()
    const back = new URL(picked.headers.get('location') ?? '', this.base)
    if (back.origin !== this.base) throw new Error(`the callback left the service: ${back.origin}`)
    const done = await this.get(back.pathname + back.search)
    if (done.status < 300 || done.status >= 400) throw new Error(`the provider callback answered ${String(done.status)}`)
    return done.location
  }

  /** Sign in with GitHub or Google; throws unless the service let the person in. */
  async signIn(provider: 'github' | 'google', person: string): Promise<void> {
    const end = await this.throughProvider('/api/auth/sign-in/social', provider, person)
    if (/error=/.test(end)) throw new Error(`the sign-in was refused: ${end}`)
  }

  /** The account page's "link": the signed-in person joins another provider. Returns where the service sent the browser. */
  link(provider: 'github' | 'google', person: string): Promise<string> {
    return this.throughProvider('/api/auth/link-social', provider, person)
  }

  /** The approval page: look the code up (what the page shows), then approve it. Returns what the lookup showed. */
  approve(userCode: string): Promise<Record<string, any>> {
    return this.answer(userCode, 'approve')
  }

  /** The approval page's Deny: look the code up, then deny it. Returns what the lookup showed. */
  deny(userCode: string): Promise<Record<string, any>> {
    return this.answer(userCode, 'deny')
  }

  private async answer(userCode: string, choice: 'approve' | 'deny'): Promise<Record<string, any>> {
    const shown = await this.get(`/api/auth/device?user_code=${encodeURIComponent(userCode)}`)
    if (shown.status !== 200) throw new Error(`the code was not found: ${String(shown.status)}`)
    const answered = await this.post(`/api/auth/device/${choice}`, { userCode })
    if (answered.status !== 200) throw new Error(`the ${choice} was refused: ${String(answered.status)}`)
    return shown.body as Record<string, any>
  }
}

/** The user code in the address `agency login` printed, on loopback only. */
export function userCodeOf(address: string): string {
  const url = new URL(address)
  if (!LOOPBACK.includes(url.hostname)) throw new Error(`not a loopback address: ${address}`)
  const code = url.searchParams.get('user_code')
  if (code === null) throw new Error(`no user code in ${address}`)
  return code
}

/** A server that is not agency: the device-code sign-in over HTTP, to give an account a server and its credential without a core. */
export async function httpDevice(base: string, browser: Browser, hostname: string): Promise<{ token: string; deviceId: string }> {
  const code = await (await fetch(new URL('/api/auth/device/code', base), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_id: 'cordis-host', scope: 'device', hostname }) })).json() as { device_code: string; user_code: string }
  await browser.approve(code.user_code)
  const token = await (await fetch(new URL('/api/auth/device/token', base), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: code.device_code, client_id: 'cordis-host' }) })).json() as { access_token: string }
  const registered = await fetch(new URL('/v1/devices/register', base), { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token.access_token}` }, body: JSON.stringify({ schema: 'device-capability/1', platform: 'linux', arch: 'x86_64', dshVersion: 'test', nodeVersion: process.version, capabilities: ['plugins.install', 'device-code.signin'], requiresDomicile: [], unavailableOnPlatform: [], reportedAt: new Date().toISOString().replace(/\.\d+Z$/, 'Z'), provenance: 'declared' }) })
  const device = await registered.json() as { id: string }
  if (registered.status !== 201) throw new Error(`the device was not registered: ${String(registered.status)}`)
  return { token: token.access_token, deviceId: device.id }
}
