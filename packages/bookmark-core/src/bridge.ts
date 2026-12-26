import { createNativeClient, type NativeClient } from '@yopo/sdk'
import { attachSpace, finishJoin, previewSources, startJoin } from './provision.ts'
import { additionalPair, inspectUnified, snapshotSources, reconnectCandidate } from './sources.ts'
import { inspectSource, LocalMigration } from './migration.ts'
import { boardFrom, equal, requireSafe, resume, switchPlan } from './tree.ts'
import { collect, projection } from './reconcile.ts'
import type {
  ApplyRequest,
  BackupRequest,
  Binding,
  BindOptions,
  BridgeOptions,
  CaptureOptions,
  JoinJob,
  RemoteState,
  InitialBinding,
  Job,
  NativeNode,
  Plan,
  Preview,
  Progress,
  Scope,
  SyncOptions,
} from './types.ts'

export class Bridge {
  private readonly storage: BridgeOptions['storage']
  private readonly api: BridgeOptions['api']
  readonly native: NativeClient['request']
  readonly state: NativeClient['state']
  readonly localMigration: LocalMigration
  private readonly client: NativeClient

  constructor(options: BridgeOptions) {
    this.storage = options.storage
    this.api = options.api
    const client = createNativeClient(options.send)
    this.client = client
    this.native = client.request
    this.state = client.state
    this.localMigration = new LocalMigration(options.api, options.storage, client)
  }

  async checkSource() {
    const state = await this.storage.get([
      'binding',
      'paused',
      'job',
      'progress',
      'outbox',
      'migrationJob',
      'missing',
      'attachJob',
      'joinJob',
    ])
    if (!state.binding || state.binding.scope === 'firefox') return
    const tree = await this.api.getTree()
    let issue
    if (state.binding.peer) {
      const { sourceSnapshot } = await this.storage.get('sourceSnapshot')
      const result = inspectUnified(tree, state.binding, { ...state, sourceSnapshot })
      issue = result.issue
      if (issue) {
        const candidate = await reconnectCandidate(tree, { ...state, sourceSnapshot })
        if (candidate) issue = { ...issue, reconnectToken: candidate.token }
      }
      if (!issue && result.offline !== Boolean(state.binding.accountOffline)) {
        await this.storage.set({ binding: { ...state.binding, accountOffline: result.offline } })
      }
    } else issue = inspectSource(tree, state)
    if (issue && !state.paused) await this.storage.set({ paused: true })
    return issue
  }

  async reconnectAccount(token: string, confirmed: boolean) {
    const state = await this.storage.get([
      'binding',
      'paused',
      'job',
      'progress',
      'outbox',
      'joinJob',
      'attachJob',
      'migrationJob',
      'missing',
      'sourceSnapshot',
    ])
    requireSafe(
      confirmed === true && state.paused && state.binding?.peer && state.sourceSnapshot,
      '请先确认账户书签身份。',
    )
    const candidate = await reconnectCandidate(await this.api.getTree(), state)
    requireSafe(candidate && candidate.token === token, '书签目录或进度已变化，请重新核对。')
    await this.storage.set({
      sourceBackup: { binding: state.binding, snapshot: state.sourceSnapshot },
      binding: candidate.binding,
      sourceSnapshot: snapshotSources(candidate.binding, candidate.board),
      paused: true,
      problem: null,
    })
  }

  private async backup(
    reason: BackupRequest['reason'],
    binding: InitialBinding,
    before: NativeNode[],
  ): Promise<void> {
    await this.native({
      action: 'backup',
      wake: true,
      id: crypto.randomUUID(),
      clientId: binding.clientId,
      reason,
      backup: { before, binding },
    })
  }

  async additionalSource() {
    const { binding, job, joinJob, migrationJob, attachJob } = await this.storage.get([
      'binding',
      'job',
      'joinJob',
      'migrationJob',
      'attachJob',
    ])
    if (
      !binding ||
      binding.peer ||
      binding.scope === 'firefox' ||
      job ||
      joinJob ||
      migrationJob ||
      attachJob
    )
      return
    return additionalPair(await this.api.getTree(), binding)?.scope
  }

  async preview(requested?: Scope): Promise<Preview> {
    return previewSources(this.storage, this.api, this.client, requested)
  }

  async previewAdditional(): Promise<Preview> {
    const issue = await this.checkSource()
    if (issue) throw new Error(issue.message)
    const { binding } = await this.storage.get('binding')
    requireSafe(binding && !binding.peer, '未找到可追加的来源。')
    const pending = collect(boardFrom(await this.api.getTree(), binding), binding)
    requireSafe(
      !('missing' in pending) && !pending.changes.length,
      '请先同步当前书签的改动，再接入新增来源。',
    )
    return previewSources(this.storage, this.api, this.client, undefined, true)
  }

  async bind(options: BindOptions): Promise<void> {
    const remote = await this.state()
    const job = await startJoin(this.storage, this.api, this.client, options, remote)
    await this.completeJoin(job, remote)
    await this.sync()
  }

  private async completeJoin(job: JoinJob, remote: RemoteState) {
    requireSafe(job.revision === remote.revision, '接入期间书签库发生变化，已保留进度，请先核对。')
    const binding = await finishJoin(this.api, this.storage, job)
    const board = boardFrom(await this.api.getTree(), binding)
    await this.saveCapture(binding, board, { seed: remote.nodes }, [], true)
  }

  async retryJoin() {
    const { joinJob, attachJob } = await this.storage.get(['joinJob', 'attachJob'])
    if (attachJob) return this.attach(attachJob.space.id)
    requireSafe(joinJob, '未找到待恢复的接入任务。')
    await this.completeJoin(joinJob, await this.state())
    await this.sync()
  }

  async attach(id: string): Promise<void> {
    const { attachJob } = await this.storage.get('attachJob')
    if (!attachJob) await this.sync()
    const { binding } = await this.storage.get('binding')
    requireSafe(binding, '请先绑定浏览器。')
    requireSafe(!binding.accountOffline, '账户目录暂不可用，请等它恢复后接入新空间。')
    const { spaces } = await this.state()
    const space = spaces.find((s) => s.id === id)
    requireSafe(space && !binding.spaces.some((s) => s.id === id), '空间不存在或已绑定。')
    const next = await attachSpace(this.api, this.storage, binding, space)
    await this.commitBoard(next, boardFrom(await this.api.getTree(), next))
    await this.sync()
  }

  private async commitBoard(binding: Binding, board: NativeNode[]) {
    const snapshot = binding.peer
      ? snapshotSources(binding, board, (await this.storage.get('sourceSnapshot')).sourceSnapshot)
      : undefined
    await this.storage.set({
      binding,
      job: null,
      progress: null,
      attachJob: null,
      ...(snapshot ? { sourceSnapshot: snapshot } : {}),
    })
  }

  private async saveCapture(
    b: Binding,
    board: NativeNode[],
    options: CaptureOptions,
    outbox: ApplyRequest[],
    joining = false,
  ): Promise<Binding> {
    const result = collect(board, b, options)
    if ('missing' in result) {
      await this.storage.set({ missing: result.missing })
      throw new Error('书签缺失或被移出管理范围。同步已暂停，未向其他端传播删除。')
    }
    if (result.changes.length) {
      outbox.push({ action: 'apply', id: crypto.randomUUID(), clientId: b.clientId, changes: result.changes })
    }
    const snapshot = joining && result.binding.peer ? snapshotSources(result.binding, board) : undefined
    await this.storage.set({
      binding: result.binding,
      outbox,
      missing: [],
      preview: null,
      ...(joining ? { joinJob: null } : {}),
      ...(snapshot ? { sourceSnapshot: snapshot } : {}),
    })
    return result.binding
  }

  private async continueJob(job: Job, progress: Progress): Promise<void> {
    await resume(
      { ...job, ...progress },
      {
        read: async () => boardFrom(await this.api.getTree(), job.binding),
        api: this.api,
        persist: (progress) => this.storage.set({ progress }),
        commit: (binding, board) => this.commitBoard(binding, board),
      },
    )
  }

  private async execute(before: NativeNode[], old: Binding, plan: Plan, type: Job['type']): Promise<void> {
    if (!plan.steps.length) {
      await this.commitBoard(plan.binding, before)
      return
    }
    const job: Job = { before, ...plan, type, at: Date.now() }
    const progress: Progress = { done: 0, created: {} }
    const backup = { before, binding: old, at: job.at }
    await this.storage.set({ job, progress, [type + 'Backup']: backup })
    await this.continueJob(job, progress)
  }

  async sync({ wake = true, approved = [] }: SyncOptions = {}): Promise<void> {
    const issue = await this.checkSource()
    if (issue) throw new Error(issue.message)
    const pending = await this.storage.get(['job', 'progress', 'joinJob', 'attachJob'])
    requireSafe(!pending.joinJob && !pending.attachJob, '接入任务尚未完成，请先恢复。')
    if (pending.job) {
      requireSafe(pending.progress, '无法读取未完成任务的进度。')
      await this.continueJob(pending.job, pending.progress)
    }
    let { binding, outbox = [] } = await this.storage.get(['binding', 'outbox'])
    if (!binding) return
    if (binding.peer && !binding.accountOffline && binding.peer.active !== binding.active) {
      const before = boardFrom(await this.api.getTree(), binding)
      const previous = (await this.storage.get('sourceSnapshot')).sourceSnapshot
      requireSafe(
        previous && equal(before.slice(binding.spaces.length + 2), previous.account),
        '账户目录在恢复时已发生变化，已停止写入。',
      )
      await this.backup('switch', binding, before)
      await this.execute(before, binding, switchPlan(before, binding, binding.active), 'switch')
      binding = (await this.storage.get('binding')).binding!
    }
    const board = boardFrom(await this.api.getTree(), binding)
    // Keep the latest complete fixed subtrees. Never overwrite them with a
    // partial or empty tree after the browser drops its account roots.
    if (binding.scope === 'account' && binding.fixed.length) {
      const ids = new Set(binding.fixed)
      const nodes = board[0]?.children?.filter((n) => ids.has(n.id)) ?? []
      if (nodes.length === ids.size) {
        const { fixedBackup } = await this.storage.get('fixedBackup')
        if (fixedBackup?.clientId !== binding.clientId || !equal(fixedBackup.nodes, nodes)) {
          await this.storage.set({ fixedBackup: { clientId: binding.clientId, at: Date.now(), nodes } })
        }
      }
    }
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
    const offlineAccount = b.accountOffline
      ? (await this.storage.get('sourceSnapshot')).sourceSnapshot?.account
      : undefined
    const plan = projection(board, b, remote, offlineAccount)
    // Account for user edits that raced with the network request.
    requireSafe(equal(board, boardFrom(await this.api.getTree(), b)), '读取期间用户修改了书签，请重试。')
    await this.execute(board, b, plan, 'projection')
    await this.storage.set({
      lastSync: Date.now(),
      revision: remote.revision,
      available: remote.spaces.map(({ id, name }) => ({ id, name })),
    })
  }

  async switchTo(id: string): Promise<void> {
    await this.sync()
    const { binding } = await this.storage.get('binding')
    requireSafe(binding, '请先绑定浏览器。')
    if (binding.active === id) return
    const before = boardFrom(await this.api.getTree(), binding)
    const pending = collect(before, binding)
    requireSafe(
      !('missing' in pending) && !pending.changes.length && equal(pending.binding, binding),
      '切换前有新增修改，请先同步。',
    )
    const plan = switchPlan(before, binding, id)
    await this.backup('switch', binding, before)
    await this.execute(before, binding, plan, 'switch')
  }
}
