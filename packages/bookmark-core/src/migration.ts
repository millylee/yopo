import { hasPublicSpace, PUBLIC_SPACE } from '@yopo/protocol'
import type { MigrationPreview, ScopeIssue } from '@yopo/protocol'
import type { NativeClient } from '@yopo/sdk'
import type {
  Binding,
  BookmarksApi,
  Folder,
  LocalPlan,
  NativeNode,
  RootPair,
  StorageApi,
  StorageState,
} from './types.ts'
import { equal, requireSafe, rootOptions, safeUrl, snapshotNode } from './tree.ts'

const unavailable =
  '原账户书签目录不再可见，可能与关闭 Chrome 书签同步或退出账户有关。已暂停，未将目录缺失当作删除。'

// A missing root is a change of storage scope, never a batch of user deletions.
export function inspectSource(tree: NativeNode[], state: StorageState): ScopeIssue | undefined {
  const b = state.binding
  if (!b || b.scope === 'firefox' || b.peer) return
  const { choices } = rootOptions(tree)
  const original = choices.find((pair) => pair.scope === (b.scope ?? 'local'))
  if (!state.migrationJob && original?.bar.id === b.bar && original.other.id === b.other) return
  const local = choices.find((pair) => pair.scope === 'local')
  const accountVisible = tree[0]?.children?.some(
    (n) => n.syncing === true && (n.folderType === 'bookmarks-bar' || n.folderType === 'other'),
  )
  const issue = (message: string, canMigrate = false): ScopeIssue => ({
    message,
    canMigrate,
    fixedCount: b.fixed.length,
    localCount: local?.bar.children.length ?? 0,
  })
  if (b.scope !== 'account')
    return issue('原本地书签目录已改变。已暂停，不会自动移到账户目录。请检查原配置文件。')
  if (accountVisible) return issue('账户目录发生变化或重新出现。请核对原账户和备份，暂不写入任何目录。')
  if (!local) return issue(unavailable + ' 当前没有唯一可写的本机目录。')
  if (state.transferJob || state.job || state.progress || state.attachJob || state.joinJob || state.outbox?.length || state.missing?.length)
    return issue(unavailable + ' 原绑定还有未完成任务或待核对的改动。请先导出备份，恢复原来源后处理。')
  if (state.migrationJob)
    return issue('上次转到本机的操作中断，保持暂停。重新预览后可从已确认的位置继续。', true)
  return issue(unavailable, true)
}

function fixedSource(state: StorageState, b: Binding) {
  const recent = state.fixedBackup
  const ids = new Set(b.fixed)
  if (
    recent?.clientId === b.clientId &&
    recent.nodes.length === b.fixed.length &&
    new Set(recent.nodes.map((n) => n.id)).size === ids.size &&
    recent.nodes.every((n) => ids.has(n.id))
  )
    return recent
  const initial = state.initialBackup
  if (!b.fixed.length) return { nodes: [], at: null }
  requireSafe(
    initial?.binding.clientId === b.clientId && initial.bar.id === b.bar,
    '没有与旧绑定匹配的固定书签备份。请先核对原始备份。',
  )
  const nodes = (initial.bar.children ?? []).filter((n) => ids.has(n.id)).map(snapshotNode)
  requireSafe(nodes.length === ids.size && ids.size === b.fixed.length, '固定书签备份不完整，已暂停。')
  return { nodes, at: initial.at }
}

// HTML import assigns fresh IDs. Match ordered trees, including duplicates.
// Older Yopo recovery HTML encoded apostrophes in a form Chrome kept literally.
function sameContent(a: NativeNode[], b: NativeNode[]): boolean {
  return (
    a.length === b.length &&
    a.every((node, i) => {
      const other = b[i]
      if (!other || (node.title !== other.title && node.title !== other.title.replaceAll('&#x27;', "'")))
        return false
      return node.children
        ? Boolean(other.children && sameContent(node.children, other.children))
        : !other.children && node.url === other.url
    })
  )
}

function restorable(n: NativeNode): boolean {
  return n.children ? n.children.every(restorable) : !!n.url && safeUrl(n.url)
}

function validateLocal(local: RootPair, existingStore?: string) {
  const inScope = (n: NativeNode): boolean =>
    n.syncing === false && !n.unmodifiable && (!n.children || n.children.every(inScope))
  requireSafe(inScope(local.bar), '本机书签栏中有受管或无法确认来源的条目。')
  requireSafe(
    !local.other.children.some(
      (n) => n.id !== existingStore && n.children && (n.title === 'Yopo' || n.title.startsWith('Yopo · ')),
    ),
    '本机已有 Yopo 存放目录。为避免重复接管，请先核对目录与备份。',
  )
}

type Creation = { parent: 'bar' | 'other' | number; title: string; url?: string }

function stepsFor(plan: LocalPlan): Creation[] {
  const steps: Creation[] = [
    { parent: 'other', title: 'Yopo' },
    { parent: 0, title: '本机存档' },
  ]
  for (const s of plan.old.spaces) steps.push({ parent: 0, title: s.name })
  function add(n: NativeNode, parent: Creation['parent']) {
    const index = steps.length
    steps.push(n.url ? { parent, title: n.title, url: n.url } : { parent, title: n.title })
    for (const child of n.children ?? []) add(child, index)
  }
  if (!plan.bar.children?.length) for (const n of plan.fixed) add(n, 'bar')
  return steps
}

const stateKeys = [
  'binding',
  'job',
  'transferJob',
  'progress',
  'outbox',
  'missing',
  'migrationJob',
  'migrationBackup',
  'fixedBackup',
  'initialBackup',
  'paused',
  'migrationPreview',
  'attachJob',
  'joinJob',
]

function destination(tree: NativeNode[], state: StorageState): RootPair {
  const issue = inspectSource(tree, state)
  requireSafe(state.paused && issue?.canMigrate, issue?.message || '来源或暂停状态已改变，请重新检查。')
  const local = rootOptions(tree).choices.find((p) => p.scope === 'local')
  requireSafe(local, '未检测到本机目录。')
  return local
}

function validateProgress(plan: LocalPlan, local: RootPair, steps: Creation[], created: string[]) {
  requireSafe(local.bar.id === plan.bar.id && local.other.id === plan.other, '本机目录已改变。')
  validateLocal(local, created[0])
  const bar = structuredClone(plan.bar) as Folder
  const stores: NativeNode[] = []
  const built: NativeNode[] = []
  requireSafe(created.length <= steps.length, '本机恢复进度异常。')
  for (const [i, id] of created.entries()) {
    const step = steps[i]
    requireSafe(step && id, '恢复步骤缺失。')
    const n: NativeNode = step.url
      ? { id, title: step.title, url: step.url }
      : { id, title: step.title, children: [] }
    const parent =
      step.parent === 'bar' ? bar.children : step.parent === 'other' ? stores : built[step.parent]?.children
    requireSafe(parent, '恢复目标丢失。')
    parent.push(n)
    built.push(n)
  }
  const actual = local.other.children.find((n) => n.id === created[0])
  requireSafe(
    equal(snapshotNode(local.bar), bar) &&
      (created.length === 0 ||
        (actual?.syncing === false &&
          !actual.unmodifiable &&
          actual.children?.every((n) => n.syncing === false && !n.unmodifiable) &&
          equal(snapshotNode(actual), stores[0]))),
    '本机目录与已记录进度不一致。已停止，未覆盖或重复创建条目。',
  )
}

// This flow has no access to move, update, remove or apply. The daemon's
// managed rows are re-projected by normal sync only after a separate resume.
export class LocalMigration {
  private readonly api: Pick<BookmarksApi, 'getTree' | 'create'>
  private readonly storage: StorageApi
  private readonly client: NativeClient

  constructor(api: BookmarksApi, storage: StorageApi, client: NativeClient) {
    this.api = api
    this.storage = storage
    this.client = client
  }

  async preview(): Promise<MigrationPreview> {
    const state = await this.storage.get(stateKeys)
    const old = state.binding
    requireSafe(old, '原绑定不存在。')
    const local = destination(await this.api.getTree(), state)
    const remote = await this.client.state()
    const bound = new Set(old.spaces.map((s) => s.id))
    if (hasPublicSpace(remote)) bound.add(PUBLIC_SPACE)
    const rows = new Map(remote.nodes.map((n) => [n.id, n]))
    requireSafe(
      old.spaces.every((s) => remote.spaces.some((r) => r.id === s.id)) &&
        old.links.every((link) => equal(rows.get(link.node.id), link.node)),
      '本机服务与原空间的书签记录不一致，请核对后再迁移。',
    )
    const token = crypto.randomUUID()
    let plan: LocalPlan
    if (state.migrationJob) {
      const saved = state.migrationBackup
      requireSafe(
        saved && equal(saved.old, old) && saved.revision === remote.revision,
        '原绑定或书签版本已改变，已暂停。',
      )
      plan = { ...saved, token }
      validateProgress(plan, local, stepsFor(plan), state.migrationJob.created)
    } else {
      validateLocal(local)
      const { nodes, at } = fixedSource(state, old)
      if (local.bar.children.length) {
        requireSafe(
          sameContent(nodes, local.bar.children),
          '本机书签与固定项备份的内容或顺序不一致。为避免重复导入，请先核对备份。',
        )
      } else requireSafe(nodes.every(restorable), '备份含不支持的网址，请先手动恢复并核对。')
      plan = {
        token,
        old,
        bar: snapshotNode(local.bar),
        other: local.other.id,
        fixed: nodes,
        backupAt: at,
        revision: remote.revision,
        managedCount: remote.nodes.filter((n) => bound.has(n.spaceId) && n.deletedAt === null).length,
      }
    }
    await this.storage.set({ migrationPreview: plan })
    return {
      kind: 'localMigration',
      token,
      localCount: local.bar.children.length,
      fixedCount: plan.fixed.length,
      restoreCount: Math.max(0, plan.fixed.length - local.bar.children.length),
      managedCount: plan.managedCount,
      spaceCount: old.spaces.length,
      backupAt: plan.backupAt,
    }
  }

  async confirm(token: string, confirmed: boolean): Promise<void> {
    const state = await this.storage.get(stateKeys)
    const plan = state.migrationPreview
    requireSafe(
      confirmed === true && plan && plan.token === token && equal(plan.old, state.binding),
      '请重新预览并确认转到本机。',
    )
    // Consume consent once, even if a later validation or backup operation fails.
    await this.storage.set({ migrationPreview: null })
    const steps = stepsFor(plan)
    const created = state.migrationJob?.created ?? []
    const read = async () => {
      const local = destination(await this.api.getTree(), state)
      validateProgress(plan, local, steps, created)
      return local
    }
    await read()
    requireSafe((await this.client.state()).revision === plan.revision, '预览后书签版本已变化，请重新核对。')
    if (!state.migrationJob) {
      await this.client.request({
        action: 'backup',
        reason: 'switch',
        wake: true,
        id: crypto.randomUUID(),
        clientId: plan.old.clientId,
        backup: { binding: plan.old, before: [plan.bar] },
      })
      await this.storage.set({ migrationBackup: plan, migrationJob: { created } })
    }
    for (const step of steps.slice(created.length)) {
      await read()
      const parentId =
        step.parent === 'bar' ? plan.bar.id : step.parent === 'other' ? plan.other : created[step.parent]
      requireSafe(parentId, '未找到迁移目标目录。')
      const fields = step.url ? { title: step.title, url: step.url } : { title: step.title }
      const item = await this.api.create({ parentId, ...fields })
      created.push(item.id)
      await this.storage.set({ migrationJob: { created } })
    }
    const local = await read()
    requireSafe(sameContent(plan.fixed, local.bar.children), '固定项恢复结果不一致，已暂停。')
    const fixed = local.bar.children.map((n) => n.id)
    const binding: Binding = {
      ...plan.old,
      scope: 'local',
      bar: local.bar.id,
      other: local.other.id,
      fixed,
      store: created[0]!,
      archive: created[1]!,
      links: [],
      spaces: plan.old.spaces.map((s, i) => ({ ...s, folder: created[i + 2]! })),
    }
    await this.storage.set({
      binding,
      paused: true,
      problem: null,
      lastSync: 0,
      fixedBackup: {
        clientId: binding.clientId,
        at: Date.now(),
        nodes: local.bar.children.map(snapshotNode),
      },
      migrationJob: null,
      migrationPreview: null,
    })
  }
}
