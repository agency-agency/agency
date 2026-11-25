// @factory-floor/testkit: Test programs and encoders: OSC 7501 reports, the fake worker and the fake brain.
import { fileURLToPath } from 'node:url'

export * from './osc7501.ts'

export const fakeWorkerPath: string = fileURLToPath(new URL('./fake-worker.mjs', import.meta.url))
export const fakeBrainPath: string = fileURLToPath(new URL('./fake-brain.mjs', import.meta.url))
