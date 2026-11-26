// The `control` plugin through Cordis: named exports only (a default export would make the Loader drop `inject`), the socket
// up while it lives and gone after dispose, and `ctx.control.register` adding a method with its roles and a disposer.
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import * as plugin from '../src/plugin.ts'
import { ControlClient, ControlError } from '../src/index.ts'
import { controlFloor, type ControlFixture } from './floor.ts'

let fx: ControlFixture | undefined
const directories: string[] = []
afterEach(async () => {
  await fx?.close(); fx = undefined
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

it('exports name, inject, Config and apply, and no default', () => {
  expect(plugin).not.toHaveProperty('default')
  expect(plugin.name).toBe('control')
  expect(plugin.inject).toEqual(['orchestrator', 'hc'])
  expect(plugin.Config({})).toEqual({ profile: 'floor', idleNudgeMax: 2, watchPollMs: 500 })
})

it('listens while plugged in, takes methods from other plugins, and removes its socket on dispose', async () => {
  fx = await controlFloor()
  const { floor, hc } = fx
  const directory = mkdtempSync(join(tmpdir(), 'ctlp-')); directories.push(directory)
  const socket = join(directory, 'run', 'floor.sock')
  const ctx = new Context()
  await ctx.plugin({ name: 'stand-ins', apply: (child: Context) => { child.provide('orchestrator', floor); child.provide('hc', hc) } }).await()
  const fiber = ctx.plugin(plugin, { socket })
  await fiber.await()
  expect(statSync(socket).mode & 0o777).toBe(0o600)
  expect(statSync(join(directory, 'run')).mode & 0o777).toBe(0o700)

  let removed = false
  const extension = ctx.plugin({ name: 'chat', inject: ['control'], apply: (child: Context) => {
    child.effect(() => {
      const dispose = child.control.register('chat.ping', (_params, call) => ({ pong: call.identity.role }), { roles: ['person'] })
      return () => { dispose(); removed = true }
    }, 'chat.ping')
  } })
  await extension.await()
  const client = await ControlClient.connect(socket)
  expect(await client.call('chat.ping')).toEqual({ pong: 'person' })
  expect(() => (ctx.get('control') as plugin.Control).register('chat.ping', () => null, { roles: ['person'] })).toThrow(/registered already/)
  await extension.dispose()
  expect(removed).toBe(true)
  const gone = await client.call('chat.ping').then(() => undefined, (error: unknown) => error)
  expect(gone).toBeInstanceOf(ControlError)
  expect((gone as ControlError).kind).toBe('not_found')
  client.close()

  await fiber.dispose()
  expect(existsSync(socket)).toBe(false)
})
