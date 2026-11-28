// The chat plugins under the real launcher: `bin/agency serve` on a temp profile that lists `@factory-floor/bundle-chat`
// and inserts the command table, a store, a stand-in `hc` row (no core), the web server on 127.0.0.1 port 0 and a port
// probe, and turns the bundle's `chat-web` row on. The Loader resolves the bundle and the plugins from the CLI's
// dependencies; `chat-web` builds the page client into the chat state folder and mounts `/chat` on the web server. No hc
// core, no runtime directory, no fixed port.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../../../..')
const agency = join(repo, 'bin', 'agency')
const fixture = (file: string) => join(here, 'fixtures', file)

const root = mkdtempSync(join(tmpdir(), 'ff-chat-compose-'))
let child: ChildProcess | undefined
afterAll(() => {
  if (child && child.exitCode === null) child.kill('SIGKILL')
  rmSync(root, { recursive: true, force: true })
})

it('boots bundle-chat through the Loader with a stand-in hc, turns its chat-web row on and serves /chat on the web server', async () => {
  const profile = join(root, 'profile')
  const stateDir = join(root, 'state')
  mkdirSync(profile, { recursive: true })
  writeFileSync(join(profile, 'package.json'), JSON.stringify({
    private: true, type: 'module', agency: { profile: { bundles: ['@factory-floor/bundle-chat'] } },
  }))
  writeFileSync(join(profile, 'cordis.patch.yml'), `- insert:
    - id: logger
      name: '@deepseek-ai/cordis-plugin-logger-console'
    - id: commands
      name: '@agency/commands'
    - id: store
      name: '@factory-floor/store/plugin'
      config: { stateDir: '${stateDir}' }
    - id: hc
      name: ${fixture('fake-hc-plugin.ts')}
    - id: webserver
      name: '@factory-floor/webserver'
      config: { host: 127.0.0.1, port: 0 }
    - id: probe
      name: ${fixture('port-probe.ts')}
`)
  // bundle-chat's page row is off; a profile that wants the page turns it on (the layer's own row is patched, not repeated)
  writeFileSync(join(profile, 'cordis.patch.yml'), readFileSync(join(profile, 'cordis.patch.yml'), 'utf8') + `- id: chat-web
  disabled: false
`)
  child = spawn(agency, ['serve', '--profile', profile, '--require', 'chat', '--require', 'webserver'], {
    cwd: root,
    env: { PATH: process.env['PATH'] ?? '', HOME: root, AGENCY_NODE: process.execPath, AGENCY_FLOOR_HOME: join(root, 'home') },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let err = ''
  child.stderr!.on('data', (chunk: Buffer) => { err += chunk.toString() })
  child.stdout!.on('data', (chunk: Buffer) => { err += chunk.toString() })
  const exited = new Promise<number | null>((done) => child!.on('exit', (code) => done(code)))

  const port = await new Promise<number>((done, fail) => {
    const timer = setInterval(() => {
      const hit = /PROBE web port=(\d+)/.exec(err)
      // the page is mounted after the client build, which may come after the port is bound; the launcher says it
      // serves only after the plugin's apply returns, so under load that line can come later still (C13 saw it)
      if (hit && /chat page at \/chat\//.test(err) && /serving profile profile/.test(err)) { clearInterval(timer); done(Number(hit[1])) }
      if (child!.exitCode !== null) { clearInterval(timer); fail(new Error(`agency exited ${child!.exitCode}:\n${err}`)) }
    }, 50)
    setTimeout(() => { clearInterval(timer); fail(new Error(`no port and page in 50 s:\n${err}`)) }, 50_000)
  })
  expect(err).toMatch(/serving profile profile/)
  const base = `http://127.0.0.1:${port}`

  const workers = await fetch(`${base}/chat/api/workers`)
  expect(workers.status).toBe(200)
  expect(JSON.stringify(await workers.json())).toContain('"w1"')

  const page = await fetch(`${base}/chat/w1`)
  expect(page.status).toBe(200)
  expect(page.headers.get('content-security-policy')).toContain("default-src 'self'")
  const html = await page.text()
  const script = /src="(\/chat\/_\/[^"]+\.js)"/.exec(html)?.[1]
  expect(script, html).toBeDefined()
  expect((await fetch(`${base}${script}`)).status).toBe(200)
  expect(existsSync(join(stateDir, 'chat', 'client', 'manifest.json'))).toBe(true)

  child.kill('SIGTERM')
  expect(await exited).toBe(0)
}, 90_000)
