// Donors: packages/agency/store-verbs/tests/stand-in.ts (an index served on loopback; `indexDocument` and `listing`); deepseek-ai/deepseek-harness@841f76d3 packages/boot/plugin-market tests of the index fetch (a redirect is an error, a failed answer is reported per source).
import { expect, it } from 'vitest'
import { AGENCY_INDEX_URL, agencyIndexUrl, fetchAgencyIndex } from '../src/index.ts'
import { serve } from './support.ts'

const document = {
  format: 1, title: 'Agency', labels: 'ignored',
  plugins: [{
    name: 'agency-example-plugin', publisher: 'agency-agency', license: 'MIT', cover: { url: 'https://x.example/c.png', alt: 'c' },
    versions: [{ version: '1.0.0', publishTimestamp: 1, source: { type: 'git', url: 'https://github.com/agency-agency/example-plugin', commit: 'a'.repeat(40) } }],
  }],
}

it('names agency\'s own address by default', () => {
  expect(AGENCY_INDEX_URL).toBe('https://store.agency.agency/index.json')
})

it('takes the address for this core from AGENCY_INDEX_URL when it is set, and the constant otherwise', () => {
  expect(agencyIndexUrl({})).toBe(AGENCY_INDEX_URL)
  expect(agencyIndexUrl({ AGENCY_INDEX_URL: '' })).toBe(AGENCY_INDEX_URL)
  expect(agencyIndexUrl({ AGENCY_INDEX_URL: '  ' })).toBe(AGENCY_INDEX_URL)
  expect(agencyIndexUrl({ AGENCY_INDEX_URL: 'http://127.0.0.1:4000/index.json' })).toBe('http://127.0.0.1:4000/index.json')
  expect(agencyIndexUrl({ AGENCY_INDEX_URL: ' https://example.com/store/index.json\n' })).toBe('https://example.com/store/index.json')
})

it('returns the parsed index and the raw entries, optional members included, from a loopback address', async () => {
  const server = await serve((_request, response) => { response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(document)) })
  const result = await fetchAgencyIndex(`${server.url}/store/index.json`)
  expect(result.ok).toBe(true)
  if (!result.ok) return
  expect(result.index.plugins.map(plugin => plugin.name)).toEqual(['agency-example-plugin'])
  expect(result.index.plugins[0]).not.toHaveProperty('license')
  expect(result.entries).toEqual(document.plugins)
  expect(server.requests).toEqual(['/store/index.json'])
})

it('reads the answers of the shipped address that are not the index as failures: not found before the first publish (even with an index in its body), a server error, a page, JSON that is not an object, an empty body', async () => {
  const server = await serve((request, response) => {
    if (request.url === '/not-found') response.writeHead(404, { 'content-type': 'application/json' }).end(JSON.stringify(document))
    else if (request.url === '/unavailable') response.writeHead(503).end('try later')
    else if (request.url === '/page') response.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>sign in</title>')
    else if (request.url === '/null') response.writeHead(200).end('null')
    else if (request.url === '/array') response.writeHead(200).end('[]')
    else response.writeHead(200).end()
  })
  const [missing, unavailable, page, nothing, array, empty] = await Promise.all(['/not-found', '/unavailable', '/page', '/null', '/array', '/empty'].map(path => fetchAgencyIndex(`${server.url}${path}`)))
  expect(missing).toMatchObject({ ok: false, error: 'the index answered HTTP 404' })
  expect(unavailable).toMatchObject({ ok: false, error: 'the index answered HTTP 503' })
  for (const failure of [page, nothing, array, empty]) expect(failure).toMatchObject({ ok: false, error: expect.any(String) })
})

it('reports a failure as a value: refused redirect, 404, not an index, not JSON, no listener, a deadline, and addresses it will not use', async () => {
  const server = await serve((request, response) => {
    if (request.url === '/redirect') response.writeHead(302, { location: '/ok' }).end()
    else if (request.url === '/ok') response.writeHead(200).end(JSON.stringify(document))
    else if (request.url === '/wrong') response.writeHead(200).end(JSON.stringify({ format: 2, plugins: [] }))
    else if (request.url === '/text') response.writeHead(200).end('not json')
    else if (request.url === '/slow') { /* never answers */ }
    else response.writeHead(404).end()
  })
  const failures = await Promise.all([
    fetchAgencyIndex(`${server.url}/redirect`), fetchAgencyIndex(`${server.url}/missing`), fetchAgencyIndex(`${server.url}/wrong`),
    fetchAgencyIndex(`${server.url}/text`), fetchAgencyIndex(`${server.url}/slow`, { timeoutMs: 200 }),
    fetchAgencyIndex('http://127.0.0.1:1/index.json'),
    fetchAgencyIndex('http://example.invalid/index.json'), fetchAgencyIndex('ftp://127.0.0.1/index.json'), fetchAgencyIndex('not a url'),
    fetchAgencyIndex('https://user:pw@example.com/index.json'),
  ])
  for (const failure of failures) {
    expect(failure.ok).toBe(false)
    expect(failure).toMatchObject({ error: expect.any(String) })
  }
  expect(failures[0]).toMatchObject({ ok: false, error: expect.stringMatching(/redirect/i) })
  expect(failures[1]).toMatchObject({ error: 'the index answered HTTP 404' })
  expect(failures[6]).toMatchObject({ error: expect.stringContaining('https') })
})
