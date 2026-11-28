// The five named views of S4 §5 against the Store the fixture builds, so every JSON path they read is one `core/model.ts`
// writes: running, parked (a worker waiting on its Thread), held (an ignored Eval), needs-me (a failed report and an
// observe-mode Decision that would have accepted), and recent.
import { rmSync } from 'node:fs'
import { afterEach, expect, it } from 'vitest'
import { ALICE, floorHost, message, newDirectory, SOURCE, type FloorHost } from './fixture.ts'
import { isViewName, runView, viewSql, VIEW_NAMES, type ViewName } from '../src/views-sql.ts'

let hosts: FloorHost[] = [], directories: string[] = []
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop()
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})
function host() {
  const directory = newDirectory(); directories.push(directory)
  const h = floorHost(directory, { slots: 4, settings: { eval: { mode: 'auto' }, policy: { sources: { [SOURCE]: { allowed: [ALICE] } } } } }); hosts.push(h)
  return h
}
/** One column of a view's rows. */
const column = (h: FloorHost, name: ViewName, field: string) => {
  const view = runView(h.store.db, name, {}, id => h.store.tickets.get(id))
  return view.rows.map(row => row[view.columns.indexOf(field)])
}

it('names five views, each a single read query with its own columns', () => {
  const h = host()
  expect(VIEW_NAMES).toEqual(['needs-me', 'running', 'parked', 'held', 'recent'])
  expect(isViewName('needs-me')).toBe(true)
  expect(isViewName('everything')).toBe(false)
  for (const name of VIEW_NAMES) {
    expect(viewSql(name)).toMatch(/^SELECT /)
    expect(runView(h.store.db, name)).toMatchObject({ name, rows: [] })
  }
  expect(runView(h.store.db, 'needs-me').columns).toEqual(['kind', 'id', 'title', 'report', 'question', 'worker', 'status', 'ask', 'nudges', 'mail', 'at', 'why'])
})

it('lists running, parked, held, needs-me and recent from the rows the Engine writes', () => {
  const h = host()
  for (const id of ['a', 'b', 'c', 'd']) h.receive(message(id, `@floor please do ${id}`))
  const running = h.accept(`${SOURCE}:a`, { title: 'Do a', name: 'do-a' })
  const parked = h.accept(`${SOURCE}:b`, { title: 'Do b', name: 'do-b' })
  const failed = h.accept(`${SOURCE}:c`, { title: 'Do c', name: 'do-c' })
  h.report(parked.id, 'waiting for the review', 'waiting')
  h.report(failed.id, 'tests red', 'failed')
  h.ignore(`${SOURCE}:d`, 'not for us')
  // A failed worker still runs (and needs its person); a parked one does not.
  expect(column(h, 'running', 'ticket')).toEqual([running.id, failed.id])
  expect(column(h, 'parked', 'ticket')).toEqual([parked.id])
  expect(column(h, 'held', 'kind')).toEqual(['ignore'])
  expect(column(h, 'held', 'trigger')).toEqual([`${SOURCE}:d`])
  // The reason the decider recorded reads as its own words, not as a code.
  expect(column(h, 'held', 'reason')).toEqual(['not for us'])
  expect(column(h, 'needs-me', 'id')).toEqual([failed.id])
  expect(column(h, 'needs-me', 'why')).toEqual(['waitsForPerson'])
  for (const type of ['floor.paused', 'floor.resumed', 'ticket.blocked']) h.store.appendEvent({ type, at: new Date().toISOString(), ticket: failed.id, data: {} })
  expect(column(h, 'recent', 'type').slice(0, 3)).toEqual(['ticket.blocked', 'floor.resumed', 'floor.paused'])
  expect(runView(h.store.db, 'recent', { limit: 2 }).rows).toHaveLength(2)
  // Older than the window, a held Eval drops out.
  expect(runView(h.store.db, 'held', { now: Date.now() + 2 * 86_400_000 }).rows).toEqual([])
})
