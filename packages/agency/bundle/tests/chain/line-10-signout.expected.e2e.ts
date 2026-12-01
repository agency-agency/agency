// Donors: line-10-sync.expected.e2e.ts in this folder (the real account service of services/accounts and the person's browser from ../service.ts, a home's settings file and its one-second heartbeat, `agency login` approved
// in that browser); cordis-accounts@8072e55 (origin/main) packages/host-plugin/test/host-plugin.test.ts (a revoked device signs the host out and keeps the plugins); the codes the service answers for a credential it no
// longer takes, as services/accounts/packages/app/src/app.ts sends them (`device_revoked`, `unauthorized`).
// Proof line 10 (README.md, "What is proved"), signing out: a server is signed out exactly when the service says its credential is gone, and says why: removed from the account (`device_revoked`), a sign-in
// that lapsed after six months unused, or an account that was deleted (`unauthorized`). Any other 401 (a page or a code from something between the server and the service) keeps the server signed in, and it
// picks up again once the service answers. The real `agency` launcher runs in a scratch home whose service address goes through a relay this suite starts, which passes every request on unless told to answer
// in the service's place. The variant follows AGENCY_ACCOUNTS_VARIANT, as in line-10-sync.
// A plugin from the mock registry is third-party, so a person's install of it is asked twice (`approved` of ../helper.ts); the account installs the plugins it holds by itself.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { SETTINGS_FILE } from '@agency-agency/account'
import { agency, approved, fixtures, login, closedIndex, useIndex, overlayPath, pause, sandbox, startCore, stopCore, until, verb, type Core } from '../helper.ts'
import { Browser, startStack, type Stack } from '../service.ts'

const GREETER = '@cordis-accounts/chain-greeter'
const REMOVED = 'This server was removed from the account. Log in again to add it back.'
const NOT_ACCEPTED = 'The account service no longer accepts this server\'s sign-in. Log in again.'
const NO_ANSWER = 'The account service did not answer. This host keeps working without it.'

/** What the relay answers in the service's place for a `/v1/` request, when told to. */
interface Instead { status: number; contentType: string; body: string }

/** A relay on loopback in front of the service: it passes every request on, or answers the `/v1/` ones itself with `instead`. */
interface Relay { url: string; instead: Instead | null; close(): Promise<void> }

async function relay(target: string): Promise<Relay> {
  const self: Relay = { url: '', instead: null, close: async () => undefined }
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => { chunks.push(chunk) })
    req.on('end', () => {
      const instead = self.instead
      if (instead !== null && (req.url ?? '').startsWith('/v1/')) {
        res.writeHead(instead.status, { 'content-type': instead.contentType })
        res.end(instead.body)
        return
      }
      const headers = new Headers()
      for (const [name, value] of Object.entries(req.headers)) {
        if (typeof value === 'string' && !['host', 'connection', 'content-length', 'transfer-encoding'].includes(name)) headers.set(name, value)
      }
      const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined
      void fetch(new URL(req.url ?? '/', target), { method: req.method ?? 'GET', headers, ...body === undefined ? {} : { body }, redirect: 'manual' })
        .then(async (answer) => {
          const out: Record<string, string> = {}
          answer.headers.forEach((value, name) => { if (!['content-encoding', 'content-length', 'transfer-encoding', 'connection'].includes(name)) out[name] = value })
          const bytes = Buffer.from(await answer.arrayBuffer())
          res.writeHead(answer.status, out)
          res.end(bytes)
        })
        .catch(() => { res.destroy() })
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  self.url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
  self.close = async () => {
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => { resolve() }))
  }
  return self
}

describe('line 10, signing out: a server is signed out exactly when the service says its credential is gone, and says why', () => {
  const f = sandbox()
  let stack: Stack
  let front: Relay
  let core: Core
  /** The person's browser, signed in with GitHub as `ada`. */
  let ada: Browser
  const refused: unknown[] = []

  /** `agency login` on the home, approved in the person's browser. */
  const signIn = async (person: Browser): Promise<void> => {
    const done = await login(f, { approve: (code) => { void person.approve(code).catch((error: unknown) => { refused.push(error) }) } })
    expect(refused).toEqual([])
    expect(done.status, done.stderr).toBe(0)
    await until(() => agency(f, 'status'), r => r.stdout.includes('Plugins: in sync'), 200)
  }
  /** The credential the home holds, or null once it holds none. */
  const credential = (): string | null => {
    const file = join(f.agencyHome, '.credentials.yaml')
    // The record is YAML, in block or in flow style (`{ sessionToken: …, accountId: … }`).
    return existsSync(file) ? /sessionToken:\s*["']?([^\s,"'}]+)/.exec(readFileSync(file, 'utf8'))?.[1] ?? null : null
  }
  /** What the service answers that credential, straight (not through the relay). */
  const answer = async (token: string): Promise<[number, unknown]> => {
    const res = await fetch(new URL('/v1/plugins', stack.url), { headers: { authorization: `Bearer ${token}` } })
    return [res.status, await res.json()]
  }
  // The core signs out, then records why: a `status` between the two says "Logged out." with no health check, so the wait is for both.
  const signedOut = (): ReturnType<typeof agency> => until(() => agency(f, 'status'), r => r.status === 1 && r.stdout.includes('# Health check'), 200)

  beforeAll(async () => {
    stack = await startStack(join(fixtures, 'registry-addon'))
    front = await relay(stack.url)
    mkdirSync(f.agencyHome, { recursive: true })
    writeFileSync(join(f.agencyHome, SETTINGS_FILE), JSON.stringify({ serviceUrl: front.url }))
    useIndex(f, await closedIndex())
    writeFileSync(overlayPath(f), '- id: cordis-accounts\n  config:\n    heartbeatMs: 1000\n')
    core = await startCore(f)
    ada = new Browser(stack.url)
    await ada.signIn('github', 'ada')
  })
  afterAll(async () => {
    await stopCore(core, 'SIGKILL')
    await front?.close()
    await stack?.stop()
    f.destroy()
  })

  it('a 401 that is not the service\'s own word, a page or a code it does not send, keeps the server signed in; it picks up again once the service answers', async () => {
    await signIn(ada)
    const { result } = await approved(f, 'install_bundle', GREETER, '--registry', stack.registry)
    expect(result.status, result.stderr).toBe(0)
    const token = credential()
    expect(token).not.toBeNull()
    front.instead = { status: 401, contentType: 'text/html', body: '<html><body>Sign in to this network first.</body></html>' }
    const shown = await until(() => agency(f, 'status'), r => r.stdout.includes(NO_ANSWER), 200)
    expect(shown.status).toBe(0)
    expect(shown.stdout).toMatch(/^Signed in as ada-gh@github\.\n/)
    front.instead = { status: 401, contentType: 'application/json', body: '{"error":"invalid_token"}' }
    await pause(3000)
    expect(await agency(f, 'status')).toMatchObject({ status: 0, stdout: expect.stringMatching(/^Signed in as ada-gh@github\.\n[^]*# Health check:\n#     - The account service did not answer\./) })
    expect(credential()).toBe(token)
    front.instead = null
    // The heartbeat the service answers clears the health check, and then sends the install made while it did not answer: the
    // plugin list is in sync a moment after the health check is gone, once that write is answered.
    const back = await until(() => agency(f, 'status'), r => !r.stdout.includes('# Health check') && r.stdout.includes('Plugins: in sync'), 200)
    expect(back.status).toBe(0)
    expect(back.stdout).toMatch(/^Signed in as ada-gh@github\.\n[^]*Plugins: in sync/)
    expect(credential()).toBe(token)
  })

  it('a server removed on the account page hears device_revoked, is signed out, and says it was removed; its plugins stay', async () => {
    const token = credential()!
    expect((await answer(token))[0]).toBe(200)
    const devices = (await ada.get('/v1/devices')).body as { id: string; revokedAt?: string }[]
    const live = devices.filter(device => device.revokedAt === undefined)
    expect(live).toHaveLength(1)
    expect((await ada.post(`/v1/devices/${live[0]!.id}/revoke`, {})).status).toBe(200)
    expect(await answer(token)).toEqual([401, { error: 'device_revoked' }])
    expect((await signedOut()).stdout).toBe(`# Health check:\n#     - ${REMOVED}\n\nLogged out.\n`)
    expect(credential()).toBeNull()
    expect(await verb(f, 'chain.greeter')).toMatchObject({ greeting: 'hello from the account' })
  })

  it('a server whose sign-in lapsed after six months unused hears unauthorized, is signed out, and says the service no longer accepts it', async () => {
    await signIn(ada)
    const token = credential()!
    expect((await answer(token))[0]).toBe(200)
    await stack.lapse(token)
    expect(await answer(token)).toEqual([401, { error: 'unauthorized' }])
    expect((await signedOut()).stdout).toBe(`# Health check:\n#     - ${NOT_ACCEPTED}\n\nLogged out.\n`)
    expect(credential()).toBeNull()
    expect(await verb(f, 'chain.greeter')).toMatchObject({ greeting: 'hello from the account' })
  })

  it('a server of an account that was deleted hears unauthorized, is signed out, and says the service no longer accepts it', async () => {
    await signIn(ada)
    const token = credential()!
    expect((await answer(token))[0]).toBe(200)
    const fresh = new Browser(stack.url)
    await fresh.signIn('github', 'ada')
    expect((await fresh.delete('/v1/me')).status).toBe(200)
    expect(await answer(token)).toEqual([401, { error: 'unauthorized' }])
    expect((await signedOut()).stdout).toBe(`# Health check:\n#     - ${NOT_ACCEPTED}\n\nLogged out.\n`)
    expect(credential()).toBeNull()
    expect(await verb(f, 'chain.greeter')).toMatchObject({ greeting: 'hello from the account' })
  })
})
