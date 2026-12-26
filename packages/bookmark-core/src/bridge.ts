import { boardFrom, canManage, equal, requireSafe, resume, rootOptions, roots, snapshotNode, switchPlan } from './tree.ts'
import { collect, projection } from './reconcile.ts'
import type {
  ApplyRequest, BackupRequest, Binding, BindOptions, BoundSpace, BridgeOptions, CaptureOptions,
  InitialBinding, Job, NativeNode, NativeRequest, NodeRecord, Plan, Preview, Progress, RemoteState,
  Scope, Space, SyncOptions,
} from './types.ts'

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isSpace(value: unknown): value is Space {
  return isObject(value) && typeof value.id === 'string' && typeof value.name === 'string'
}

function isNode(value: unknown): value is NodeRecord {
  return isObject(value) && typeof value.id === 'string' && typeof value.spaceId === 'string' &&
    (value.parentId === null || typeof value.parentId === 'string') &&
    (value.type === 'folder' || value.type === 'bookmark') &&
    typeof value.title === 'string' && typeof value.url === 'string' && Number.isFinite(value.sort) &&
    (value.deletedAt === null || Number.isSafeInteger(value.deletedAt))
}

function isPage(value: Record<string, unknown>): value is Record<string, unknown> & RemoteState {
  return Number.isSafeInteger(value.revision) &&
    Array.isArray(value.spaces) && value.spaces.every(isSpace) &&
    Array.isArray(value.nodes) && value.nodes.every(isNode) &&
    (value.nextOffset == null || Number.isSafeInteger(value.nextOffset))
}

export class Bridge {
  private readonly storage: BridgeOptions['storage']
  private readonly api: BridgeOptions['api']
  private readonly send: BridgeOptions['send']

  constructor(options: BridgeOptions) {
    this.storage = options.storage
    this.api = options.api
    this.send = options.send
  }

  native(message: { action: 'open' }): Promise<{ ok: true; url: string }>
  native(message: Extract<NativeRequest, { action: 'state' }>): Promise<RemoteState>
  native(message: ApplyRequest): Promise<{ status: 'queued' | 'committed' }>
  native(message: BackupRequest): Promise<{ ok: true }>
  async native(message: NativeRequest): Promise<unknown> {
    const data = await this.send(message)
    requireSafe(isObject(data) && data.ok === true,
      isObject(data) && typeof data.error === 'string' ? data.error : '本地服务未回应，请检查 Yopo Native Host 注册。')
    if (message.action === 'open') requireSafe(typeof data.url === 'string', '未返回本机导航地址。')
    if (message.action === 'state') requireSafe(isPage(data), '书签数据格式无效，已暂停。')
    if (message.action === 'apply') requireSafe(data.status === 'queued' || data.status === 'committed', '服务未确认操作。')
    return data
  }

  async state(wake = true): Promise<RemoteState> {
    let offset = 0, revision: number | undefined
    const all: NodeRecord[] = []
    do {
      const page = await this.native({ action: 'state', wake, offset })
      revision ??= page.revision
      requireSafe(revision === page.revision, '读取时其他设备提交了修改，请重试。')
      all.push(...page.nodes)
      if (page.nextOffset == null) return { ...page, nodes: all }
      requireSafe(page.nextOffset > offset && page.nextOffset === all.length, '返回分页无效。')
      offset = page.nextOffset
    } while (true)
  }

  private async backup(reason: BackupRequest['reason'], binding: InitialBinding, before: NativeNode[]): Promise<void> {
    await this.native({
      action: 'backup', wake: true, id: crypto.randomUUID(),
      clientId: binding.clientId, reason, backup: { before, binding },
    })
  }

  async preview(requested?: Scope): Promise<Preview> {
    const { choices, details } = rootOptions(await this.api.getTree())
    const pair = requested === undefined ? choices[0] : choices.find(c => c.scope === requested)
    requireSafe(pair, '无法配对同一范围的书签目录。' + details + '请在浏览器的书签管理器中检查可用目录。')
    const { bar, other, scope } = pair
    const remote = await this.state()
    const spaces = remote.spaces.map(({ id, name }) => ({ id, name }))
    const token = crypto.randomUUID()
    await this.storage.set({
      preview: { token, scope, spaces, bar: bar.children.map(snapshotNode), barId: bar.id, otherId: other.id },
    })
    return {
      token, scope, choices: choices.map(c => ({ scope: c.scope, count: c.bar.children.length })),
      spaces, total: remote.nodes.filter(n => n.deletedAt == null).length,
      items: bar.children.map(n => ({
        id: n.id,
        title: n.title || n.url || (n.unmodifiable === 'separator' ? '分隔线' : '未命名'),
        allowed: canManage(n, scope),
      })),
    }
  }

  async bind({ token, active, selected, allowAccount, allowFirefox }: BindOptions): Promise<void> {
    const { binding, preview } = await this.storage.get(['binding', 'preview'])
    requireSafe(!binding && preview && preview.token === token, '接入预览已失效，请重新预览。')
    const scope = preview.scope ?? 'local'
    requireSafe(scope !== 'account' || allowAccount === true, '请先确认账户书签可能同步到其他设备。')
    requireSafe(scope !== 'firefox' || allowFirefox === true, '请先确认 Firefox 书签可能同步到其他设备。')
    const remote = await this.state()
    const { bar, other } = roots(await this.api.getTree(), scope)
    requireSafe(bar.id === preview.barId && other.id === preview.otherId &&
      equal(bar.children.map(snapshotNode), preview.bar) &&
      equal(remote.spaces.map(({ id, name }) => ({ id, name })), preview.spaces),
      '书签或空间已改变，请重新预览。')
    requireSafe(remote.spaces.some(s => s.id === active), '请选择初始空间。')
    const fixed: string[] = []
    for (const child of bar.children) {
      if (!selected.includes(child.id)) fixed.push(child.id)
      else requireSafe(canManage(child, scope), '已选条目无法写入。')
    }
    const initial: InitialBinding = {
      clientId: crypto.randomUUID(), scope, bar: bar.id, other: other.id, active, fixed, spaces: preview.spaces,
    }
    // Persist the complete pre-enrolment bar locally and independently on the host.
    await this.storage.set({ initialBackup: { at: Date.now(), bar, binding: initial } })
    await this.backup('initial', initial, [bar])
    const latest = roots(await this.api.getTree(), scope)
    requireSafe(equal(latest.bar, bar) && equal(latest.other, other), '备份期间书签已变化，请重新预览。')
    const folder = async (parentId: string, title: string) => (await this.api.create({ parentId, title })).id
    const name = other.children.some(c => c.title === 'Yopo') ? 'Yopo · ' + crypto.randomUUID().slice(0, 6) : 'Yopo'
    const store = await folder(other.id, name)
    const archive = await folder(store, '本机存档')
    const spaces: BoundSpace[] = []
    for (const { id, name } of preview.spaces)
      spaces.push({ id, name, folder: await folder(store, name) })
    const b: Binding = { ...initial, store, archive, spaces, links: [] }
    const board = boardFrom(await this.api.getTree(), b)
    requireSafe(equal(board[0]?.children, preview.bar), '接入时书签发生变化，未绑定，请检查新目录。')
    await this.saveCapture(b, board, { seed: remote.nodes }, [])
    await this.sync()
  }

  async attach(id: string): Promise<void> {
    await this.sync()
    const { binding } = await this.storage.get('binding')
    requireSafe(binding, '请先绑定浏览器。')
    const { spaces } = await this.state()
    const space = spaces.find(s => s.id === id)
    requireSafe(space && !binding.spaces.some(s => s.id === id), '空间不存在或已绑定。')
    boardFrom(await this.api.getTree(), binding)
    const { id: folder } = await this.api.create({ parentId: binding.store, title: space.name })
    binding.spaces.push({ id, name: space.name, folder })
    await this.storage.set({ binding })
    await this.sync()
  }

  private async saveCapture(
    b: Binding, board: NativeNode[], options: CaptureOptions, outbox: ApplyRequest[],
  ): Promise<Binding> {
    const result = collect(board, b, options)
    if ('missing' in result) {
      await this.storage.set({ missing: result.missing })
      throw new Error('书签缺失或被移出管理范围。同步已暂停，未向其他端传播删除。')
    }
    if (result.changes.length) {
      outbox.push({ action: 'apply', id: crypto.randomUUID(), clientId: b.clientId, changes: result.changes })
    }
    await this.storage.set({ binding: result.binding, outbox, missing: [], preview: null })
    return result.binding
  }

  private async continueJob(job: Job, progress: Progress): Promise<void> {
    await resume({ ...job, ...progress }, {
      read: async () => boardFrom(await this.api.getTree(), job.binding),
      api: this.api,
      persist: progress => this.storage.set({ progress }),
      commit: binding => this.storage.set({ binding, job: null, progress: null }),
    })
  }

  private async execute(before: NativeNode[], old: Binding, plan: Plan, type: Job['type']): Promise<void> {
    if (!plan.steps.length) {
      await this.storage.set({ binding: plan.binding })
      return
    }
    const job: Job = { before, ...plan, type, at: Date.now() }
    const progress: Progress = { done: 0, created: {} }
    const backup = { before, binding: old, at: job.at }
    await this.storage.set({ job, progress, [type + 'Backup']: backup })
    await this.continueJob(job, progress)
  }

  async sync({ wake = true, approved = [] }: SyncOptions = {}): Promise<void> {
    const pending = await this.storage.get(['job', 'progress'])
    if (pending.job) {
      requireSafe(pending.progress, '无法读取未完成任务的进度。')
      await this.continueJob(pending.job, pending.progress)
    }
    const { binding, outbox = [] } = await this.storage.get(['binding', 'outbox'])
    if (!binding) return
    const board = boardFrom(await this.api.getTree(), binding)
    const b = await this.saveCapture(binding, board, { approved }, outbox)
    let index = 0
    while (index < outbox.length) {
      const request = outbox[index]
      requireSafe(request, '待同步操作无效。')
      const result = await this.native({ ...request, wake })
      if (result.status === 'queued') index++
      else {
        outbox.splice(index, 1)
        await this.storage.set({ outbox })
      }
    }
    requireSafe(index === 0, '已在本机暂存，待服务确认。')
    const remote = await this.state(wake)
    const plan = projection(board, b, remote)
    // Account for user edits that raced with the network request.
    requireSafe(equal(board, boardFrom(await this.api.getTree(), b)), '读取期间用户修改了书签，请重试。')
    await this.execute(board, b, plan, 'projection')
    await this.storage.set({
      lastSync: Date.now(), revision: remote.revision, available: remote.spaces.map(({ id, name }) => ({ id, name })),
    })
  }

  async switchTo(id: string): Promise<void> {
    await this.sync()
    const { binding } = await this.storage.get('binding')
    requireSafe(binding, '请先绑定浏览器。')
    if (binding.active === id) return
    const before = boardFrom(await this.api.getTree(), binding)
    const pending = collect(before, binding)
    requireSafe(!('missing' in pending) && !pending.changes.length, '切换前有新增修改，请先同步。')
    const plan = switchPlan(before, binding, id)
    await this.backup('switch', binding, before)
    await this.execute(before, binding, plan, 'switch')
  }
}
