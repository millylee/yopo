import { PUBLIC_SPACE, hasPublicSpace } from '@yopo/protocol'
import { childrenOf, equal, findNode, fixed, publicRoots, requireSafe, safeUrl, simulate } from './tree.ts'
import { partition, protectCopies, signature } from './sources.ts'
import { overlapURLs, seedTree } from './folderMerge.ts'
import type {
  Binding,
  BoundSpace,
  Capture,
  CaptureOptions,
  Change,
  Link,
  NativeFields,
  NativeNode,
  NodeRecord,
  Plan,
  RemoteState,
  Step,
} from './types.ts'

function byOrder(a: NodeRecord, b: NodeRecord): number {
  return a.sort - b.sort || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}

const canonical = (url: string): string => (url ? new URL(url).href : '')
const under = (b: Binding, space: BoundSpace): string => (space.id === b.active ? b.bar : space.folder)

// Partial trees arrive pre-linked from the reviewed join. The remaining
// matches must be complete, ordered trees. Consume each logical ID once.
function matchSeed(board: NativeNode[], b: Binding, seed: NodeRecord[], publicSeed = false): Binding {
  const shared = publicSeed && !b.spaces.some((s) => s.id === PUBLIC_SPACE)
  const linked = new Set([...b.links, ...(b.peer?.links ?? [])].map((l) => l.node.id))
  const { roots, shape, records } = seedTree(seed.filter((n) =>
    n.spaceId === b.active || (shared && n.spaceId === PUBLIC_SPACE)))
  roots.sort((a, b) => Number(b.spaceId === PUBLIC_SPACE) - Number(a.spaceId === PUBLIC_SPACE))
  const available = new Map<string, NativeNode[]>()
  for (const row of roots) {
    if (linked.has(row.id)) continue
    const node = shape(row),
      key = signature(node, false)
    const list = available.get(key) ?? []
    list.push(node)
    available.set(key, list)
  }
  function enlist(side: Binding) {
    const links = [...side.links]
    const known = new Set(side.links.map((l) => l.native))
    function pair(native: NativeNode, remote: NativeNode) {
      requireSafe(!linked.has(remote.id), '已有映射与初始书签树冲突。')
      linked.add(remote.id)
      links.push({ native: native.id, node: records.get(remote.id)! })
      native.children?.forEach((n, i) => pair(n, remote.children![i]!))
    }
    for (const n of childrenOf(board, side.bar)) {
      if (known.has(n.id) || fixed(side, n)) continue
      const candidate = available.get(signature(n, false))?.shift()
      if (candidate) pair(n, candidate)
    }
    return { ...side, links }
  }
  const main = enlist(b)
  if (b.peer) main.peer = enlist(b.peer)
  return main
}

// Compare with the last observed native tree, even offline. The caller persists
// the new baseline and any queued operations in one storage.local write.
function collectOne(
  board: NativeNode[],
  b: Binding,
  { approved = [], seed }: CaptureOptions = {},
  enrolling = !!seed,
): Capture {
  const prev = new Map(b.links.map((link) => [link.native, link.node]))
  const positions = new Map(b.links.map((link, i) => [link.native, i]))
  const lastSort = new Map<string, number>()
  const group = (space: string, parent: string | null) => space + ':' + (parent ?? '')
  for (const row of seed ?? []) {
    const key = group(row.spaceId, row.parentId)
    lastSort.set(key, Math.max(lastSort.get(key) ?? 0, row.sort))
  }
  const links: Link[] = []
  const changes: Change[] = []

  function visit(children: NativeNode[], spaceId: string, parentId: string | null): void {
    const items = children.map((child) => {
      const before = prev.get(child.id) ?? null
      requireSafe(
        !before || before.spaceId === spaceId,
        '检测到跨空间移动，请在扩展中核对，或将条目移回原目录。',
      )
      const url = child.url ?? ''
      const after: NodeRecord = {
        id: before?.id ?? crypto.randomUUID(),
        spaceId,
        parentId,
        type: child.children ? 'folder' : 'bookmark',
        title: child.title,
        url: before && canonical(before.url) === url ? before.url : url,
        sort: before?.sort ?? 0,
        deletedAt: null,
      }
      return { child, before, after }
    })
    let last = lastSort.get(group(spaceId, parentId)) ?? 0
    // Keep sort keys for simple appends. Rebalance if an insertion changed
    // the relative order of existing siblings.
    let previous: NodeRecord | undefined
    let needsReorder = false
    let previousPosition = -1
    let moved = false
    for (const { child, before, after } of items) {
      if (!before || before.parentId !== parentId) after.sort = last + 1024
      const position = positions.get(child.id) ?? -1
      if (position <= previousPosition || before?.parentId !== parentId) moved = true
      previousPosition = position
      if (previous && byOrder(previous, after) >= 0) needsReorder = true
      previous = after
      last = enrolling ? Math.max(last, after.sort) : after.sort
    }
    // A newly joined browser can have a different order from the daemon.
    // Keep its additional items at the end until the first projection, even
    // across a worker restart. Only a subsequent native reorder is an edit.
    if (!enrolling && moved && needsReorder)
      items.forEach(({ after }, i) => {
        after.sort = (i + 1) * 1024
      })
    for (const { child, before, after } of items) {
      if (!before || !equal(before, after)) changes.push({ before, after })
      links.push({ native: child.id, node: after })
      prev.delete(child.id)
      if (child.children) visit(child.children, spaceId, after.id)
    }
  }

  const shared = publicRoots(b)
  for (const space of b.spaces) {
    // The active space lives on the toolbar. Its parking folder is a possible
    // save target in the browser UI; review its contents separately.
    const top = childrenOf(board, under(b, space))
    visit(
      top.filter((n) => !fixed(b, n) && !shared.has(n.id)),
      space.id,
      null,
    )
  }
  if (shared.size)
    visit(
      childrenOf(board, b.bar).filter((n) => shared.has(n.id)),
      PUBLIC_SPACE,
      null,
    )
  const missing = [...prev.values()]
  if (missing.length) {
    requireSafe(missing.length <= 50, '超过 50 个节点缺失，已暂停此配置文件。请先恢复或重新绑定。')
    if (missing.length !== approved.length || missing.some((n) => !approved.includes(n.id)))
      return { missing }
    const now = Date.now()
    for (const before of missing) changes.push({ before, after: { ...before, deletedAt: now } })
  }
  return { changes, binding: { ...b, links } }
}

export function collect(board: NativeNode[], binding: Binding, options: CaptureOptions = {}): Capture {
  if (options.seed?.length) binding = matchSeed(board, binding, options.seed, options.publicSeed)
  if (!binding.peer) return collectOne(board, binding, options)
  const b = options.seed ? binding : protectCopies(board, binding)
  const peer = b.peer!
  const approved = new Set(options.approved)
  const capture = (source: Binding, seed: NodeRecord[]) =>
    collectOne(board, source, {
      seed,
      approved: source.links.filter((l) => approved.has(l.node.id)).map((l) => l.node.id),
    }, !!options.seed)
  const primary = capture(b, options.seed ?? [])
  if (b.accountOffline) return primary
  const cohort = capture(peer, [
    ...(options.seed ?? []),
    ...('binding' in primary ? primary.binding.links.map((l) => l.node) : []),
  ])
  if ('missing' in primary || 'missing' in cohort) {
    const missing = [
      ...('missing' in primary ? primary.missing : []),
      ...('missing' in cohort ? cohort.missing : []),
    ]
    requireSafe(missing.length <= 50, '超过 50 个节点缺失，已停止双来源写入。')
    return { missing }
  }
  const changes = [...primary.changes, ...cohort.changes]
  const deletions = changes.filter((c) => c.after.deletedAt !== null).length
  requireSafe(
    deletions === 0 || (deletions === approved.size && deletions <= 50 && !changes.some((c) => !c.before)),
    '两个来源同时出现新增与缺失，请先核对浏览器同步状态。',
  )
  return { changes, binding: { ...primary.binding, peer: cohort.binding } }
}

const partialFixed = '固定目录与空间目录部分重合。请在浏览器中核对同名目录，移至其他书签或更名后再同步。'

// Both physical sources share a visible toolbar. Do not let a fresh local
// projection ignore a private account folder (or vice versa).
function fixedRoots(board: NativeNode[], b: Binding, offlineAccount?: NativeNode[]) {
  const pinned = new Map<string, number>()
  const privateFolders = new Map<string, NativeNode[]>()
  for (const source of b.peer && (!b.accountOffline || offlineAccount) ? [b, b.peer] : [b]) {
    const ids = new Set(source.fixed)
    if (!ids.size) continue
    const inventory = source === b.peer && b.accountOffline && offlineAccount ? offlineAccount : board
    for (const item of childrenOf(inventory, source.bar)) {
      if (!ids.has(item.id)) continue
      const k = signature(item)
      pinned.set(k, (pinned.get(k) ?? 0) + 1)
      if (item.children) {
        const existing = privateFolders.get(item.title) ?? []
        existing.push(item)
        privateFolders.set(item.title, existing)
      }
    }
  }
  return { pinned, privateFolders }
}

// Check both sides of the switch. A previous version may already have
// materialised a conflicting subtree in the destination's parking folder.
// Nothing in this check creates, retires, or adopts any of its IDs.
export function checkSwitchFolders(
  board: NativeNode[], b: Binding, target: string, remote?: RemoteState, offlineAccount?: NativeNode[],
) {
  const { pinned, privateFolders } = fixedRoots(board, b, offlineAccount)
  if (!privateFolders.size) return false
  function verify(root: NativeNode) {
    const peers = root.children && privateFolders.get(root.title)
    if (!peers || pinned.has(signature(root))) return
    requireSafe(!peers.some(folder => overlapURLs(folder, root)), partialFixed)
  }
  for (const side of b.peer && !b.accountOffline ? [b, b.peer] : [b]) {
    const parked = side.spaces.find(s => s.id === target)
    if (parked && side.active !== target) childrenOf(board, parked.folder).forEach(verify)
  }
  if (remote) {
    const shared = hasPublicSpace(remote)
    const { roots, shape } = seedTree(remote.nodes.filter(n =>
      n.spaceId === target || (shared && n.spaceId === PUBLIC_SPACE)))
    for (const root of roots)
      if (root.type === 'folder' && privateFolders.has(root.title)) verify(shape(root))
  }
  return true
}

// Project daemon data outside the space-switch transaction. Remote tombstones
// move only the root of the retired subtree into the local archive.
export function projection(
  board: NativeNode[],
  b: Binding,
  remote: RemoteState,
  offlineAccount?: NativeNode[],
): Plan {
  const inventory = fixedRoots(board, b, offlineAccount)
  if (!b.peer) return projectOne(board, b, remote, inventory)
  const { local, account } = partition(b, remote.nodes)
  const main = projectOne(board, b, { ...remote, nodes: local }, inventory)
  if (b.accountOffline) return main
  const peer = projectOne(board, b.peer, { ...remote, nodes: account }, inventory)
  return { steps: [...main.steps, ...peer.steps], binding: { ...main.binding, peer: peer.binding } }
}

function projectOne(
  board: NativeNode[],
  b: Binding,
  remote: RemoteState,
  { pinned, privateFolders }: ReturnType<typeof fixedRoots>,
): Plan {
  const tree = structuredClone(board)
  const rows = new Map(remote.nodes.map((n) => [n.id, n]))
  const bound = new Set(b.spaces.map((s) => s.id))
  const unified = hasPublicSpace(remote)
  if (unified) {
    requireSafe(!bound.has(PUBLIC_SPACE), '原来的自定义空间与公共空间 ID 冲突，已停止写入。')
    bound.add(PUBLIC_SPACE)
  }
  const current = new Map(b.links.map((l) => [l.node.id, l.native]))
  const steps: Step[] = [],
    links: Link[] = []
  const children = new Map<string, NodeRecord[]>()
  const key = (space: string, parent: string | null) => space + ':' + (parent ?? '')
  requireSafe(rows.size === remote.nodes.length, '服务端书签 ID 重复。')
  for (const space of b.spaces) {
    requireSafe(
      remote.spaces.some((s) => s.id === space.id),
      '已绑定空间在服务中缺失，已暂停。',
    )
  }
  let count = 0
  for (const row of remote.nodes) {
    if (!bound.has(row.spaceId) || row.deletedAt != null) continue
    const group = key(row.spaceId, row.parentId)
    const siblings = children.get(group) ?? []
    siblings.push(row)
    children.set(group, siblings)
    count++
  }
  for (const siblings of children.values()) siblings.sort(byOrder)
  // A fixed entry can already display a daemon record after an HTML restore.
  // Don't create another native copy or confer ownership of the fixed one.
  function alreadyVisible(root: NodeRecord, remaining: Map<string, number>) {
    if (!remaining.size || current.has(root.id)) return false
    let size = 0,
      mapped = false
    function shape(n: NodeRecord): NativeNode {
      size++
      if (current.has(n.id)) mapped = true
      return n.type === 'folder'
        ? { id: n.id, title: n.title, children: (children.get(key(n.spaceId, n.id)) ?? []).map(shape) }
        : { id: n.id, title: n.title, url: canonical(n.url) }
    }
    const expected = shape(root)
    const k = signature(expected)
    const copies = remaining.get(k) ?? 0
    // An exact, unselected folder may have diverged since enrolment. Its
    // browser ID remains private. Never materialize another copy alongside it.
    if (!copies && !mapped && root.type === 'folder' &&
        privateFolders.get(root.title)?.some((folder) => overlapURLs(folder, expected))) {
      // Delay only a wholly unmapped, hidden subtree. Other spaces remain
      // usable, and a later rename can clear the conflict without data loss.
      requireSafe(root.spaceId !== b.active && !(unified && root.spaceId === PUBLIC_SPACE), partialFixed)
      count -= size
      return true
    }
    if (!copies || mapped) return false
    remaining.set(k, copies - 1)
    count -= size
    return true
  }
  function add(step: Step): void {
    simulate(tree, step)
    steps.push(step)
  }
  const order: { parent: string; wanted: string[] }[] = []
  function walk(spaceId: string, parentId: string | null, parent: string): void {
    const wanted: string[] = []
    const remaining = parentId === null ? new Map(pinned) : undefined
    for (const node of children.get(key(spaceId, parentId)) ?? []) {
      if (remaining && alreadyVisible(node, remaining)) continue
      const native = current.get(node.id) ?? '@' + node.id
      wanted.push(native)
      const fields: NativeFields = { title: node.title }
      if (node.type === 'bookmark') {
        requireSafe(safeUrl(node.url), '服务端地址无法安全写入原生书签。')
        fields.url = canonical(node.url)
      }
      const existing = findNode(tree, native)
      if (!existing) {
        requireSafe(!current.has(node.id), '原生书签意外缺失。')
        add({ kind: 'create', id: native, parent, fields })
      } else {
        requireSafe(Boolean(existing.children) === (node.type === 'folder'), '书签类型冲突。')
        if (!childrenOf(tree, parent).includes(existing)) add({ kind: 'move', id: native, parent })
        if (existing.title !== fields.title || existing.url !== fields.url)
          add({ kind: 'edit', id: native, fields })
      }
      links.push({ native, node })
      if (node.type === 'folder') walk(spaceId, node.id, native)
    }
    order.push({ parent, wanted })
  }
  for (const space of b.spaces) walk(space.id, null, under(b, space))
  if (unified) walk(PUBLIC_SPACE, null, b.bar)
  requireSafe(links.length === count, '服务端目录存在循环或孤立节点。')
  for (const { native, node } of b.links) {
    const next = rows.get(node.id)
    requireSafe(
      next && (next.spaceId === node.spaceId || (unified && bound.has(next.spaceId))),
      '服务端节点未找到或已移到未接入的空间，保留本地内容。请接入目标空间后重试。',
    )
    if (next.deletedAt != null && (!node.parentId || rows.get(node.parentId)?.deletedAt == null))
      add({ kind: 'move', id: native, parent: b.archive })
  }
  // Both public and active roots share one physical toolbar. Check the union
  // first, then compare order *within* each group. Never shuffle unrelated pins.
  const onBar = new Set(order.filter((group) => group.parent === b.bar).flatMap((group) => group.wanted))
  const actualBar = childrenOf(tree, b.bar).filter((n) => !fixed(b, n))
  requireSafe(
    actualBar.length === onBar.size && actualBar.every((n) => onBar.has(n.id)),
    '书签栏内容已改变。',
  )
  for (const { parent, wanted } of order) {
    const ids = new Set(wanted)
    const actual = childrenOf(tree, parent).filter((n) => !fixed(b, n) && (parent !== b.bar || ids.has(n.id)))
    requireSafe(wanted.length === actual.length, '目录内容已改变。')
    if (wanted.some((id, i) => actual[i]?.id !== id)) {
      for (const id of wanted) add({ kind: 'move', id, parent })
    }
  }
  return { steps, binding: { ...b, links } }
}
