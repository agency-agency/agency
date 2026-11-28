/**
 * Standing workers (plan P2 F18): the helpers the floor keeps up with no Ticket, as `floor.jsonc`'s
 * `standing` block names them, each bound by a `worker-binding:` row. `agency up` brings them back honestly (OpenRig's
 * honest restore, as a concept): a bound terminal that still runs the same program on the core hc follows is `resumed`; a
 * lost one whose harness thread was recorded and whose entry says how to resume it is `rebuilt` in a new terminal; any
 * other starts `fresh`, and only when the person asked for that (`--fresh`). `--plan` says what each would be and changes
 * nothing. `agency adopt` binds a terminal the floor did not start; it refuses a person's terminal (an `owner` label)
 * unless forced. `agency down` stops what the floor started and releases what a person handed it.
 *
 * Every launch goes through the `floor/worker-launch` waterfall like an Assignment's, carries the floor's labels
 * (`floor.role` worker, no Ticket), and gets a launch token and an MCP config under the state dir. A standing helper has no
 * control identity: it reaches nothing on the control socket, and a person or a worker types to it. One whose entry says
 * `takesTickets` is also handed Assignments (`standing-loan.ts`); while it carries one, its token proves that Assignment's worker.
 */
import { open, rm } from 'node:fs/promises'
import { constants } from 'node:fs'
import { join } from 'node:path'
import { issueToken, privateDir, revokeToken, workerEnv, type IssuedToken } from '@agency/rpc'
import { floorLabels, HcPortError, LABEL, type HcPort, type HcTerminal } from '@factory-floor/hc'
import { KV, type Store, type WorkerBinding } from '@factory-floor/store'
import { inherited } from '../executor/brief.ts'
import { isValidName } from '../executor/names.ts'
import { fillArgv, finishArgv, passEnvOf, placeholdersOf, recipeArgv } from '../executor/recipes.ts'
import { removeKilled } from '../executor/removal.ts'
import type { Machine, StandingWorker } from '../machine.ts'
import type { WorkerLaunch, WorkerView } from '../runtime-types.ts'

/** `agency up`'s modes: say what would happen; bring back what can come back; and also start fresh what cannot. */
export type UpMode = 'plan' | 'existing' | 'fresh'
export type Restore = WorkerBinding['restore']
/** The label a person's own terminal carries (`owner=tom`): the floor adopts one only when forced. */
export const OWNER_LABEL = 'owner'
/** The prefix of every label the floor sets (`floor.id`, `floor.worker`, ...): releasing a terminal removes each one. */
export const FLOOR_PREFIX = 'floor.'
/** The recipe name a standing binding records when an adopted terminal names none. */
export const ADOPTED_RECIPE = 'adopted'

/** One standing worker in `agency up`'s answer: how it comes back, and what `up` did about it. */
export interface UpRow {
  worker: string
  role: 'worker'
  recipe: string
  /** `resumed`: its terminal still runs. `rebuilt`: a new terminal resumes its recorded thread. `fresh`: a new thread. */
  restore: Restore
  /** `planned` (plan mode), `kept` (resumed), `launched` (rebuilt or fresh), `held` (only fresh is left, and not asked for), `failed`. */
  action: 'planned' | 'kept' | 'launched' | 'held' | 'failed'
  address?: string
  why: string
}

/** One standing worker in `agency down`'s answer. */
export interface DownRow {
  worker: string
  role: 'worker'
  /** `stopped`: the floor killed the terminal it started. `released`: an adopted terminal lost the floor's labels and runs on. `gone`: nothing ran. `failed`: hc refused the kill or the release (see `warning`); its binding is as it was. */
  action: 'stopped' | 'released' | 'gone' | 'failed'
  address: string
  /** What stayed undone: a terminal hc still holds after its kill, or why this worker could not be taken down. */
  warning?: string
}

/** What `agency adopt` bound, and what the adopted program needs to reach the floor as that worker. */
export interface Adopted {
  worker: string
  role: 'worker'
  recipe: string
  address: string
  /** The launch token's file; the program presents the token in its control `hello` (`AGENCY_FLOOR_TOKEN_FILE`). */
  tokenFile: string
  /** The MCP config for the helper's harness (`--mcp-config`), when the floor writes one. */
  mcpConfig?: string
  /** The `AGENCY_*` variables a launched worker would have had; an adopted program was started without them. */
  env: Record<string, string>
}

/** A refusal of `up`, `down` or `adopt`, by the control protocol's error kind. */
export class StandingRefused extends Error {
  constructor(readonly kind: 'not_found' | 'invalid_params' | 'forbidden' | 'conflict' | 'unavailable', message: string) { super(message) }
}

export interface StandingLog {
  info(format: string, ...args: unknown[]): void
  warn(format: string, ...args: unknown[]): void
}

/** What the standing workers read and call. */
export interface StandingHost {
  readonly store: Pick<Store, 'get' | 'set' | 'delete' | 'keys' | 'appendEvent'>
  readonly machine: Pick<Machine, 'stateDir' | 'recipes' | 'cwd' | 'env' | 'passEnv' | 'standing'>
  /** The `floor.id` label of every terminal this floor runs. */
  readonly masterId: string
  /** hc as the floor's caller. */
  readonly hc: Pick<HcPort, 'hello' | 'get' | 'list' | 'run' | 'kill' | 'rm' | 'label'>
  /** The control socket of the floor (a helper's `AGENCY_FLOOR_SOCKET` when no worker-only socket is served). */
  readonly socket: string
  /**
   * The worker-only socket a standing helper is handed (R22); default `socket`. A helper has no control identity on either,
   * so a sandbox that binds the worker-only socket gives it nothing.
   */
  readonly workerSocket?: string
  /** The brief a fresh standing worker starts with. */
  brief(worker: StandingWorker): string
  /** Runs the `floor/worker-launch` waterfall over `launch`, then `run` with it; a listener that does not go on vetoes it. */
  launch<T>(launch: WorkerLaunch, run: (launch: WorkerLaunch) => Promise<T>): Promise<T>
  /** Writes the MCP config of launch `id` with `env` for its bridge and returns its path. */
  mcpConfig?(id: string, env: Record<string, string>): Promise<string>
  started?(worker: WorkerView): void
  ended?(worker: WorkerView): void
  /** The floor's own environment, which `passEnv` copies from. */
  environment?(): NodeJS.ProcessEnv
  now?(): Date
  readonly log: StandingLog
}

/** The id of a standing worker's launch token, MCP config and brief file. */
export const standingId = (name: string): string => `standing-${name}`
const BRIEF_DIR = 'briefs'
const TOKEN_DIR = 'tokens'

/**
 * A fresh launch token for the standing worker `worker`, in the file its program reads (`AGENCY_FLOOR_TOKEN_FILE`): the one
 * before it stops working. A loan (`standing-loan.ts`) issues it again for the Assignment, and giving back for the worker.
 */
export async function standingToken(stateDir: string, worker: string): Promise<IssuedToken> {
  const dir = join(stateDir, TOKEN_DIR)
  await revokeToken(dir, standingId(worker))
  return issueToken(dir, standingId(worker))
}

/** Whether `terminal` is the live program `binding` bound: same core, our labels, the same pid. */
export function stillBound(binding: WorkerBinding, terminal: HcTerminal | undefined, core: string, masterId: string): boolean {
  return binding.core === core && terminal !== undefined && terminal.state === 'live' && terminal.labels[LABEL.id] === masterId
    && terminal.labels[LABEL.worker] === binding.worker
    && (binding.pid === undefined || typeof terminal.pid !== 'number' || terminal.pid === binding.pid)
}

/** How a standing worker comes back now, and why: the honest-restore rule. */
export function restoreOf(entry: Pick<StandingWorker, 'resume'> | undefined, binding: WorkerBinding | undefined, terminal: HcTerminal | undefined,
  core: string, masterId: string): { restore: Restore; why: string } {
  if (binding && stillBound(binding, terminal, core, masterId)) {
    return { restore: 'resumed', why: `terminal ${binding.address} still runs it${typeof terminal?.pid === 'number' ? ` (pid ${terminal.pid})` : ''}` }
  }
  const lost = binding ? `its terminal ${binding.address} on core ${binding.core} is gone` : 'it was never bound'
  if (binding?.sessionId && entry?.resume) return { restore: 'rebuilt', why: `${lost}; a new terminal resumes its thread ${binding.sessionId}` }
  const cannot = !binding ? '' : !binding.sessionId ? ', and no harness thread was recorded' : ', and its entry names no resume argv'
  return { restore: 'fresh', why: `${lost}${cannot}` }
}

const viewOf = (binding: WorkerBinding, state: WorkerView['state']): WorkerView => ({ worker: binding.worker, role: binding.role,
  address: binding.address, core: binding.core, recipe: binding.recipe, harness: binding.harness ?? '', cwd: binding.cwd ?? '',
  ...binding.sessionId ? { sessionId: binding.sessionId } : {}, ...binding.transcriptPath ? { transcriptPath: binding.transcriptPath } : {},
  ...binding.configDir ? { configDir: binding.configDir } : {}, state })

/** The floor's standing workers: `up`, `down` and `adopt`. */
export class Standing {
  constructor(private readonly host: StandingHost) {}

  /** The standing workers floor.jsonc names. */
  entries(): StandingWorker[] { return this.host.machine.standing ?? [] }

  /**
   * Brings the standing workers up: `plan` says what each would be, `existing` keeps the live ones and rebuilds the
   * resumable ones, `fresh` also starts the rest. A worker bound by adoption that floor.jsonc does not name is listed and
   * kept or held, never launched.
   * @throws StandingRefused `unavailable` when hc follows no core.
   */
  async up(mode: UpMode): Promise<UpRow[]> {
    const { store, hc } = this.host
    const core = await this.coreId()
    const names = new Set(this.entries().map(entry => entry.name))
    const adoptedOnly = store.keys(KV.workers.binding).map(key => store.get(key)).filter((binding): binding is WorkerBinding =>
      binding !== undefined && !names.has(binding.worker))
    const rows: UpRow[] = []
    for (const item of [...this.entries().map(entry => ({ entry, name: entry.name })), ...adoptedOnly.map(binding => ({ entry: undefined, name: binding.worker }))]) {
      const binding = store.get(KV.workers.binding(item.name))
      const role = item.entry?.role ?? binding?.role ?? 'worker'
      const recipe = item.entry?.recipe ?? binding?.recipe ?? ADOPTED_RECIPE
      const terminal = binding && binding.core === core ? await hc.get(binding.address) : undefined
      const { restore, why } = restoreOf(item.entry, binding, terminal, core, this.host.masterId)
      const row: UpRow = { worker: item.name, role, recipe, restore, action: 'planned', ...binding && restore === 'resumed' ? { address: binding.address } : {}, why }
      // A second live terminal that carries the bound worker's labels: the binding names the one that is the worker.
      const twins = binding && restore === 'resumed' ? await this.twins(binding) : []
      if (mode === 'plan') { rows.push(twins.length ? { ...row, why: `${why}; ${this.twinsReason(twins, binding!)}, and agency up stops it` } : row); continue }
      if (restore === 'resumed') {
        store.set(KV.workers.binding(item.name), { ...binding!, restore: 'resumed' })
        const fenced = twins.length ? await this.fence(twins, binding!) : undefined
        rows.push({ ...row, action: 'kept', ...fenced ? { why: `${why}; ${fenced}` } : {} })
        continue
      }
      if (!item.entry) { rows.push({ ...row, action: 'held', why: `${why}; floor.jsonc names no standing worker ${item.name}: adopt a terminal again` }); continue }
      if (restore === 'fresh' && mode !== 'fresh') { rows.push({ ...row, action: 'held', why: `${why}: only a fresh start is left (agency up --fresh)` }); continue }
      try {
        const launched = await this.launch(item.entry, core, restore, restore === 'rebuilt' ? binding!.sessionId : undefined, binding)
        rows.push({ ...row, action: 'launched', address: launched.address })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        this.host.log.warn('standing worker %s did not start: %s', item.name, message)
        rows.push({ ...row, action: 'failed', why: `${why}; the launch failed: ${message}` })
      }
    }
    if (mode !== 'plan') store.appendEvent({ type: 'standing.up', at: this.isoNow(), data: { mode, workers: rows.map(({ worker, restore, action }) => ({ worker, restore, action })) } })
    return rows
  }

  /** The other live terminals of this floor that carry the standing worker's labels: duplicates of the one `binding` names. */
  private async twins(binding: WorkerBinding): Promise<HcTerminal[]> {
    const { hc, masterId } = this.host
    const found = await hc.list({ labels: { [LABEL.id]: masterId, [LABEL.worker]: binding.worker } })
    return found.filter(terminal => terminal.state === 'live' && terminal.address !== binding.address)
  }

  private twinsReason(twins: readonly HcTerminal[], binding: WorkerBinding): string {
    return `${twins.length === 1 ? `terminal ${twins[0]!.address} carries` : `terminals ${twins.map(twin => twin.address).join(', ')} carry`} its labels `
      + `but ${binding.address} is the one it is bound to`
  }

  /** Stops the duplicates of a standing worker and records each stop, with its reason, as the event `terminal.fenced`. */
  private async fence(twins: readonly HcTerminal[], binding: WorkerBinding): Promise<string> {
    const reason = this.twinsReason(twins, binding)
    const outcomes: string[] = []
    for (const twin of twins) {
      let action: string
      try { action = await removeKilled(this.host.hc, await this.host.hc.kill(twin.address)) === 'live' ? 'stop-sent' : 'stopped' }
      catch (error) { action = 'stop-failed'; this.host.log.warn('could not stop %s, a duplicate of standing worker %s: %s', twin.address, binding.worker, error instanceof Error ? error.message : String(error)) }
      this.host.store.appendEvent({ type: 'terminal.fenced', at: this.isoNow(), data: { address: twin.address, name: twin.name, worker: binding.worker, action, reason } })
      outcomes.push(`${twin.address} ${action}`)
    }
    this.host.log.warn('standing worker %s: %s (%s)', binding.worker, reason, outcomes.join(', '))
    return `${reason} (${outcomes.join(', ')})`
  }

  /** Takes the standing workers down: kills the terminals the floor started (their bindings stay, for a rebuild) and releases adopted ones. */
  async down(reason: string): Promise<DownRow[]> {
    const { store } = this.host
    const core = await this.coreId().catch(() => null)
    const rows: DownRow[] = []
    for (const key of store.keys(KV.workers.binding)) {
      const binding = store.get(key)
      if (!binding) continue
      // One worker's failure is its own row: the others are still taken down.
      try {
        rows.push(await this.downOne(key, binding, core))
      } catch (error) {
        const warning = error instanceof Error ? error.message : String(error)
        this.host.log.warn('the floor could not take the standing worker %s (%s) down: %s', binding.worker, binding.address, warning)
        rows.push({ worker: binding.worker, role: binding.role, action: 'failed', address: binding.address, warning })
      }
    }
    store.appendEvent({ type: 'standing.down', at: this.isoNow(), data: { reason, workers: rows } })
    return rows
  }

  /** Takes one standing worker down, as `down` does for each; throws when hc refuses the kill or the release. */
  private async downOne(key: string, binding: WorkerBinding, core: string | null): Promise<DownRow> {
    const { store, hc, masterId } = this.host
    const terminal = core !== null && binding.core === core ? await hc.get(binding.address) : undefined
    const ours = core !== null && stillBound(binding, terminal, core, masterId)
    const { tokenSha256: _revoked, ...kept } = binding
    let action: DownRow['action'] = 'gone'
    let warning: string | undefined
    if (binding.adopted) {
      if (ours && terminal) {
        // Every floor label goes, the Assignment's of a loan included.
        await hc.label(binding.address, Object.fromEntries(Object.keys(terminal.labels).filter(label => label.startsWith(FLOOR_PREFIX)).map(label => [label, ''])))
        action = 'released'
      }
      store.delete(key)
    } else {
      if (ours) {
        // The worker is stopped once killed; a terminal hc still holds after that is said.
        const left = await removeKilled(hc, await hc.kill(binding.address)).then(
          cleared => cleared === 'live' ? 'its program was still ending after its kill' : undefined,
          (error: unknown) => error instanceof Error ? error.message : String(error))
        if (left) {
          warning = left
          this.host.log.warn('the floor could not remove the stopped standing worker %s (%s), which stays in hc: %s', binding.worker, binding.address, left)
        }
        action = 'stopped'
      }
      store.set(KV.workers.binding(binding.worker), kept)
    }
    // The token goes once hc has let the worker go: a worker still running keeps its way to the floor.
    await revokeToken(join(this.host.machine.stateDir, TOKEN_DIR), standingId(binding.worker))
    if (ours) this.host.ended?.(viewOf(binding, 'ended'))
    return { worker: binding.worker, role: binding.role, action, address: binding.address, ...warning ? { warning } : {} }
  }

  /**
   * Binds the live hc terminal `terminal` (an address or a name) as the standing worker `as`. Its role and recipe are the
   * floor.jsonc entry's of that name, else `role` (default `worker`) and `recipe`.
   * @throws StandingRefused `not_found` (no such terminal), `conflict` (it ended, it is a Ticket's worker, or `as` is
   * bound to another live terminal), `forbidden` (another floor's terminal, or a person's without `force`),
   * `invalid_params` (`as` is not an hc terminal name).
   */
  async adopt(terminal: string, as: string, options: { force?: boolean; role?: 'worker'; recipe?: string } = {}): Promise<Adopted> {
    const { store, hc, masterId, machine } = this.host
    if (!isValidName(as)) throw new StandingRefused('invalid_params', `${as} is not an hc terminal name: 1-32 of [a-z0-9-_.], starting alphanumeric, not id-shaped`)
    const core = await this.coreId()
    const found = await hc.get(terminal)
    if (!found) throw new StandingRefused('not_found', `hc has no terminal ${terminal}`)
    if (found.state !== 'live') throw new StandingRefused('conflict', `terminal ${found.address} has finished`)
    const labels = found.labels
    const floor = labels[LABEL.id]
    if (floor !== undefined && floor !== '' && floor !== masterId) throw new StandingRefused('forbidden', `terminal ${found.address} belongs to the floor ${floor}`)
    if (floor === masterId && labels[LABEL.assignment]) {
      throw new StandingRefused('conflict', `terminal ${found.address} is the worker of ticket ${labels[LABEL.ticket] ?? '?'}; it ends with its Ticket`)
    }
    const owner = labels[OWNER_LABEL]
    if (owner !== undefined && owner !== '' && !options.force) {
      throw new StandingRefused('forbidden', `terminal ${found.address} is labelled ${OWNER_LABEL}=${owner}: a person's own terminal; agency adopt --force takes it anyway`)
    }
    const entry = this.entries().find(item => item.name === as)
    const role = entry?.role ?? options.role ?? 'worker'
    const recipe = entry?.recipe ?? options.recipe ?? ADOPTED_RECIPE
    for (const key of store.keys(KV.workers.binding)) {
      const other = store.get(key)
      if (!other || other.address === found.address && other.core === core && other.worker === as) continue
      const live = other.core === core ? stillBound(other, await hc.get(other.address), core, masterId) : false
      if (!live) continue
      if (other.worker === as) throw new StandingRefused('conflict', `${as} is bound to the live terminal ${other.address}: agency down first`)
      if (other.address === found.address && other.core === core) throw new StandingRefused('conflict', `terminal ${found.address} is bound as ${other.worker} already`)
    }
    const id = standingId(as)
    const token = await standingToken(machine.stateDir, as)
    const env = workerEnv({ socket: this.socket(), tokenFile: token.file, worker: as, recipe })
    const mcpConfig = this.host.mcpConfig ? await this.host.mcpConfig(id, env) : undefined
    await hc.label(found.address, floorLabels({ masterId, worker: as, role, recipe }))
    const harness = entry ? machine.recipes[entry.recipe]?.harness : undefined
    const binding: WorkerBinding = { worker: as, core, address: found.address, recipe, harness: harness ?? found.foreground?.name ?? '', cwd: found.cwd,
      role, tokenSha256: token.sha256, restore: 'resumed', ...typeof found.pid === 'number' ? { pid: found.pid } : {}, adopted: true,
      boundAt: this.isoNow() }
    store.set(KV.workers.binding(as), binding)
    store.appendEvent({ type: 'worker.adopted', at: binding.boundAt, data: { worker: as, role, recipe, address: found.address, core, forced: !!options.force && owner !== undefined } })
    this.host.started?.(viewOf(binding, 'running'))
    return { worker: as, role, recipe, address: found.address, tokenFile: token.file, ...mcpConfig ? { mcpConfig } : {}, env }
  }

  /** Launches a standing worker: fresh from its recipe, or rebuilt from its resume argv with the recorded thread. */
  private async launch(entry: StandingWorker, core: string, restore: 'rebuilt' | 'fresh', sessionId: string | undefined,
    old: WorkerBinding | undefined): Promise<WorkerBinding> {
    const { machine, masterId, hc, store } = this.host
    const recipe = machine.recipes[entry.recipe]
    if (!recipe) throw new StandingRefused('not_found', `no recipe ${entry.recipe} for the standing worker ${entry.name}`)
    const id = standingId(entry.name)
    const cwd = entry.cwd ?? recipe.cwd ?? machine.cwd
    const token = await standingToken(machine.stateDir, entry.name)
    const agency = workerEnv({ socket: this.socket(), tokenFile: token.file, worker: entry.name, recipe: entry.recipe })
    const template = restore === 'rebuilt' ? entry.resume! : recipe.argv ?? []
    const wantsMcp = placeholdersOf(template).includes('mcpConfig')
    const mcpConfig = this.host.mcpConfig ? await this.host.mcpConfig(id, agency) : undefined
    if (wantsMcp && mcpConfig === undefined) throw new Error(`the argv of ${entry.name} reads {mcpConfig}, but this floor writes no MCP config`)
    const briefFile = await this.writeBrief(id, this.host.brief(entry))
    const brief = { text: `Read your brief at ${briefFile}`, file: briefFile }
    const argv = restore === 'rebuilt'
      ? fillArgv(entry.resume!, { sessionId: sessionId!, worker: entry.name, brief: brief.text, briefFile, ...mcpConfig ? { mcpConfig } : {} })
      : recipeArgv(recipe, brief, { worker: entry.name, ...mcpConfig ? { mcpConfig } : {} })
    const env = { ...inherited(passEnvOf(machine, recipe), this.host.environment?.() ?? process.env), ...machine.env, ...recipe.env, ...agency }
    const launch: WorkerLaunch = { argv, env, cwd, recipe: entry.recipe, harness: recipe.harness, worker: entry.name,
      binding: sessionId ? { sessionId, ...old?.transcriptPath ? { transcriptPath: old.transcriptPath } : {}, ...old?.configDir ? { configDir: old.configDir } : {} } : {} }
    const labels = floorLabels({ masterId, worker: entry.name, role: entry.role, recipe: entry.recipe })
    const terminal = await this.host.launch(launch, async decorated => {
      const request = { argv: finishArgv(decorated.argv, decorated.binding.sessionId), cwd: decorated.cwd, env: decorated.env, labels, name: entry.name,
        outlive_parent: true as const, no_parent: true as const, no_notify: true as const }
      try {
        return await hc.run(request)
      } catch (error) {
        // A name still held, or a run that got no answer: the terminal that holds the name is ours only if its labels say so.
        if (!(error instanceof HcPortError) || (error.kind !== 'name_taken' && !error.uncertain)) throw error
        const holder = await hc.get(entry.name)
        if (holder?.state === 'live' && holder.labels[LABEL.id] === masterId && holder.labels[LABEL.worker] === entry.name) return holder
        throw error
      }
    })
    const binding: WorkerBinding = { worker: entry.name, core, address: terminal.address, recipe: entry.recipe, harness: recipe.harness, cwd, role: entry.role,
      tokenSha256: token.sha256, restore, ...launch.binding.sessionId ? { sessionId: launch.binding.sessionId } : {},
      ...launch.binding.transcriptPath ? { transcriptPath: launch.binding.transcriptPath } : {},
      ...launch.binding.configDir ? { configDir: launch.binding.configDir } : {},
      ...typeof terminal.pid === 'number' ? { pid: terminal.pid } : {}, boundAt: this.isoNow() }
    store.set(KV.workers.binding(entry.name), binding)
    this.host.log.info('standing worker %s (%s) %s in %s', entry.name, entry.role, restore, terminal.address)
    this.host.started?.(viewOf(binding, 'running'))
    return binding
  }

  /** The socket a standing helper is handed: the worker-only one. */
  private socket(): string { return this.host.workerSocket ?? this.host.socket }

  /** Writes `text` to the brief file of `id` (0600 in a 0700 directory), replacing an earlier one. */
  private async writeBrief(id: string, text: string): Promise<string> {
    const dir = join(this.host.machine.stateDir, BRIEF_DIR)
    await privateDir(dir)
    const file = join(dir, `${id}.md`)
    await rm(file, { force: true })
    const handle = await open(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
    try { await handle.writeFile(text, 'utf8') } finally { await handle.close() }
    return file
  }

  private async coreId(): Promise<string> {
    try {
      return (await this.host.hc.hello()).core.id
    } catch (error) {
      if (error instanceof HcPortError) throw new StandingRefused('unavailable', `hc does not answer: ${error.message}`)
      throw error
    }
  }

  private isoNow(): string { return (this.host.now?.() ?? new Date()).toISOString() }
}
