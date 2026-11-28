// A Decision's outcome in the views is its kind. A gate-era floor recorded `audit.would_accept` on an ignore Decision; no gate
// exists now, so such an old Decision reads as the ignore it was.
import { rmSync } from 'node:fs'
import { afterEach, expect, it } from 'vitest'
import type { Decision } from '@factory-floor/core'
import { decisionView, snapshot } from '../src/app/views/records.ts'
import { floorHost, newDirectory } from './fixture.ts'

const directory = newDirectory()
afterEach(() => { rmSync(directory, { recursive: true, force: true }) })

const ignored = (audit: Record<string, unknown>): Decision => ({ id: 'd1', evalId: 'e1', threadKey: 'direct:say-1', triggerIds: ['direct:1'], policyVersion: 'v',
  at: '2026-11-26T01:00:00.000Z', kind: 'ignore', reason: [{ code: 'observed', values: { text: 'fits' } }], strength: 'inferred', audit })

it('reads an old would_accept ignore Decision as the ignore it was', async () => {
  const host = floorHost(directory)
  const view = snapshot({ store: host.store, sources: host.sources, links: channel => host.sources.link(channel) })
  expect(decisionView(view, ignored({ would_accept: true }))).toMatchObject({ kind: 'ignore', outcome: 'ignore' })
  await host.stop()
})
