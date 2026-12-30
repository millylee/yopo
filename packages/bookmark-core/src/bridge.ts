import { managementContext, prepareMove } from './management.ts'
import { PUBLIC_SPACE, hasPublicSpace, type QuickSave } from '@yopo/protocol'
import { quickOptions, quickPlan } from './quick.ts'
import { createNativeClient, NativeRejection, type NativeClient } from '@yopo/sdk'
import { attachSpace, finishJoin, previewSources, startJoin } from './provision.ts'
import { additionalPair, inspectUnified, snapshotSources, reconnectCandidate } from './sources.ts'
import { resumeRelink } from './recovery.ts'
import { inspectSource, LocalMigration } from './migration.ts'
import { boardFrom, equal, requireSafe, resume, switchPlan } from './tree.ts'
import { checkSwitchFolders, collect, projection } from './reconcile.ts'
import { guardCapture, snapshotPrivate } from './privacy.ts'
import {
  keepPlan,
  normalBoard,
  rememberLocations,
  repairBoard,
  reviewContext,
  transferPlan,
} from './nativeReview.ts'
import { planNativeDrag } from './drag.ts'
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
  TransferJob,
} from './types.ts'

export class NativeDragPending extends Error {}

export class Bridge {
  private readonly storage: BridgeOptions['storage']
  private readonly api: BridgeOptions['api']
  readonly native: NativeClient['request']
  readonly state: NativeClient['state']
  readonly localMigration: LocalMigration
  private readonly client: NativeClient
  private readonly beforeCapture: BridgeOptions['beforeCapture']

  constructor(options: BridgeOptions) {
    this.storage = options.storage
    this.api = options.api
    this.beforeCapture = options.beforeCapture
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
      'transferJob',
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
      'transferJob',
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
    const { binding, job, transferJob, joinJob, migrationJob, attachJob } = await this.storage.get([
      'binding',
      'job',
      'transferJob',
      'joinJob',
      'migrationJob',
      'attachJob',
    ])
    if (
      !binding ||
      binding.peer ||
      binding.scope === 'firefox' ||
      job ||
      transferJob ||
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
    await this.saveCapture(
      binding,
      board,
      { seed: remote.nodes, publicSeed: hasPublicSpace(remote) },
      [],
      true,
    )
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
    if (!attachJob) {
      // A Web move can legitimately precede this profile attaching the new
      // destination. Provision it only if the old native baseline is intact.
      const local = await this.storage.get([
        'binding',
        'job',
        'outbox',
        'transferJob',
        'missing',
        'paused',
        'joinJob',
        'migrationJob',
      ])
      const b = local.binding
      const remote = await this.state()
      const target = new Set(
        remote.nodes.filter((n) => n.spaceId === id && n.deletedAt === null).map((n) => n.id),
      )
      if (
        b &&
        hasPublicSpace(remote) &&
        b.links.concat(b.peer?.links ?? []).some((l) => target.has(l.node.id))
      ) {
        const issue = await this.checkSource()
        if (issue) throw new Error(issue.message)
        requireSafe(
          !local.paused &&
            !local.job &&
            !local.outbox?.length &&
            !local.missing?.length &&
            !local.transferJob &&
            !local.joinJob &&
            !local.migrationJob,
          '请先处理未完成的任务。',
        )
        const capture = collect(boardFrom(await this.api.getTree(), b), b)
        requireSafe(
          !('missing' in capture) && !capture.changes.length && equal(capture.binding, b),
          '请先核对本机改动。',
        )
      } else await this.sync()
    }
    const { binding } = await this.storage.get('binding')
    requireSafe(binding, '请先绑定浏览器。')
    requireSafe(!binding.accountOffline, '账户目录暂不可用，请等它恢复后接入新空间。')
    const remote = await this.state()
    requireSafe(!hasPublicSpace(remote) || id !== PUBLIC_SPACE, '公共空间无需单独接入。')
    const space = remote.spaces.find((s) => s.id === id && (!s.archived || attachJob))
    requireSafe(space && !binding.spaces.some((s) => s.id === id), '空间不存在或已绑定。')
    const next = await attachSpace(this.api, this.storage, binding, space)
    await this.commitBoard(next, boardFrom(await this.api.getTree(), next))
    await this.sync()
  }

  private async commitBoard(binding: Binding, board: NativeNode[], job?: Job) {
    if (job?.type === 'repair') board = normalBoard(board, binding)
    const misplacedIndex = await rememberLocations(this.storage, binding, board, undefined, job)
    const snapshot = binding.peer
      ? {
          sourceSnapshot: snapshotSources(
            binding,
            board,
            (await this.storage.get('sourceSnapshot')).sourceSnapshot,
          ),
        }
      : { privateIndex: await snapshotPrivate(this.storage, binding, board) }
    await this.storage.set({
      binding,
      job: null,
      transferJob: null,
      progress: null,
      attachJob: null,
      ...(misplacedIndex ? { misplacedIndex } : {}),
      ...snapshot,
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
      ...(joining && !result.binding.peer
        ? { privateIndex: await snapshotPrivate(this.storage, result.binding, board) }
        : {}),
      ...(snapshot ? { sourceSnapshot: snapshot } : {}),
    })
    return result.binding
  }

  private async continueJob(job: Job, progress: Progress): Promise<void> {
    await resume(
      { ...job, ...progress },
      {
        read: async () =>
          (job.type === 'repair' ? repairBoard : boardFrom)(await this.api.getTree(), job.binding),
        api: this.api,
        persist: (progress) => this.storage.set({ progress }),
        commit: (binding, board) => this.commitBoard(binding, board, job),
      },
    )
  }

  private async execute(before: NativeNode[], old: Binding, plan: Plan, type: Job['type']): Promise<void> {
    const job: Job = { before, ...plan, type, at: Date.now() }
    if (!plan.steps.length) {
      await this.commitBoard(plan.binding, before, job)
      return
    }
    // Only plain toolbar switches have independent top-level moves.
    // Keep strict one-step checkpoints for short jobs and projections.
    if (type === 'switch' && this.api.get && plan.steps.length >= 16) job.batchSize = 32
    const progress: Progress = { done: 0, created: {} }
    const backup = { before, binding: old, at: job.at }
    await this.storage.set({
      job,
      progress,
      transferJob: null,
      [type === 'repair' ? 'nativeReviewBackup' : type + 'Backup']: backup,
    })
    await this.continueJob(job, progress)
  }

  private async management() {
    const issue = await this.checkSource()
    if (issue) throw new Error(issue.message)
    const local = await this.storage.get([
      'binding',
      'paused',
      'transferJob',
      'job',
      'progress',
      'outbox',
      'missing',
      'attachJob',
      'joinJob',
      'migrationJob',
    ])
    const remote = await this.state()
    return managementContext(await this.api.getTree(), local, remote)
  }

  async manager() {
    return (await this.management()).view
  }

  async quickPreview() {
    return quickOptions(await this.management())
  }

  async quickSave(request: QuickSave) {
    const job = quickPlan(await this.management(), request)
    const { binding, before } = job
    await this.backup('switch', binding, before)
    const tree = await this.api.getTree()
    requireSafe(equal(before, boardFrom(tree, binding)), '收藏期间书签已改变，请重新核对。')
    await this.beforeCapture?.(tree, binding)
    await this.storage.set({
      transferJob: job,
      transferBackup: { at: Date.now(), binding, before },
      movePreview: null,
    })
    await this.resumeTransfer(job, true)
    await this.sync()
  }

  async planMove(ids: string[], destination: string, stamp: string) {
    const ctx = await this.management()
    requireSafe(stamp === ctx.view.stamp, ctx.view.blocked ?? '管理列表已变化，请刷新后重新选择。')
    const { summary } = prepareMove(ctx, ids, destination)
    await this.storage.set({
      movePreview: { summary, ids, revision: ctx.remote.revision, before: ctx.board, binding: ctx.binding },
    })
    return summary
  }

  async applyMove(token: string, confirmed: boolean) {
    const { movePreview: p } = await this.storage.get('movePreview')
    requireSafe(confirmed === true && p && p.summary.token === token, '请重新预览并确认移动。')
    const ctx = await this.management()
    const stale = '预览后书签或来源已变化，请重新同步和预览。'
    requireSafe(
      ctx.remote.revision === p.revision && equal(ctx.board, p.before) && equal(ctx.binding, p.binding),
      stale,
    )
    const { job, summary } = prepareMove(ctx, p.ids, p.summary.destination)
    requireSafe(equal({ ...summary, token }, p.summary), stale)
    await this.backup('switch', job.binding, job.before)
    requireSafe(equal(boardFrom(await this.api.getTree(), job.plan.binding), p.before), stale)
    // The journal owns the stable operation ID even if the worker is killed
    // between SQLite COMMIT and delivery of the native messaging response.
    await this.storage.set({
      movePreview: null,
      transferJob: job,
      transferBackup: { at: Date.now(), before: job.before, binding: job.binding },
    })
    await this.resumeTransfer(job, true)
    await this.sync()
    return this.manager()
  }

  private async reviewContext() {
    const state = await this.storage.get([
      'binding',
      'job',
      'progress',
      'paused',
      'joinJob',
      'attachJob',
      'migrationJob',
      'transferJob',
      'outbox',
      'missing',
      'revision',
      'transferVersion',
      'publicConflict',
      'misplacedIndex',
      'privateIndex',
      'sourceSnapshot',
    ])
    if (!state.binding || state.job || state.transferJob) return
    return reviewContext(await this.api.getTree(), state)
  }

  async nativeReview() {
    return (await this.reviewContext())?.review
  }

  async resolveNative(token: string, choice: 'apply' | 'keep', confirmed: boolean, destination?: string) {
    const issue = await this.checkSource()
    if (issue) throw new Error(issue.message)
    const ctx = await this.reviewContext()
    const stale = '预览已失效或书签发生变化，请重新核对。'
    requireSafe(
      ctx && confirmed === true && ctx.review.token === token && (choice === 'apply' || choice === 'keep'),
      stale,
    )
    const { binding, before, board } = ctx
    const keep = choice === 'keep' ? keepPlan(ctx) : undefined
    if (!keep) requireSafe(ctx.review.canApply, ctx.review.reason ?? stale)
    const job = keep ? undefined : transferPlan(ctx, await this.state(), destination)
    const verify = async () => {
      const raw = await this.api.getTree()
      requireSafe(equal((ctx.drag ? boardFrom : repairBoard)(raw, binding), before), stale)
      await guardCapture(this.storage, binding, raw, board)
      await this.beforeCapture?.(raw, binding)
    }
    await verify()
    await this.backup('switch', binding, before)
    await verify()
    const nativeReviewBackup = { at: Date.now(), before, binding }
    if (job) {
      // Persist the same operation ID before sending it. For a native drag
      // the browser already moved the item, so there are no native steps.
      await this.storage.set({ nativeReviewBackup, transferJob: job, movePreview: null })
      await this.resumeTransfer(job, true)
    } else {
      await this.storage.set({ nativeReviewBackup, movePreview: null })
      await this.execute(before, binding, keep!, 'repair')
    }
    await this.sync()
  }

  private async resumeTransfer(job: TransferJob, wake: boolean) {
    const { binding, before, request, plan } = job
    const unchanged = async () =>
      requireSafe(
        equal(before, (job.repair ? repairBoard : boardFrom)(await this.api.getTree(), plan.binding)),
        '移动过程中书签已变化，已保留备份和任务。请先核对并恢复移动前的书签。',
      )
    await unchanged()
    if (request.changes.length) {
      try {
        const result = await this.native({ ...request, wake })
        requireSafe(result.status === 'committed', '等待本机确认移动，请重新同步。')
      } catch (error) {
        // Only a definite rejection can discard an intent. On disconnection
        // resubmit the very same operation before capturing any browser edits.
        if (error instanceof NativeRejection) await this.storage.set({ transferJob: null })
        throw error
      }
    } else if ((await this.state(wake)).revision !== request.revision) {
      await this.storage.set({ transferJob: null })
      throw new Error('公共空间已变化，请重新同步和预览。')
    }
    await unchanged()
    await this.execute(before, binding, plan, job.repair ? 'repair' : 'projection')
  }

  async sync(options: SyncOptions = {}): Promise<void> {
    await this.synchronize(options)
  }

  private async synchronize({ wake = true, approved = [] }: SyncOptions, switchTarget?: string): Promise<void> {
    requireSafe(
      !(await this.storage.get('restoreJob')).restoreJob,
      '有未完成的书签恢复，请先打开「恢复与迁移」继续。',
    )
    const issue = await this.checkSource()
    if (issue) throw new Error(issue.message)
    const pending = await this.storage.get(['job', 'progress', 'joinJob', 'attachJob', 'transferJob', 'relinkPending'])
    if (pending.relinkPending) {
      requireSafe(wake && !switchTarget && !approved.length, '找回绑定后书签已变化。请在「恢复与迁移」重新核对首次同步。')
      const first = await resumeRelink(this.api, this.storage, this.client, this.beforeCapture)
      return this.projectSync(first.board, first.binding, first.remote)
    }
    requireSafe(!pending.joinJob && !pending.attachJob, '接入任务尚未完成，请先恢复。')
    if (pending.transferJob) {
      requireSafe(!pending.job, '有多个未完成的操作，请先核对备份。')
      await this.resumeTransfer(pending.transferJob, wake)
    }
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
      checkSwitchFolders(before, binding, binding.active)
      await this.backup('switch', binding, before)
      await this.execute(before, binding, switchPlan(before, binding, binding.active), 'switch')
      binding = (await this.storage.get('binding')).binding!
    }
    const tree = await this.api.getTree()
    const board = boardFrom(tree, binding)
    const misplacedIndex = await rememberLocations(this.storage, binding, board, tree)
    if (misplacedIndex) await this.storage.set({ misplacedIndex })
    await guardCapture(this.storage, binding, tree, board)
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
    await this.beforeCapture?.(tree, binding)
    const offlineAccount = binding.accountOffline
      ? (await this.storage.get('sourceSnapshot')).sourceSnapshot?.account
      : undefined
    // When switching, resolve private-folder conflicts before capture can
    // queue an upload. Reuse this state read unless a write invalidates it.
    const target = switchTarget !== binding.active ? switchTarget : undefined
    let checked: RemoteState | undefined
    if (target && checkSwitchFolders(board, binding, target, undefined, offlineAccount)) {
      checked = await this.state(wake)
      checkSwitchFolders(board, binding, target, checked, offlineAccount)
    }
    // A drag may have happened after an offline edit. Drain already
    // authorized operations first, without capturing the move as an edit.
    if (planNativeDrag(board, binding)) {
      if (wake || outbox.length) {
        await this.flushOutbox(outbox, wake)
        const remote = await this.state(wake)
        const byId = new Map(remote.nodes.map((n) => [n.id, n]))
        const links = binding.links.concat(binding.peer?.links ?? [])
        if (links.every((l) => equal(l.node, byId.get(l.node.id))))
          await this.storage.set({ revision: remote.revision })
      }
      await this.storage.set({ missing: [] })
      throw new NativeDragPending('检测到跨空间移动，请在扩展中核对，或将条目移回原目录。')
    }
    const b = await this.saveCapture(binding, board, { approved }, outbox)
    const writing = outbox.length > 0
    await this.flushOutbox(outbox, wake)
    const remote = checked && !writing ? checked : await this.state(wake)
    if (target && (remote !== checked || b.peer))
      checkSwitchFolders(board, b, target, remote, offlineAccount)
    await this.projectSync(board, b, remote, offlineAccount)
  }

  private async projectSync(board: NativeNode[], b: Binding, remote: RemoteState, offlineAccount?: NativeNode[]) {
    // A Web transfer can make projection wait for a newly discovered space.
    // The user must still be able to see and attach it from the popup.
    await this.storage.set({
      transferVersion: remote.transferVersion ?? 0,
      publicConflict: !!remote.publicConflict,
      available: remote.spaces.filter((s) => !hasPublicSpace(remote) || s.id !== PUBLIC_SPACE),
    })
    const plan = projection(board, b, remote, offlineAccount)
    // Keep physical order and native folder IDs for snapshots and Google
    // reattachment. The popup independently displays the daemon's sort order.
    const latest = new Map(remote.spaces.map((s) => [s.id, s]))
    for (const side of plan.binding.peer ? [plan.binding, plan.binding.peer] : [plan.binding]) {
      side.spaces = side.spaces.map((s) => ({ ...latest.get(s.id)!, folder: s.folder }))
    }
    // Account for user edits that raced with the network request.
    requireSafe(equal(board, boardFrom(await this.api.getTree(), b)), '读取期间用户修改了书签，请重试。')
    await this.execute(board, b, plan, 'projection')
    await this.storage.set({
      lastSync: Date.now(),
      revision: remote.revision,
    })
  }

  private async flushOutbox(outbox: ApplyRequest[], wake: boolean) {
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
  }

  async switchTo(id: string): Promise<void> {
    await this.synchronize({}, id)
    const { binding } = await this.storage.get('binding')
    requireSafe(binding, '请先绑定浏览器。')
    if (binding.active === id) return
    requireSafe(!binding.spaces.some((s) => s.id === id && s.archived), '空间已归档，请先在导航页恢复。')
    const before = boardFrom(await this.api.getTree(), binding)
    checkSwitchFolders(before, binding, id)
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
