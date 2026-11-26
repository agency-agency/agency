// The pure helpers: status words and done-by-turn, herdr.seen, agent identity, keys, the compatibility gate,
// the endpoint rules, the spawn transport's env filter and live-core refusal, and the generated types' freshness.
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { paneAgent, processAgent, reportedStatus } from '../src/agent-identity.ts'
import { knownStatus, nestRows, rollupStatus, seenTurnOf, shownStatusOfWord } from '../src/attention.ts'
import { assertCompatible, check, FLOOR_USES } from '../src/compat.ts'
import { configuredSocket, coreSocket, socketPathProblem } from '../src/endpoint.ts'
import { HC_METHODS, HC_SCHEMA_VERSION } from '../src/hc-api.generated.ts'
import { hcKeyName, keyBytes } from '../src/keys.ts'
import { agentStatusOf, reportedFacts, runsCommandString, shownStatusOf } from '../src/status.ts'
import { connectEnv, spawnTransport } from '../src/transport-spawn.ts'
import { GENERATED_PATH, generateHcTypes, SCHEMA_PATH } from '../scripts/gen-types.ts'

describe('status', () => {
  it('error and unknown words show as unknown, never done; agy\'s plan review is at rest', () => {
    expect(reportedStatus('error')).toBe('unknown')
    expect(reportedStatus('working')).toBe('working')
    expect(agentStatusOf({ state: 'error' })).toBe('unknown')
    expect(agentStatusOf({ state: 'blocked', app: 'antigravity', kind: 'permission', msg: 'Approve plan' })).toBe('done')
  })

  it('done is a turn past the last one a person saw (herdr.seen), else past the first one seen', () => {
    expect(seenTurnOf({ 'herdr.seen': '4' })).toBe(4)
    expect(seenTurnOf({ 'herdr.seen': 'x' })).toBeNull()
    expect(shownStatusOfWord('idle', 5, { 'herdr.seen': '4' })).toBe('done')
    expect(shownStatusOfWord('done', 4, { 'herdr.seen': '4' })).toBe('idle')
    expect(shownStatusOfWord('idle', 3, {}, 2)).toBe('done')
    expect(shownStatusOfWord('blocked', 9, { 'herdr.seen': '1' })).toBe('blocked')
    expect(shownStatusOf({ state: 'error' }, 9, {}, 0)).toBe('unknown')
  })

  it('kind and message only when blocked, progress only 0..100 while working or blocked', () => {
    expect(reportedFacts({ state: 'blocked', kind: 'question', msg: 'proceed?', progress: 60 })).toEqual({ agent_kind: 'question', agent_message: 'proceed?', agent_progress: 60 })
    expect(reportedFacts({ state: 'done', kind: 'question', msg: 'x', progress: 60 })).toEqual({})
    expect(reportedFacts({ state: 'working', progress: 101 })).toEqual({})
  })

  it('rolls up blocked first and nests helpers under their parent', () => {
    expect(rollupStatus(['idle', 'working', 'done'])).toBe('done')
    expect(rollupStatus(['idle', 'blocked'])).toBe('blocked')
    expect(rollupStatus([undefined, 'error'])).toBe('unknown')
    // a word that names an Object.prototype key is a word nobody knows, not the key's value
    expect(['constructor', 'toString', '__proto__'].map((word) => knownStatus(word))).toEqual(['unknown', 'unknown', 'unknown'])
    expect(nestRows([{ id: 'b', p: 'a' }, { id: 'c' }, { id: 'a' }], (r) => r.id, (r) => r.p).map((r) => r.id)).toEqual(['a', 'b', 'c'])
  })

  it('names the agent from its report, the process in front, or the launcher still in front', () => {
    expect(paneAgent({ reported: 'claude-code' })).toBe('claude')
    expect(paneAgent({ foreground: ['node', '/nix/store/x/bin/codex', '--yolo'] })).toBe('codex')
    expect(paneAgent({ foreground: ['node', '-e', 'codex'] })).toBeNull()
    expect(paneAgent({ launcher: { argv: ['claude'], pid: 7 }, foregroundPid: 7 })).toBe('claude')
    expect(paneAgent({ launcher: { argv: ['claude'], pid: 7 }, foregroundPid: 8 })).toBeNull()
    expect(processAgent(['/home/x/.local/bin/dsh-tui'])).toBe('dsh')
    expect(runsCommandString({ pid: 1, name: 'sh', argv: ['/bin/sh', '-c', 'codex'] })).toBe(true)
    expect(runsCommandString({ pid: 1, name: 'sh', argv: ['/bin/sh', 'script.sh'] })).toBe(false)
  })
})

describe('keys', () => {
  it('types printable keys and stable keys directly, leaves chords to hc', () => {
    expect(keyBytes('x')).toBe('x')
    expect(keyBytes('enter')).toBe('\r')
    expect(keyBytes('alt+|')).toBe('\x1b|')
    expect(keyBytes('ctrl+c')).toBeNull()
    expect(keyBytes('alt+x')).toBeNull()
    expect(hcKeyName('C-x')).toBe('ctrl+x')
  })
})

describe('compat', () => {
  const hello = { generation: 1, version: '0.1.22', methods: [...FLOOR_USES], features: ['framed'] }
  it('serves a 0.1.22 core with every method the floor calls', () => {
    expect(check(hello)).toBeNull()
    expect(check({ ...hello, version: '0.1.21' })).toEqual({ kind: 'too_old', have: '0.1.21', need: '0.1.22' })
    expect(check({ ...hello, version: '0.1.100' })).toBeNull()
    expect(check({ ...hello, generation: 2 })).toEqual({ kind: 'newer', generation: 2 })
    expect(check({ ...hello, methods: ['terminal.run'] })).toMatchObject({ kind: 'missing', methods: FLOOR_USES.filter((m) => m !== 'terminal.run') })
    expect(check(hello, FLOOR_USES, ['put_chunks'])).toEqual({ kind: 'missing', methods: [], features: ['put_chunks'] })
    expect(() => assertCompatible({ version: '0.1.21', core: { id: 'x', name: 'y' }, methods: [...FLOOR_USES], features: [] })).toThrow(/older than 0.1.22/)
  })
})

describe('endpoint', () => {
  it('resolves HC_SOCKET, then config.toml, then the runtime dir, then the state dir', () => {
    const root = mkdtempSync(join(tmpdir(), 'ff-endpoint-'))
    const env = { HOME: root, XDG_CONFIG_HOME: join(root, 'config'), XDG_STATE_HOME: join(root, 'state') }
    expect(coreSocket({ env: { ...env, HC_SOCKET: '/x/hc.sock' } }).path).toBe('/x/hc.sock')
    expect(coreSocket({ env: { ...env, XDG_RUNTIME_DIR: '/run/user/9', HC_SESSION: ' w1 ' } })).toMatchObject({ session: 'w1', path: '/run/user/9/herdr-core/w1.sock', running: false })
    expect(coreSocket({ env, userRuntimeDir: null }).path).toBe(join(root, 'state', 'herdr-core', 'default', 'default.sock'))
    mkdirSync(join(root, 'config', 'herdr-core'), { recursive: true })
    writeFileSync(join(root, 'config', 'herdr-core', 'config.toml'), 'notes = true\nsocket = "/cfg/hc.sock" # mine\n[templates]\nsocket = "/no"\n')
    expect(configuredSocket(join(root, 'config', 'herdr-core', 'config.toml'))).toBe('/cfg/hc.sock')
    expect(coreSocket({ env: { ...env, XDG_RUNTIME_DIR: '/run/user/9' } }).path).toBe('/cfg/hc.sock')
  })

  it('refuses a socket path whose holder path passes 107 bytes', () => {
    expect(socketPathProblem('/var/tmp/ff-hc-1-1/run/hc.sock')).toBeNull()
    expect(socketPathProblem(`/var/tmp/${'x'.repeat(90)}/hc.sock`)).toMatch(/107-byte/)
  })
})

describe('transport-spawn', () => {
  it('keeps the floor\'s own variables and a v1 pane\'s out of a core it may start', () => {
    const env = connectEnv({ PATH: '/bin', PORT: '3082', HOST: 'x', AGENCY_FLOOR_SOCKET: 's', FLOOR_TEST_HC_BIN: 'b', HERDR_PANE_ID: 'p', HERDR_ENV: '1', HERDR_WEB_TOKEN: 't', HC_SOCKET: '/h.sock', LANG: 'C', HERDR_OTHER: 'kept', UNSET: undefined })
    expect(env).toEqual({ PATH: '/bin', HC_SOCKET: '/h.sock', LANG: 'C', HERDR_OTHER: 'kept' })
  })

  it('refuses, inside a test, an hc connect that would reach the user\'s own core', () => {
    expect(() => spawnTransport('/bin/false', { PATH: '/bin', HOME: process.env['HOME'] })).toThrow(expect.objectContaining({ kind: 'live_core_refused' }))
  })
})

describe('generated types', () => {
  it('match the vendored 0.1.22 schema, all 36 methods', () => {
    const schema = JSON.parse(readFileSync(SCHEMA_PATH, 'utf8')) as { info: { version: string }; methods: { name: string }[] }
    expect(readFileSync(GENERATED_PATH, 'utf8')).toBe(generateHcTypes(schema))
    expect(HC_SCHEMA_VERSION).toBe('0.1.22')
    expect(HC_METHODS).toHaveLength(36)
    expect([...HC_METHODS]).toEqual(schema.methods.map((m) => m.name))
  })
})
