import type { NativeClient } from '@yopo/sdk'
import { PUBLIC_SPACE, hasPublicSpace } from '@yopo/protocol'
import type {
  AttachJob,
  BindOptions,
  Binding,
  BookmarksApi,
  InitialBinding,
  JoinJob,
  NativeNode,
  Preview,
  RemoteState,
  RootPair,
  Scope,
  Space,
  StorageApi,
} from './types.ts'
import {
  boardFrom,
  canManage,
  equal,
  findNode,
  requireSafe,
  rootOptions,
  roots,
  snapshotNode,
} from './tree.ts'
import { additionalPair, managedRoots, overlap, signature } from './sources.ts'
import { folderPlans, previewTitle } from './folderMerge.ts'

function describe({ scope, bar, other }: RootPair) {
  return { scope, barId: bar.id, otherId: other.id, bar: bar.children.map(snapshotNode) }
}

function hasStore(other: NativeNode, except?: string) {
  return other.children?.some((n) => n.id !== except &&
    (n.title === 'Yopo' || n.title.startsWith('Yopo · ')) && n.children?.some((child) => child.title === '本机存档'))
}

export async function previewSources(
  storage: StorageApi,
  api: BookmarksApi,
  client: NativeClient,
  requested?: Scope,
  joining = false,
): Promise<Preview> {
  const state = await storage.get([
    'binding',
    'paused',
    'outbox',
    'missing',
    'job',
    'transferJob',
    'joinJob',
    'migrationJob',
  ])
  requireSafe(!state.transferJob && !state.joinJob && !state.migrationJob, '有待恢复的任务，请先处理。')
  const old = state.binding
  requireSafe(
    joining
      ? old && !old.peer && !state.paused && !state.job && !state.outbox?.length && !state.missing?.length
      : !old,
    '已有绑定或待处理任务，请先核对现有书签。',
  )
  const tree = await api.getTree()
  const { choices, details } = rootOptions(tree)
  const extra = old && additionalPair(tree, old)
  const pairs = old ? (extra ? [extra] : []) : choices.filter((p) => !requested || requested === p.scope)
  const first = pairs[0]
  requireSafe(
    first &&
      pairs.length <= 2 &&
      (pairs.length === 1 || (first.scope === 'local' && pairs[1]?.scope === 'account')),
    '无法配对同一范围的书签目录。' + details + '请在浏览器的书签管理器中检查可用目录。',
  )
  const remote = await client.state()
  const spaces = (old?.spaces ?? remote.spaces)
    .filter((s) => (old || !s.archived) && (!hasPublicSpace(remote) || s.id !== PUBLIC_SPACE))
    .map(({ id, name }) => ({ id, name }))
  const oldBoard = old && boardFrom(tree, old)
  const seen = oldBoard && old ? managedRoots(oldBoard, old) : []
  const sources = pairs.map(describe)
  const protectedIds = new Set<string>()
  const items = pairs.flatMap(({ bar, scope }) => {
    for (const id of overlap(seen, bar.children)) protectedIds.add(id)
    seen.push(...bar.children)
    return bar.children.map((n) => ({
      id: n.id,
      title: previewTitle(n.title || n.url || (n.unmodifiable === 'separator' ? '分隔线' : '未命名')),
      allowed: !protectedIds.has(n.id) && canManage(n, scope),
      scope,
      protected: protectedIds.has(n.id),
    }))
  })
  requireSafe(new Set(items.map((item) => item.id)).size === items.length, '浏览器返回了重复的书签 ID。')
  const existingStore = !old && pairs.some(({ other }) => hasStore(other))
  const folderMatches = existingStore ? [] :
    folderPlans(pairs, remote, spaces.map((s) => s.id), protectedIds, !!old).map((plan) => plan.preview)
  const token = crypto.randomUUID()
  const preview = {
    ...describe(first),
    token,
    spaces,
    sources,
    protectedIds: [...protectedIds],
    folderMatches,
    revision: remote.revision,
    ...(old ? { joining: old, oldBoard } : {}),
  }
  await storage.set({ preview })
  return {
    token,
    scope: first.scope,
    spaces,
    items,
    ...(existingStore ? { existingStore: true } : {}),
    ...(folderMatches.length ? { folderMatches } : {}),
    total: remote.nodes.filter((n) => !n.deletedAt).length,
    choices: pairs.map((p) => ({ scope: p.scope, count: p.bar.children.length })),
    joining: !!old,
    active: old?.active,
  }
}

// Only provision new empty folders at explicitly approved destinations. Do not
// move a user's existing nodes to unify the two browser stores.
export async function startJoin(
  storage: StorageApi,
  api: BookmarksApi,
  client: NativeClient,
  opts: BindOptions,
  remote: RemoteState,
): Promise<JoinJob> {
  const state = await storage.get([
    'preview',
    'binding',
    'paused',
    'job',
    'transferJob',
    'outbox',
    'missing',
    'joinJob',
    'migrationJob',
    'migrationBackup',
    'attachJob',
  ])
  const p = state.preview
  requireSafe(
    p &&
      p.token === opts.token &&
      p.sources &&
      !state.paused &&
      !state.job &&
      !state.transferJob &&
      !state.joinJob &&
      !state.attachJob &&
      !state.migrationJob &&
      !state.missing?.length &&
      !state.outbox?.length &&
      equal(p.joining, state.binding),
    '接入预览已失效，请重新预览。',
  )
  requireSafe(
    p.revision === remote.revision &&
      p.spaces.some((s) => s.id === opts.active) &&
      remote.spaces.some((s) => s.id === opts.active && !s.archived) &&
      p.spaces.every((s) => remote.spaces.some((r) => r.id === s.id)) &&
      (!p.joining || p.joining.active === opts.active),
    '书签或空间已改变，请重新预览。',
  )
  const tree = await api.getTree()
  const pairs = p.sources.map((s) => roots(tree, s.scope))
  requireSafe(
    equal(pairs.map(describe), p.sources) && (!p.joining || equal(p.oldBoard, boardFrom(tree, p.joining))),
    '接入前目录发生变化，请重新预览。',
  )
  const clientId = p.joining?.clientId ?? crypto.randomUUID()
  const selected = new Set(opts.selected)
  const initial = pairs.map(({ scope, bar, other }): InitialBinding => {
    requireSafe(scope !== 'account' || opts.allowAccount === true, '请先确认账户书签可能同步到其他设备。')
    requireSafe(
      scope !== 'firefox' || opts.allowFirefox === true,
      '请先确认 Firefox 书签可能同步到其他设备。',
    )
    const fixed: string[] = []
    for (const node of bar.children) {
      if (!selected.delete(node.id)) fixed.push(node.id)
      else
        requireSafe(
          !p.protectedIds?.includes(node.id) && canManage(node, scope),
          '已选条目受保护，无法接入。',
        )
    }
    return { scope, bar: bar.id, other: other.id, clientId, active: opts.active, fixed, spaces: p.spaces }
  })
  requireSafe(initial[0] && selected.size === 0, '预览中的条目已变化。')
  const before = pairs.map((pair) => snapshotNode(pair.bar))
  // After a fixed-only account→local migration the original Yopo directory
  // may reappear. Reuse it only with the original binding, all folders empty
  // and an exact ordered match. A same-named folder is never sufficient.
  const past = state.migrationBackup
  let existing: Binding | undefined
  const returned = pairs[0]?.other.children.filter(
    (n) =>
      n.id === past?.old.store ||
      ((n.title === 'Yopo' || n.title.startsWith('Yopo · ')) && n.children?.[0]?.title === '本机存档'),
  )
  if (
    past &&
    p.joining?.scope === 'local' &&
    past.old.clientId === p.joining.clientId &&
    !past.old.links.length &&
    initial[0].scope === 'account' &&
    pairs[0] &&
    returned?.length
  ) {
    const old = past.old
    const { bar, other } = pairs[0]
    const store = returned[0]
    const dirs = store?.children
    requireSafe(
      returned.length === 1 &&
        store &&
        dirs &&
        dirs.length === old.spaces.length + 1 &&
        dirs.every(
          (n, i) => n.children?.length === 0 && n.title === (i === 0 ? '本机存档' : old.spaces[i - 1]?.name),
        ) &&
        !opts.selected.length &&
        old.fixed.length === bar.children.length &&
        equal(
          old.spaces.map((s) => s.id),
          p.spaces.map((s) => s.id),
        ) &&
        equal(
          past.fixed.map((n) => signature(n)),
          bar.children.map((n) => signature(n)),
        ),
      '原账户存放目录存在未核对的内容。已停止重复接管。',
    )
    existing = {
      ...old,
      active: opts.active,
      fixed: bar.children.map((n) => n.id),
      bar: bar.id,
      other: other.id,
      store: store.id,
      archive: dirs[0]!.id,
      spaces: old.spaces.map((s, i) => ({ ...s, folder: dirs[i + 1]!.id })),
    }
    boardFrom(tree, existing)
  }
  const names = pairs.map(({ other }) => {
    const same = other.children.filter((n) => n.title === 'Yopo' || n.title.startsWith('Yopo · '))
    requireSafe(
      !hasStore(other, existing?.store),
      '新来源已有 Yopo 管理目录，可能来自其他设备。请先核对，避免重复接管。',
    )
    return same.length ? 'Yopo · ' + crypto.randomUUID().slice(0, 6) : 'Yopo'
  })
  const plans = folderPlans(pairs, remote, p.spaces.map((s) => s.id), new Set(p.protectedIds), !!p.joining)
  requireSafe(
    equal(p.folderMatches ?? [], plans.map(({ preview }) => preview)),
    '原生书签或服务版本已变化，请重新预览。',
  )
  const seedLinks: Record<string, Binding['links']> = {}
  for (const { preview: match, links } of plans) {
    if (match.spaceId !== opts.active && match.conflict !== 'shared') continue
    const source = pairs.find(({ bar }) => bar.children.some((n) => n.id === match.id))!
    const selected = opts.selected.includes(match.id)
    if (p.joining && !selected && match.conflict === 'protected') continue
    requireSafe(
      opts.confirmFolderMerge === true && (match.conflict === 'unrelated' || (!match.conflict && selected)),
      '请先核对同名目录。确认合并，或在浏览器中更名后重新预览。',
    )
    if (!match.conflict) (seedLinks[source.scope] ??= []).push(...links)
  }
  const job: JoinJob = {
    initial,
    ...(Object.keys(seedLinks).length ? { seedLinks } : {}),
    before,
    names,
    created: [],
    revision: remote.revision,
    ...(existing ? { existing } : {}),
    other: pairs.map((p) => snapshotNode(p.other)),
    ...(p.joining ? { old: p.joining, oldBoard: p.oldBoard } : {}),
  }
  const at = Date.now()
  const backup = { at, initial, before, ...(job.old ? { old: job.old } : {}) }
  await storage.set({
    ...(!job.old ? { initialBackup: { at, bar: pairs[0]!.bar, binding: initial[0] } } : {}),
    unifiedBackup: backup,
  })
  await client.request({
    action: 'backup',
    reason: 'initial',
    wake: true,
    id: crypto.randomUUID(),
    clientId,
    backup: { binding: initial[0], before },
  })
  verifyJoin(tree, job)
  await storage.set({ joinJob: job, preview: null })
  return job
}

function verifyJoin(tree: NativeNode[], job: JoinJob) {
  const expected = structuredClone(job.other)
  const width = job.initial[0]!.spaces.length + 2
  for (const [i, id] of job.created.entries()) {
    const side = Math.floor(i / width),
      column = i % width
    const other = expected[side]!
    if (column === 0) other.children!.push({ id, title: job.names[side]!, children: [] })
    else
      other.children!.at(-1)!.children!.push({
        id,
        title: column === 1 ? '本机存档' : job.initial[side]!.spaces[column - 2]!.name,
        children: [],
      })
  }
  for (const [i, source] of job.initial.entries()) {
    const { bar, other } = roots(tree, source.scope)
    requireSafe(
      equal(snapshotNode(bar), job.before[i]) && equal(snapshotNode(other), expected[i]),
      '接入期间书签发生变化，已暂停并保留进度。请核对目录，避免重复创建。',
    )
  }
  if (job.old) requireSafe(equal(boardFrom(tree, job.old), job.oldBoard), '原书签发生变化，请先核对。')
}

export async function finishJoin(api: BookmarksApi, storage: StorageApi, job: JoinJob): Promise<Binding> {
  const sides: Binding[] = job.old ? [job.old] : []
  let step = 0
  for (const [i, source] of job.initial.entries()) {
    if (job.existing) {
      sides.push(job.existing)
      continue
    }
    async function create(parentId: string, title: string) {
      const done = job.created[step++]
      if (done) return done
      verifyJoin(await api.getTree(), job)
      const { id } = await api.create({ parentId, title })
      job.created.push(id)
      await storage.set({ joinJob: job })
      return id
    }
    const store = await create(source.other, job.names[i]!)
    const archive = await create(store, '本机存档')
    const spaces = []
    for (const space of source.spaces) spaces.push({ ...space, folder: await create(store, space.name) })
    sides.push({ ...source, store, archive, spaces, links: job.seedLinks?.[source.scope ?? 'local'] ?? [] })
  }
  const tree = await api.getTree()
  verifyJoin(tree, job)
  const first = sides[0]
  requireSafe(first && step === job.created.length, '接入进度异常。')
  if (sides.length === 1) return first
  const local = sides.find((b) => b.scope === 'local')
  const peer = sides.find((b) => b.scope === 'account')
  requireSafe(local && peer && sides.length === 2, '仅可合并本机与账户书签。')
  return { ...local, peer, accountOffline: false }
}

// Adding a space to both stores also needs a journal: the browser can close
// between two successful creates. Do not infer an ID from a folder name.
export async function attachSpace(
  api: BookmarksApi,
  storage: StorageApi,
  b: Binding,
  space: Space,
): Promise<Binding> {
  const sides = b.peer ? [b, b.peer] : [b]
  const { attachJob } = await storage.get('attachJob')
  const tree = await api.getTree()
  const list = (nodes: NativeNode[], side: Binding) => {
    const store = findNode(nodes, side.store)
    requireSafe(store?.children, '未找到书签存放目录。')
    return store.children.map((n) => n.id)
  }
  const job: AttachJob = attachJob ?? {
    old: b,
    before: boardFrom(tree, b),
    space,
    storeChildren: sides.map((s) => list(tree, s)),
    created: [],
  }
  requireSafe(equal(job.old, b) && equal(space, job.space), '接入进度与当前空间不一致。')
  if (!attachJob) await storage.set({ attachJob: job })
  async function verify() {
    const current = await api.getTree()
    requireSafe(equal(boardFrom(current, b), job.before), '接入期间目录发生变化。')
    for (const [i, side] of sides.entries()) {
      const id = job.created[i]
      const expected = job.storeChildren[i]!
      requireSafe(
        equal(list(current, side), id ? [...expected, id] : expected),
        '空间目录进度不一致，已停止重复创建。',
      )
      if (id) {
        const node = findNode(current, id)
        requireSafe(node?.title === space.name && node.children?.length === 0, '新空间目录已被修改。')
      }
    }
  }
  for (const side of sides.slice(job.created.length)) {
    await verify()
    const folder = await api.create({ parentId: side.store, title: space.name })
    job.created.push(folder.id)
    await storage.set({ attachJob: job })
  }
  await verify()
  const result = structuredClone(b)
  result.spaces.push({ ...space, folder: job.created[0]! })
  if (result.peer) result.peer.spaces.push({ ...space, folder: job.created[1]! })
  return result
}
