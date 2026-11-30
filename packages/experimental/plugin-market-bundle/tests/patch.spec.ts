/** The bundle's patch mounts the market service and no web page. No donor: deepseek-harness has no test for this package. */
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

it('inserts the plugin-market row and no row for a web page', () => {
  const patch = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  expect([...patch.matchAll(/^\s*- id: (\S+)$/gm)].map(match => match[1])).toEqual(['plugin-market'])
  expect(patch).not.toContain('client-ui')
})
