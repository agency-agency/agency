// The shipped Claude recipe (packages/service/examples/floor.jsonc), launched through the hc executor on a fake core: the exact
// line a worker starts with, the model from the recipe's own config, the brief as its first message, and no cap.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { reportingAgent } from '@factory-floor/hc/fake'
import { floorConfig } from '../src/floor-config.ts'
import { hcFloor, type HcFloor } from './hc-harness.ts'

const example = readFileSync(fileURLToPath(new URL('../../service/examples/floor.jsonc', import.meta.url)), 'utf8')
let floors: HcFloor[] = []
afterEach(async () => { for (const f of floors) { await f.stop().catch(() => {}); f.remove() } floors = [] })

/** The example's claude program (argv[0], a HOST path). */
const claudeProgram = floorConfig(example, '/tmp/ff-state', 'examples/floor.jsonc').machine.recipes.claude!.argv![0]!

function claudeFloor(source: string) {
  const { machine } = floorConfig(source, '/tmp/ff-state', 'examples/floor.jsonc')
  const f = hcFloor({ recipes: { claude: machine.recipes.claude! }, defaultRecipe: 'claude',
    extra: { mcpConfig: async ({ worker }) => { const file = join(f.directory, `${worker}.mcp.json`); writeFileSync(file, '{}'); return file } } })
  floors.push(f)
  f.hc.program(claudeProgram, reportingAgent())
  return f
}
const launched = (f: HcFloor) => f.hc.calls.filter(call => call.method === 'run').map(call => call.args[0] as { argv: string[]; cwd: string; env: Record<string, string> })

describe('the shipped claude recipe', () => {
  it('starts Claude Code in the Ticket\'s folder with every permission open, Opus, the floor\'s MCP config and the brief first', async () => {
    const f = claudeFloor(example)
    const ticket = await f.ticket('1', { name: 'write-sentence' })
    const [request] = launched(f)
    const execution = f.get(ticket.id).execution!
    expect(request!.cwd).toBe(execution.directory)
    expect(request!.argv).toEqual([claudeProgram, expect.stringContaining(`Ticket ${ticket.id} (attempt 1)`), '--model', 'opus',
      '--dangerously-skip-permissions', '--mcp-config', join(f.directory, `${f.binding(ticket.id)!.name}.mcp.json`), '--strict-mcp-config'])
    // The brief is the Markdown lane brief: goal, boundaries in the Ticket's folder, Done means, how to report, when blocked.
    const brief = request!.argv[1]!
    expect(brief).toContain('@floor please do 1')
    expect(brief).toContain(`Work in ${execution.directory}`)
    expect(brief).toContain('state `ready`')
    expect(f.binding(ticket.id)!.frozen).toMatchObject({ model: 'opus' })
  })

  it('changes model in the config alone, and launches every admitted Ticket (no number of workers)', async () => {
    // A model named nowhere else in the example, so only the recipe's own "model" can bring it into argv.
    const changed = example.replace('"model": "opus"', '"model": "claude-test-model"')
    expect(changed).not.toBe(example)
    const f = claudeFloor(changed)
    const tickets = await Promise.all(['1', '2', '3', '4', '5'].map(id => f.ticket(id, { name: `job-${id}` })))
    const requests = launched(f)
    expect(requests).toHaveLength(tickets.length)
    for (const request of requests) expect(request.argv.slice(2, 4)).toEqual(['--model', 'claude-test-model'])
  })
})
