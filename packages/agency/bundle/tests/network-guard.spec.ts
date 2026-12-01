// Donor: scripts/test-proxy-environment.spec.ts, for the shape; agency's own otherwise. The trap of network-guard.ts, alone: it records what is asked of it, refuses, and the environment it
// gives sends every host but loopback to it.
import { createServer, request as httpRequest } from 'node:http'
import { connect, type AddressInfo } from 'node:net'
import { spawn } from 'node:child_process'
import { afterEach, expect, it } from 'vitest'
import { closedIndex } from './helper.ts'
import { describeAttempts, guardEnvironment, LOOPBACK, openTrap, type Trap } from './network-guard.ts'

let trap: Trap | undefined
afterEach(async () => { await trap?.close(); trap = undefined })

/** Run a child to its end without blocking this process: the trap is in it, and must answer while the child waits. */
function run(command: string, args: string[], env: NodeJS.ProcessEnv): Promise<{ status: number | null; stdout: string }> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { env, stdio: ['ignore', 'pipe', 'ignore'] })
    let stdout = ''
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8') })
    child.once('close', (status) => { resolve({ status, stdout }) })
  })
}

/** Ask the trap for `target` the way a client of an HTTP proxy does. */
function viaProxy(proxy: string, target: string): Promise<number | undefined> {
  const { port } = new URL(proxy)
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port: Number(port), method: 'GET', path: target, headers: { host: new URL(target).host } }, (res) => { res.resume(); resolve(res.statusCode) })
    req.once('error', reject)
    req.end()
  })
}

it('refuses a plain request with 502 and records what was asked for', async () => {
  trap = await openTrap()
  expect(await viaProxy(trap.url, 'http://raw.githubusercontent.com/agency-agency/agency/main/store/index.json')).toBe(502)
  expect(trap.seen).toEqual([{ method: 'GET', target: 'http://raw.githubusercontent.com/agency-agency/agency/main/store/index.json' }])
})

it('refuses and records a CONNECT, which is how an https address arrives', async () => {
  trap = await openTrap()
  const { port } = new URL(trap.url)
  const answer = await new Promise<string>((resolve) => {
    const socket = connect(Number(port), '127.0.0.1', () => { socket.write('CONNECT registry.npmjs.org:443 HTTP/1.1\r\nhost: registry.npmjs.org:443\r\n\r\n') })
    let text = ''
    socket.on('data', (chunk: Buffer) => { text += chunk.toString('utf8') })
    socket.on('close', () => { resolve(text) })
  })
  expect(answer).toMatch(/^HTTP\/1\.1 502 /)
  expect(trap.seen).toEqual([{ method: 'CONNECT', target: 'registry.npmjs.org:443' }])
})

it('binds a loopback port the system chose, not a fixed one', async () => {
  trap = await openTrap()
  const url = new URL(trap.url)
  expect(url.hostname).toBe('127.0.0.1')
  const second = await openTrap()
  try { expect(second.url).not.toBe(trap.url) } finally { await second.close() }
})

it('gives a child an environment in which a loopback stand-in is reached and any other host is sent to the trap', async () => {
  trap = await openTrap()
  const stand = createServer((_request, response) => { response.end('stand-in') })
  await new Promise<void>(resolve => stand.listen(0, '127.0.0.1', resolve))
  try {
    const port = (stand.address() as AddressInfo).port
    const env = { ...process.env, ...guardEnvironment(trap.url) }
    const script = `const g = async (u) => { try { const r = await fetch(u); return r.status + ':' + await r.text() } catch (e) { return 'error ' + String(e.cause?.message ?? e.message) } }
      Promise.all([g(process.argv[1]), g('http://example.invalid/x')]).then(r => console.log(JSON.stringify(r)))`
    const done = await run(process.execPath, ['-e', script, `http://127.0.0.1:${String(port)}/`], env)
    const [own, other] = JSON.parse(done.stdout) as [string, string]
    expect(own).toBe('200:stand-in')
    // Node's own fetch tunnels with CONNECT even for an http address; it fails, which is all a caller sees.
    expect(other).toMatch(/^error/)
    expect(trap.seen.map(a => a.target)).toEqual(['example.invalid:80'])
  } finally { stand.close() }
})

it('catches Git reaching an https address: the clone fails and the trap has the host', async () => {
  trap = await openTrap()
  const env = { ...process.env, ...guardEnvironment(trap.url), GIT_TERMINAL_PROMPT: '0' }
  const done = await run('git', ['ls-remote', 'https://github.com/agency-agency/agency.git'], env)
  expect(done.status).not.toBe(0)
  expect(trap.seen.map(a => a.target)).toEqual(['github.com:443'])
})

it('keeps every loopback spelling off the proxy and names the trap for every casing a client reads', () => {
  const env = guardEnvironment('http://127.0.0.1:1')
  for (const name of ['http_proxy', 'HTTP_PROXY', 'https_proxy', 'HTTPS_PROXY', 'all_proxy', 'ALL_PROXY']) expect(env[name]).toBe('http://127.0.0.1:1')
  for (const name of ['no_proxy', 'NO_PROXY']) expect(env[name]).toBe(LOOPBACK)
  expect(LOOPBACK.split(',')).toEqual(expect.arrayContaining(['localhost', '127.0.0.1', '::1']))
})

it('puts each attempt on its own line in the failure it raises', () => {
  expect(describeAttempts([{ method: 'GET', target: 'http://a/' }, { method: 'CONNECT', target: 'b:443' }])).toBe(
    'reached a host that is not loopback (tests never depend on a network):\n  GET http://a/\n  CONNECT b:443',
  )
})

it('closedIndex is an address on loopback that nothing answers, at a port the system chose, the same for the whole file', async () => {
  const address = await closedIndex()
  const url = new URL(address)
  expect(url.hostname).toBe('127.0.0.1')
  expect(url.pathname).toBe('/index.json')
  expect(['9', '80', '443', '8080']).not.toContain(url.port)
  expect(await closedIndex()).toBe(address)
  await expect(fetch(address)).rejects.toThrow()
})
