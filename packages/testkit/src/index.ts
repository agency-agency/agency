// @factory-floor/testkit: Test programs and encoders: OSC 7501 reports, the fake worker.
import { fileURLToPath } from 'node:url'

export * from './osc7501.ts'

export const fakeWorkerPath: string = fileURLToPath(new URL('./fake-worker.mjs', import.meta.url))
