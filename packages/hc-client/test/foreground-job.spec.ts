// jobProcessesBelow over this machine's /proc: a shell with one child in its process group and one that setsid put in
// a group of its own (the shape of Codex's rollout writer, C3). Linux only; nothing here talks to hc.
import { spawn } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { jobProcessesBelow } from '../src/foreground-job.ts'

const linux = process.platform === 'linux'

describe.runIf(linux)('jobProcessesBelow', () => {
  it('counts only the shell\'s process group by default, every descendant with sameGroup: false', async () => {
    const shell = spawn('sh', ['-c', 'sleep 30 & setsid sleep 31 & wait'], { stdio: 'ignore' })
    const found: number[] = []
    try {
      let all: Awaited<ReturnType<typeof jobProcessesBelow>> = null
      for (let i = 0; i < 200 && (all?.length ?? 0) < 2; i++) {
        await new Promise((resolve) => setTimeout(resolve, 10))
        all = await jobProcessesBelow(shell.pid!, { sameGroup: false })
      }
      found.push(...(all ?? []).map((p) => p.pid))
      expect((all ?? []).map((p) => p.argv.join(' ')).sort()).toEqual(['sleep 30', 'sleep 31'])
      const group = await jobProcessesBelow(shell.pid!)
      expect(group?.map((p) => p.argv.join(' '))).toEqual(['sleep 30'])
      expect(await jobProcessesBelow(shell.pid!, { platform: 'darwin' })).toBeNull()
      expect(await jobProcessesBelow(-1)).toBeNull()
    } finally {
      for (const pid of found) try { process.kill(pid, 'SIGKILL') } catch { /* gone */ }
      shell.kill('SIGKILL')
    }
  })
})
