// Donor: agency-agency/agency@0c1631b (nov-spike) packages/agency/cli/test/cli.spec.ts (render 149-168, as written). Changed: none.
import { describe, expect, it } from 'vitest'
import { render } from '../src/render.ts'

describe('render', () => {
  const tableResult = { columns: ['name', 'lives'], rows: [['Mia', 7], ['Tama', 9]] }

  it('renders a TableResult as an aligned table', () => {
    expect(render(tableResult, { json: false })).toBe('name  lives\nMia   7\nTama  9')
  })

  it('renders an empty TableResult as its header', () => {
    expect(render({ columns: ['name'], rows: [] }, { json: false })).toBe('name')
  })

  it('renders anything else as two-space JSON', () => {
    expect(render({ ok: true }, { json: false })).toBe('{\n  "ok": true\n}')
  })

  it('prints JSON for a TableResult when json is set', () => {
    expect(render(tableResult, { json: true })).toBe(JSON.stringify(tableResult, null, 2))
  })
})
