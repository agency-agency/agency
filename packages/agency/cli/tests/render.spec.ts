// Donor: agency-agency/agency@0c1631b (nov-spike) packages/agency/cli/test/cli.spec.ts (render 149-168, as written). Changed: the cases of `terminalText`, new.
import { describe, expect, it } from 'vitest'
import { render, terminalText } from '../src/render.ts'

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

  it('writes out what would act on a terminal, in JSON and in a table, and the JSON reads back the same', () => {
    // ESC (C0, which JSON.stringify writes out itself), CSI as one C1 character, a bidi override, a line separator, a tag character beyond U+FFFF.
    const value = { description: 'a\u001b[2Jb\u009b2Jc\u202ed\u2028e\u{E0041}f', tab: 'g\th' }
    const json = render(value, { json: false })
    expect(json).toBe('{\n  "description": "a\\u001b[2Jb\\u009b2Jc\\u202ed\\u2028e\\udb40\\udc41f",\n  "tab": "g\\th"\n}')
    expect(JSON.parse(json)).toEqual(value)
    expect(render(value, { json: true })).toBe(json)
    // A table's cells are written out before the columns are aligned.
    expect(render({ columns: ['name', 'note'], rows: [['x\u009by', 'z\u202e']] }, { json: false })).toBe('name      note\nx\\u009by  z\\u202e')
    expect(terminalText('keeps\nnew lines and\ttabs')).toBe('keeps\nnew lines and\ttabs')
  })
})
