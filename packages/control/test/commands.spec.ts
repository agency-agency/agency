// The floor's rows as the core's command table holds them (commands.ts): the parameter table names only methods of the
// method table, the rows carry each method's roles and stream flag, and a floor error crosses the socket with its kind,
// hint, data, uncertain flag and JSON-RPC code.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Commands from '@agency/commands'
import CommandsSocket from '@agency/commands-socket'
import { ControlClient, ControlError } from '@agency/rpc'
import { UserError } from '@factory-floor/core'
import { hcError } from '@factory-floor/hc'
import { METHODS } from '../src/protocol.ts'
import { PARAMS, callerOf, commandOf, mapFloorError } from '../src/commands.ts'

const cleanup: (() => Promise<void> | void)[] = []
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step() })

describe('the rows of the floor', () => {
  it('names parameters only for methods of the method table', () => {
    for (const method of Object.keys(PARAMS)) expect(Object.hasOwn(METHODS, method), method).toBe(true)
  })

  it('makes a row with the method table\'s summary, the parameters of PARAMS and the stream flag', () => {
    const watch = commandOf('events.watch', () => null, { roles: METHODS['events.watch'].roles })
    expect(watch).toMatchObject({ name: 'events.watch', summary: METHODS['events.watch'].summary, roles: ['person'], stream: true })
    expect(Object.keys(watch.params!)).toEqual(['since', 'frames'])
    const plugin = commandOf('chat.ping', () => null, { roles: ['person'] })
    expect(plugin).toMatchObject({ summary: 'The floor\'s chat.ping.', params: {}, stream: false })
  })

  it('carries the resolved identity, a label for refusals, and what hello answered', () => {
    const hello = { role: 'worker' as const, worker: 'w1', ticket: 't1', assignment: 'a1', recipe: 'fake', floor: { id: 'm', version: '0' } }
    expect(callerOf({ identity: { identity: { role: 'worker', worker: 'w1', ticket: 't1', assignment: 'a1' }, hello }, result: hello }))
      .toEqual({ role: 'worker', worker: 'w1', ticket: 't1', assignment: 'a1', label: 'worker w1 of ticket t1', hello })
  })
})

describe('a floor error on the table', () => {
  it('keeps the kind, the code and the values of a UserError, and the uncertain flag of an hc error', () => {
    expect(mapFloorError(new UserError('ticketEnded'))).toMatchObject({ kind: 'conflict', data: { code: 'ticketEnded' }, uncertain: false })
    expect(mapFloorError(hcError('uncertain', 'no answer from hc', { uncertain: true, hint: 'read before you send again' })))
      .toMatchObject({ kind: 'unavailable', hint: 'read before you send again', data: { hc: 'uncertain' }, uncertain: true })
    expect(mapFloorError(new TypeError('a bug'))).toBeUndefined()
  })

  it('keeps the JSON-RPC code of a ControlError a handler throws, so the socket answers with the same one', () => {
    expect(mapFloorError(new ControlError('not_found', 'no such stream', { rpcCode: -32601 }))).toMatchObject({ kind: 'not_found', rpcCode: -32601 })
    expect(mapFloorError(new ControlError('conflict', 'taken'))).toMatchObject({ kind: 'conflict', rpcCode: -32000 })
  })

  it('reaches a caller over the socket as the floor gave it', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'ctl-rows-'))
    cleanup.push(() => { rmSync(directory, { recursive: true, force: true }) })
    const ctx = new Context()
    new Commands(ctx)
    const fiber = ctx.plugin(CommandsSocket, { path: join(directory, 'floor.sock') })
    await fiber
    cleanup.push(() => fiber.dispose())
    cleanup.push(ctx.commands.mapError(mapFloorError))
    cleanup.push(ctx.commands.register(commandOf('worker.send', () => { throw hcError('uncertain', 'no answer from hc', { uncertain: true }) }, { roles: ['person'] })))
    cleanup.push(ctx.commands.register(commandOf('ticket.close', () => { throw new UserError('ticketEnded') }, { roles: ['person'] })))
    const client = await ControlClient.connect(ctx.commandsSocket.path)
    cleanup.push(() => { client.close() })
    const failure = (call: Promise<unknown>) => call.then(() => { throw new Error('answered') }, (error: unknown) => error as ControlError)
    expect(await failure(client.call('worker.send', { worker: 'w', text: 'x' }))).toMatchObject({ kind: 'unavailable', uncertain: true, data: { hc: 'uncertain' } })
    expect(await failure(client.call('ticket.close', { id: 't' }))).toMatchObject({ kind: 'conflict', uncertain: false, data: { code: 'ticketEnded' } })
  })
})
