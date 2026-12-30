import { Context, Service } from '@deepseek-ai/cordis'
import { isNullable } from '@deepseek-ai/cosmokit'
import { Entry, type EntryOptions } from './entry.ts'
import { EntryTree } from './tree.ts'
import { EntryValidationError, formatIssues, formatLocation, relocate, validateOptions, type Issue } from './utils.ts'

/** Runtime owner for a list of child loader entries. */
export class EntryGroup {
  static readonly key = Symbol.for('cordis.group')

  public data: EntryOptions[] = []
  private _revision = 0
  private _released: Promise<void> = Promise.resolve()

  constructor(public ctx: Context, public tree: EntryTree) {
    const entry = ctx.fiber.entry
    if (entry) entry.subgroup = this
  }

  get context(): Context {
    return this.ctx
  }

  /**
   * Create or replace the entry for `options`. Invalid options reject with `EntryValidationError` and dispose any entry already registered under their id.
   * @returns The full entry id.
   */
  async create(options: Omit<EntryOptions, 'id'>) {
    const issues = validateOptions(options, EntryTree.sep)
    if (issues.length) throw this._reject(options as EntryOptions, issues)
    const id = this.tree.ensureId(options)
    const entry: Entry = this.tree.store[id] ??= new Entry(this.ctx.loader)
    // Entry may be moved from another group,
    // so we need to update the parent reference.
    entry.parent = this
    // Use `create: true` to replace existing entry.options.
    await entry.update(options, true, true)
    return entry.id
  }

  /**
   * Stack frames for an entry of this group, followed by those of the owning entries.
   * @param id - Tree-local entry id.
   * @returns Frames that point at the entries' source positions.
   */
  getOuterStack(id: string): string[] {
    const location = this.tree.getLocation(id, [])
    const frames = location ? [`    at ${id} (${formatLocation(location)})`] : []
    return [...frames, ...this.ctx.fiber.entry?.getOuterStack() ?? []]
  }

  private _reject(options: EntryOptions, issues: Issue[]) {
    const error = new EntryValidationError(issues)
    const id = options?.id
    if (isNullable(id)) return error
    // unregistered first, so the disposal is not taken for a self-dispose
    const entry = this.tree.store[id]
    if (entry) {
      delete this.tree.store[id]
      entry.fiber?.dispose()
      this.context.emit('loader/partial-dispose', entry, entry.options, false)
    }
    const frames = this.getOuterStack(id)
    if (!frames.length) return error
    const locate = (path: PropertyKey[]) => this.tree.getLocation(id, path)
    relocate(error, formatIssues('invalid entry options', issues, locate), frames)
    return error
  }

  unlink(options: EntryOptions) {
    const config = this.data
    const index = config.findIndex(item => item?.id === options.id)
    if (index >= 0) config.splice(index, 1)
  }

  remove(id: string, isDispose = false) {
    const entry = this.tree.store[id]
    if (!entry || entry.parent !== this) return
    // Unregister before disposal so Loader can distinguish removal from self-disposal.
    delete this.tree.store[id]
    const disposed = entry.fiber?.dispose()
    if (!isDispose) {
      this.unlink(entry.options)
    }
    this.context.emit('loader/partial-dispose', entry, entry.options, false)
    return disposed
  }

  async update(config: EntryOptions[]) {
    const oldConfig = this.data as EntryOptions[]
    this.data = config
    const revision = ++this._revision
    const oldMap = Object.fromEntries(oldConfig.map(options => [options?.id, options]))
    // non-objects are rejected by `create`
    const newMap = Object.fromEntries(config.map(options => [options?.id ?? Symbol('anonymous'), options]))

    // update inner plugins
    const ids = Reflect.ownKeys({ ...oldMap, ...newMap }) as string[]
    const reconcile = async (id: string) => {
      if (newMap[id]) {
        await this.create(newMap[id]).catch((error) => {
          this.ctx.logger.error(error)
        })
      } else {
        await this.remove(id)?.catch((error) => {
          this.ctx.logger.error(error)
        })
      }
    }
    // Running rows that leave or turn disabled are disposed first, so a row that
    // replaces one finds its services released (VENDORED.md P71).
    const leaving = ids.filter(id => this.tree.store[id]?.fiber && !newMap[id]?.group && (!newMap[id] || newMap[id].disabled))
    // A running row that names another module now is another plugin: the old one is disposed with the leaving rows,
    // and the second step creates the row anew (VENDORED.md P74).
    const renamed = ids.filter(id => newMap[id] && !leaving.includes(id)
      && this.tree.store[id]?.fiber && this.tree.store[id].options.name !== newMap[id].name)
    const release = async (id: string) => {
      await this.tree.store[id].parent.remove(id, true)?.catch((error) => {
        this.ctx.logger.error(error)
      })
    }
    // An overlapping update waits for the earlier one's disposals too: those rows have no running fiber any more.
    const released = Promise.all([this._released, ...leaving.map(reconcile), ...renamed.map(release)])
    this._released = released.then(() => {}, () => {})
    await released
    // While the disposals ran, a later update or stop() may have replaced this list, or a row may have been removed.
    const due = (id: string) => newMap[id]
      ? revision === this._revision && config.includes(newMap[id])
      : !this.data.some(options => options?.id === id)
    await Promise.all(ids.filter(id => !leaving.includes(id) && due(id)).map(reconcile))
  }

  stop() {
    this._revision++
    for (const options of this.data) {
      this.remove(options.id, true)
    }
  }
}

/** Plugin that mounts a nested loader entry group. */
export class Group extends EntryGroup {
  static initial: Omit<EntryOptions, 'id'>[] = []
  static readonly [EntryGroup.key] = true

  constructor(public ctx: Context, public config: EntryOptions[]) {
    super(ctx, ctx.fiber.entry!.parent.tree)
    ctx.on('internal/update', config => this.update(config))
  }

  async* [Service.init]() {
    yield () => this.stop()
    await this.update(this.config)
  }
}
