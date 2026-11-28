// Derived from mecattaf/dsh-superagent-prototype@27e244b (MIT), tests/commands.spec.ts
// Changed: only the cases of what `Commands` and `commandError` still do (run, git, environment, signals, error shapes, `validItems`); the account CLI and channel cases dropped with those CLIs.
import { expect, it, vi } from 'vitest'
import { z } from 'zod'
import { CliError, Commands, commandError, validItems } from '../../src/infra/commands.ts'

const commands = (signal = new AbortController().signal) => new Commands({}, signal)

it('runs git from PATH in the given directory, and passes literal shell metacharacters through argv unchanged', async () => {
  const value = commands()
  const run = vi.spyOn(value, 'run').mockResolvedValue('')
  await value.git(['commit', '-m', 'body=`whoami` $(touch x)'], '/srv/work')
  expect(run).toHaveBeenCalledWith('git', ['commit', '-m', 'body=`whoami` $(touch x)'], '/srv/work')
  run.mockRestore()
  // No shell reads the argument: it arrives as written.
  expect(await value.run('printf', ['%s', 'body=`whoami` $(touch x)'])).toBe('body=`whoami` $(touch x)')
})

it('runs every command with its environment over the process environment, where undefined removes a variable', async () => {
  process.env.FLOOR_PERSONAL_PROBE = 'personal'
  try {
    const output = await new Commands({ FLOOR_PERSONAL_PROBE: undefined, AGENCY_PROBE: 'agent' }, new AbortController().signal).run('env', [])
    expect(output).toContain('AGENCY_PROBE=agent')
    expect(output).not.toContain('FLOOR_PERSONAL_PROBE=')
  } finally { delete process.env.FLOOR_PERSONAL_PROBE }
})

it('never lets gh prompt: GH_PROMPT_DISABLED is set on every command, whatever the environment says', async () => {
  expect(await new Commands({}, new AbortController().signal).run('env', [])).toContain('GH_PROMPT_DISABLED=1')
  expect(await new Commands({ GH_PROMPT_DISABLED: '0' }, new AbortController().signal).run('env', [])).toContain('GH_PROMPT_DISABLED=1')
})

it('reports a CLI\'s JSON failure with its code, after any progress lines, and without command arguments', () => {
  const membership = commandError({ stderr: '[page 1] fetching...\n' + JSON.stringify({ error: { code: 232011, message: 'operator is not in the chat' } }) })
  expect(membership).toMatchObject({ message: 'operator is not in the chat (232011)', code: 232011 })
  expect(commandError({ stderr: JSON.stringify({ error: { code: 999, message: 'scope missing' } }) }).message).toBe('scope missing (999)')
})

it('names only the program and how it ended when a command prints no diagnostics, never its arguments', async () => {
  const value = commands()
  const secret = 'secret reply text'
  await expect(value.run('sh', ['-c', 'exit 3', secret])).rejects.toMatchObject({ message: 'sh exited with code 3', exitCode: 3 })
  await expect(value.run('sh', ['-c', 'kill -9 $$', secret])).rejects.toMatchObject({ message: 'sh was stopped by SIGKILL' })
  await expect(value.run('/no/such/program', ['secret reply text'])).rejects.toMatchObject({ message: 'program could not run: ENOENT' })
  // Timeouts kill the child with SIGTERM; Node's default error message would echo every argument.
  const timedOut = { killed: true, signal: 'SIGTERM', code: null, stderr: '',
    message: 'Command failed: /path/notify-cli send --markdown withdrawn' }
  expect(commandError(timedOut, '/path/notify-cli')).toMatchObject({ message: 'notify-cli timed out after 90 s' })
  expect(String(commandError(timedOut, '/path/notify-cli'))).not.toContain('withdrawn')
})

it('reports failures as CliError with the code the CLI names and the exit status', async () => {
  const notFound = commandError({ stderr: 'cli: Not Found (HTTP 404)\n', code: 1 })
  expect(notFound).toBeInstanceOf(CliError)
  expect(notFound).toMatchObject({ message: 'cli: Not Found (HTTP 404)', code: 404, exitCode: 1 })
  expect(commandError({ stderr: JSON.stringify({ error: { code: 230011, message: 'The message is recalled' } }),
    code: 1 })).toMatchObject({ message: 'The message is recalled (230011)', code: 230011 })
  // A cancelled command stays an AbortError so callers can distinguish cancellation from failure.
  const aborted = Object.assign(new Error('The operation was aborted'), { name: 'AbortError', stderr: '' })
  expect(commandError(aborted)).toBe(aborted)
  const controller = new AbortController()
  const running = commands(controller.signal).run('sleep', ['5'])
  controller.abort()
  await expect(running).rejects.toMatchObject({ name: 'AbortError' })
})

it('stops a running command when the signal of its work aborts, or the lifetime, and leaves the other work running', async () => {
  const lifetime = new AbortController(), work = new AbortController()
  const value = commands(lifetime.signal)
  const started = Date.now()
  const running = value.withSignal(work.signal).run('sleep', ['5'])
  work.abort()
  await expect(running).rejects.toThrow()
  // Only commands bound to the aborted work signal stop.
  expect(await value.run('echo', ['still'])).toBe('still\n')
  const other = value.withSignal(new AbortController().signal).run('sleep', ['5'])
  lifetime.abort()
  await expect(other).rejects.toThrow()
  expect(Date.now() - started).toBeLessThan(4000)
})

it('keeps the items of a list that validate, and skips and counts one that does not', () => {
  const item = z.looseObject({ id: z.number() })
  expect(validItems(item, [{ id: 1 }, { id: 2 }])).toEqual([{ id: 1 }, { id: 2 }])
  const tally = { skipped: 0 }
  expect(validItems(item, [{ id: 1 }, { id: 'two' }], tally)).toEqual([{ id: 1 }])
  expect(tally).toEqual({ skipped: 1 })
})

// Dropped: 'uses the agent account's GitHub CLI and preserves literal shell metacharacters in argv': the account CLI is gone; the argv half is the first case above, on `git`.
// Dropped: 'refuses Feishu commands when the deployment has no Feishu bot': no chat Source and no Deployment.
// Dropped: 'reconciles an uncertain GitHub send with its stable marker': no GitHub Source.
// Dropped: 'posts the reply as the model wrote it, only to the fixed repository': no GitHub Source.
// Dropped: 'routes review-comment replies to the root review comment': no GitHub Source.
// Dropped: 'uses Feishu bot identity and one idempotency key on retries': no chat Source.
// Dropped: 'Channels drop a Feishu reply to a recalled message or one Feishu no longer finds, and say how to add the bot to a chat': no chat Source.
// Dropped: 'Channels keep a Feishu reply whose command timed out for a retry, whatever its text says': no chat Source; the timeout message is checked above.
// Dropped: 'Channels drop a GitHub reply to an Issue that is deleted or locked, and keep others for a retry': no GitHub Source.
// Dropped: 'Channels reply on the PR's conversation when the review comment a reply points at is gone': no GitHub Source.
// Dropped: 'Channels link each address to its page with its label': the chat and GitHub channel kinds are gone.
// Dropped: 'GitHub calls go only to paths inside the configured repository, and validate what GitHub answers': `api` is gone with the account CLI.
// Dropped: 'GitHub calls read every page of a list, and skip and count an item that does not validate': `pages` is gone; its skip-and-count rule is the `validItems` case above.
// Dropped: 'says how to add the bot to a chat when Feishu answers that it is not a member, and keeps the code': no chat Source.
// Dropped (part): the chat CLI's `ok: false` answer in 'reports failures as CliError with the code the CLI names and the exit status': that CLI wrapper is gone.
