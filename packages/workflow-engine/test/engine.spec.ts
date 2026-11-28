import { Context } from '@deepseek-ai/cordis'
import { expect, it } from 'vitest'
import {
  WorkflowEngine,
  WorkflowError,
  type WorkflowAgentEndInfo,
  type WorkflowAgentInfo,
  type WorkflowEmit,
  type WorkflowMeta,
  type WorkflowProvider,
  type WorkflowResultInfo,
  type WorkflowRunInfo,
  type WorkflowStartRequest,
  type WorkflowStopReason,
} from '../src/index.ts'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const sampleMeta: WorkflowMeta = {
  name: 'spike-flow',
  description: 'Experimental workflow spike',
  phases: [{ title: 'plan' }, { title: 'execute' }],
}

function makeRequest(overrides: Partial<WorkflowStartRequest> = {}): WorkflowStartRequest {
  return {
    script: 'return { ok: true }',
    meta: sampleMeta,
    parent: { ticket: 'T-1', assignment: 'assign-1' },
    ...overrides,
  }
}

function makeAgent(seq: number, overrides: Partial<WorkflowAgentInfo> = {}): WorkflowAgentInfo {
  return {
    seq,
    label: `agent-${seq}`,
    phase: 'plan',
    terminal: `t${seq}`,
    assignment: `assign-${seq}`,
    ...overrides,
  }
}

async function bootEngine() {
  const ctx = new Context()
  const fiber = ctx.plugin(WorkflowEngine)
  await fiber
  const engine = ctx.get('workflowEngine')
  expect(engine).toBeInstanceOf(WorkflowEngine)
  return { ctx, fiber, engine: engine! }
}

it('start resolves the provider value with stopReason completed and counts agentsStarted', async () => {
  const { ctx, engine } = await bootEngine()
  const provider: WorkflowProvider = {
    name: 'fake',
    start(req, emit) {
      const info: WorkflowRunInfo = { id: req.id, meta: req.meta }
      emit('workflow/phase', info, 'plan')
      emit('workflow/log', info, 'starting work')
      const a1 = makeAgent(1)
      const a2 = makeAgent(2, { phase: 'execute' })
      emit('workflow/agent-start', info, a1)
      emit('workflow/agent-end', info, { ...a1, outcome: 'ok' })
      emit('workflow/agent-start', info, a2)
      emit('workflow/agent-end', info, { ...a2, outcome: 'ok' })
      return {
        result: Promise.resolve({ value: { answer: 42 }, stopReason: 'completed' }),
        cancel() {},
      }
    },
  }
  engine.registerProvider(provider)

  const run = engine.start(makeRequest())
  expect(ctx.workflowEngine).toBeInstanceOf(WorkflowEngine)
  expect(ctx.workflowEngine.runs()).toEqual([run])
  const result = await run.result
  expect(result).toEqual({
    value: { answer: 42 },
    stopReason: 'completed',
    agentsStarted: 2,
  })
})

it('emits events in exact order start, phase, log, agent-start, agent-end, end', async () => {
  const { ctx, engine } = await bootEngine()
  const order: string[] = []
  const seen: {
    start?: WorkflowRunInfo
    phase?: string
    log?: string
    agentStart?: WorkflowAgentInfo
    agentEnd?: WorkflowAgentEndInfo
    end?: WorkflowResultInfo
  } = {}

  ctx.on('workflow/start', (info) => {
    order.push('start')
    seen.start = info
  })
  ctx.on('workflow/phase', (_info, title) => {
    order.push('phase')
    seen.phase = title
  })
  ctx.on('workflow/log', (_info, message) => {
    order.push('log')
    seen.log = message
  })
  ctx.on('workflow/agent-start', (_info, agent) => {
    order.push('agent-start')
    seen.agentStart = agent
  })
  ctx.on('workflow/agent-end', (_info, agentEnd) => {
    order.push('agent-end')
    seen.agentEnd = agentEnd
  })
  ctx.on('workflow/end', (_info, resultInfo) => {
    order.push('end')
    seen.end = resultInfo
  })

  const provider: WorkflowProvider = {
    name: 'ordered-fake',
    start(req, emit) {
      const info: WorkflowRunInfo = { id: req.id, meta: req.meta }
      emit('workflow/phase', info, 'plan')
      emit('workflow/log', info, 'hello')
      const agent = makeAgent(1)
      emit('workflow/agent-start', info, agent)
      emit('workflow/agent-end', info, { ...agent, outcome: 'ok' })
      return {
        result: Promise.resolve({ value: 'done', stopReason: 'completed' }),
        cancel() {},
      }
    },
  }
  engine.registerProvider(provider)

  const run = engine.start(makeRequest())
  await run.result

  expect(order).toEqual(['start', 'phase', 'log', 'agent-start', 'agent-end', 'end'])
  expect(seen.start).toEqual({ id: run.id, meta: sampleMeta })
  expect(seen.phase).toBe('plan')
  expect(seen.log).toBe('hello')
  expect(seen.agentStart?.terminal).toBe('t1')
  expect(seen.agentEnd?.outcome).toBe('ok')
  expect(seen.end).toEqual({ stopReason: 'completed', agentsStarted: 1 })
})

it('cancel resolves with stopReason cancelled and synthesises agent-end before workflow/end', async () => {
  const { ctx, engine } = await bootEngine()
  const order: string[] = []
  const agentEnds: WorkflowAgentEndInfo[] = []
  let cancelReasonSeen: string | undefined

  ctx.on('workflow/agent-start', () => {
    order.push('agent-start')
  })
  ctx.on('workflow/agent-end', (_info, agentEnd) => {
    order.push('agent-end')
    agentEnds.push(agentEnd)
  })
  ctx.on('workflow/end', () => {
    order.push('end')
  })

  const gate = deferred<{ value: unknown; stopReason: WorkflowStopReason; error?: string }>()
  const provider: WorkflowProvider = {
    name: 'cancellable',
    start(req, emit) {
      const info: WorkflowRunInfo = { id: req.id, meta: req.meta }
      emit('workflow/agent-start', info, makeAgent(1))
      return {
        result: gate.promise,
        cancel(reason) {
          cancelReasonSeen = reason
          // Even if the provider resolves 'completed' after cancel, engine reports 'cancelled'.
          gate.resolve({ value: 'ignored', stopReason: 'completed' })
        },
      }
    },
  }
  engine.registerProvider(provider)

  const run = engine.start(makeRequest())
  run.cancel('user stopped')
  const result = await run.result

  expect(cancelReasonSeen).toBe('user stopped')
  expect(result.stopReason).toBe('cancelled')
  expect(result.agentsStarted).toBe(1)
  expect(order).toEqual(['agent-start', 'agent-end', 'end'])
  expect(agentEnds).toHaveLength(1)
  expect(agentEnds[0]).toMatchObject({ seq: 1, outcome: 'cancelled', terminal: 't1', assignment: 'assign-1' })
})

it('AbortSignal abort cancels the run', async () => {
  const { engine } = await bootEngine()
  const ac = new AbortController()
  const gate = deferred<{ value: unknown; stopReason: WorkflowStopReason }>()
  let cancelledByProvider = false

  engine.registerProvider({
    name: 'signal-provider',
    start() {
      return {
        result: gate.promise,
        cancel() {
          cancelledByProvider = true
          gate.resolve({ value: null, stopReason: 'cancelled' })
        },
      }
    },
  })

  const run = engine.start(makeRequest({ signal: ac.signal }))
  ac.abort(new Error('signal fired'))
  const result = await run.result

  expect(cancelledByProvider).toBe(true)
  expect(result.stopReason).toBe('cancelled')
})

it('disposing the engine fiber cancels all open runs', async () => {
  const { fiber, engine } = await bootEngine()
  const gate = deferred<{ value: unknown; stopReason: WorkflowStopReason }>()
  let cancelCalled = false

  engine.registerProvider({
    name: 'dispose-provider',
    start(_req, emit: WorkflowEmit) {
      emit('workflow/agent-start', { id: 'ignored', meta: sampleMeta }, makeAgent(1))
      return {
        result: gate.promise,
        cancel() {
          cancelCalled = true
          gate.resolve({ value: null, stopReason: 'cancelled' })
        },
      }
    },
  })

  const run = engine.start(makeRequest())
  expect(engine.runs()).toHaveLength(1)

  await fiber.dispose()
  const result = await run.result

  expect(cancelCalled).toBe(true)
  expect(result.stopReason).toBe('cancelled')
})

it('refuses a second provider registration while one is active', async () => {
  const { engine } = await bootEngine()
  engine.registerProvider({
    name: 'first',
    start: () => ({ result: Promise.resolve({ value: null, stopReason: 'completed' }), cancel() {} }),
  })

  expect(() =>
    engine.registerProvider({
      name: 'second',
      start: () => ({ result: Promise.resolve({ value: null, stopReason: 'completed' }), cancel() {} }),
    }),
  ).toThrow(/already registered/)
})

it('the returned disposer frees the slot so a new provider can register', async () => {
  const { engine } = await bootEngine()
  const disposeFirst = engine.registerProvider({
    name: 'first',
    start: () => ({ result: Promise.resolve({ value: 'one', stopReason: 'completed' }), cancel() {} }),
  })

  disposeFirst()
  disposeFirst() // idempotent

  engine.registerProvider({
    name: 'second',
    start: () => ({ result: Promise.resolve({ value: 'two', stopReason: 'completed' }), cancel() {} }),
  })

  const result = await engine.start(makeRequest()).result
  expect(result).toEqual({ value: 'two', stopReason: 'completed', agentsStarted: 0 })
})

it('resolves with errorCode NO_PROVIDER and emits start and end when no provider is registered', async () => {
  const { ctx, engine } = await bootEngine()
  const events: string[] = []
  let endPayload: WorkflowResultInfo | undefined

  ctx.on('workflow/start', () => {
    events.push('start')
  })
  ctx.on('workflow/end', (_info, payload) => {
    events.push('end')
    endPayload = payload
  })

  const result = await engine.start(makeRequest()).result

  expect(events).toEqual(['start', 'end'])
  expect(result).toEqual({
    value: null,
    stopReason: 'error',
    error: 'No workflow provider registered',
    errorCode: 'NO_PROVIDER',
    agentsStarted: 0,
  })
  expect(endPayload).toEqual({
    stopReason: 'error',
    error: 'No workflow provider registered',
    errorCode: 'NO_PROVIDER',
    agentsStarted: 0,
  })
})

it('unregisters a provider registered with a plugin ctx when that plugin fiber is disposed', async () => {
  const { ctx, engine } = await bootEngine()
  const pluginFiber = ctx.plugin((pluginCtx: Context) => {
    engine.registerProvider(
      {
        name: 'scoped-provider',
        start: () => ({ result: Promise.resolve({ value: 'from-plugin', stopReason: 'completed' }), cancel() {} }),
      },
      pluginCtx,
    )
  })
  await pluginFiber

  const firstRun = await engine.start(makeRequest()).result
  expect(firstRun.value).toBe('from-plugin')

  await pluginFiber.dispose()

  const afterDispose = await engine.start(makeRequest()).result
  expect(afterDispose.errorCode).toBe('NO_PROVIDER')

  // Slot is free again for another provider.
  engine.registerProvider({
    name: 'replacement',
    start: () => ({ result: Promise.resolve({ value: 'next', stopReason: 'completed' }), cancel() {} }),
  })
  const replacementRun = await engine.start(makeRequest()).result
  expect(replacementRun.value).toBe('next')
})

it('runs() tracks open runs and run.dispose() detaches a run', async () => {
  const { engine } = await bootEngine()
  engine.registerProvider({
    name: 'simple',
    start: () => ({ result: Promise.resolve({ value: 'ok', stopReason: 'completed' }), cancel() {} }),
  })

  const run = engine.start(makeRequest())
  expect(engine.runs()).toEqual([run])
  await run.result
  expect(engine.runs()).toEqual([run])

  run.dispose()
  expect(engine.runs()).toEqual([])
})

it('disposing a run that has not settled cancels it, so no run outlives its holder unseen by the engine', async () => {
  const { ctx, fiber, engine } = await bootEngine()
  const gate = deferred<{ value: unknown; stopReason: WorkflowStopReason }>()
  const cancels: (string | undefined)[] = []
  const ends: WorkflowResultInfo[] = []
  ctx.on('workflow/end', (_info, end) => { ends.push(end) })
  engine.registerProvider({
    name: 'held',
    start: () => ({
      result: gate.promise,
      cancel(reason) {
        cancels.push(reason)
        gate.resolve({ value: null, stopReason: 'cancelled' })
      },
    }),
  })

  const run = engine.start(makeRequest())
  run.dispose()
  expect(engine.runs()).toEqual([])
  const result = await run.result
  expect(cancels).toEqual(['workflow run disposed'])
  expect(result).toMatchObject({ stopReason: 'cancelled', errorCode: 'CANCELLED' })
  expect(ends).toHaveLength(1)
  // The engine's own disposal later has nothing left to cancel.
  await fiber.dispose()
  expect(cancels).toHaveLength(1)
})

it('contains listener errors without losing workflow/end', async () => {
  const { ctx, engine } = await bootEngine()
  const logs: unknown[][] = []
  ctx.logger.exporter({
    export(message) {
      if (message.type === 'warn') logs.push(message.args)
    },
  })

  let secondListenerRan = false
  ctx.on('workflow/phase', () => {
    throw new Error('boom')
  })
  ctx.on('workflow/phase', () => {
    secondListenerRan = true
  })

  let ended = false
  ctx.on('workflow/end', () => {
    ended = true
  })

  engine.registerProvider({
    name: 'listener-test',
    start(req, emit) {
      emit('workflow/phase', { id: req.id, meta: req.meta }, 'plan')
      return { result: Promise.resolve({ value: 1, stopReason: 'completed' }), cancel() {} }
    },
  })

  const res = await engine.start(makeRequest()).result
  expect(res.stopReason).toBe('completed')
  expect(secondListenerRan).toBe(true)
  expect(ended).toBe(true)
  expect(logs.length).toBeGreaterThan(0)
})

it('runs under a caller-supplied id, and a repeated start of an open run returns that run without a second start (WK)', async () => {
  const { ctx, engine } = await bootEngine()
  const starts: string[] = []
  const ends: string[] = []
  ctx.on('workflow/start', (info) => void starts.push(info.id))
  ctx.on('workflow/end', (info) => void ends.push(info.id))
  const gate = deferred<{ value: unknown; stopReason: WorkflowStopReason }>()
  const ids: string[] = []
  engine.registerProvider({
    name: 'ids',
    start(req) {
      ids.push(req.id)
      return { result: gate.promise, cancel() {} }
    },
  })

  const run = engine.start(makeRequest({ id: 'wf-0123456789ab' }))
  expect(run.id).toBe('wf-0123456789ab')
  const again = engine.start(makeRequest({ id: 'wf-0123456789ab' }))
  expect(again).toBe(run)
  expect(ids).toEqual(['wf-0123456789ab'])
  expect(starts).toEqual(['wf-0123456789ab'])
  expect(engine.runs()).toEqual([run])

  gate.resolve({ value: 1, stopReason: 'completed' })
  expect(await run.result).toMatchObject({ value: 1, stopReason: 'completed' })
  expect(ends).toEqual(['wf-0123456789ab'])
  expect(() => engine.start(makeRequest({ id: '' }))).toThrow(WorkflowError)
  expect(() => engine.start(makeRequest({ id: '' }))).toThrow(expect.objectContaining({ code: 'INVALID_ARGUMENT', fatal: true }))
})

it('starts a new run under the id of a settled open run, and the old run\'s dispose leaves the new one (WK)', async () => {
  const { engine } = await bootEngine()
  let n = 0
  engine.registerProvider({
    name: 'counting',
    start: () => ({ result: Promise.resolve({ value: ++n, stopReason: 'completed' }), cancel() {} }),
  })
  const first = engine.start(makeRequest({ id: 'wf-run' }))
  expect((await first.result).value).toBe(1)
  const second = engine.start(makeRequest({ id: 'wf-run' }))
  expect(second).not.toBe(first)
  expect((await second.result).value).toBe(2)
  first.dispose()
  expect(engine.runs()).toEqual([second])
  second.dispose()
  expect(engine.runs()).toEqual([])
})

it('the engine\'s disposal waits for the runs it cancels to settle, as the donor\'s dispose waits for cleanup (S1)', async () => {
  const { ctx, fiber, engine } = await bootEngine()
  const ends: WorkflowResultInfo[] = []
  ctx.on('workflow/end', (_info, end) => { ends.push(end) })
  let providerSettled = false
  engine.registerProvider({
    name: 'slow-to-stop',
    start: () => {
      const gate = deferred<{ value: unknown; stopReason: WorkflowStopReason }>()
      return {
        result: gate.promise.then((raw) => { providerSettled = true; return raw }),
        // A provider that needs a moment to wind down after it is asked to stop.
        cancel() { setTimeout(() => { gate.resolve({ value: null, stopReason: 'cancelled' }) }, 30) },
      }
    },
  })
  const run = engine.start(makeRequest())
  await fiber.dispose()
  expect(providerSettled).toBe(true)
  expect(ends).toHaveLength(1)
  expect(await run.result).toMatchObject({ stopReason: 'cancelled', errorCode: 'CANCELLED' })
})

it('run.dispose() returns a promise that settles once the run has settled (S1)', async () => {
  const { engine } = await bootEngine()
  const gate = deferred<{ value: unknown; stopReason: WorkflowStopReason }>()
  engine.registerProvider({
    name: 'gated',
    start: () => ({ result: gate.promise, cancel() { setTimeout(() => { gate.resolve({ value: null, stopReason: 'cancelled' }) }, 20) } }),
  })
  const run = engine.start(makeRequest())
  let settled = false
  void run.result.then(() => { settled = true })
  await run.dispose()
  expect(settled).toBe(true)
  expect(engine.runs()).toEqual([])
  await run.dispose()
})

it('a WorkflowError thrown by a provider settles the run with its own code, not RUN_FAILED (S1)', async () => {
  const { engine } = await bootEngine()
  engine.registerProvider({ name: 'refuses', start: () => { throw new WorkflowError('no agent could start', 'AGENT_START') } })
  expect(await engine.start(makeRequest()).result).toMatchObject({ stopReason: 'error', errorCode: 'AGENT_START', error: 'no agent could start' })
  const error = new WorkflowError('cap', 'AGENT_CAP', { fatal: false, cause: 'x' })
  expect(error).toBeInstanceOf(Error)
  expect(error).toMatchObject({ name: 'WorkflowError', code: 'AGENT_CAP', fatal: false, cause: 'x' })
})
