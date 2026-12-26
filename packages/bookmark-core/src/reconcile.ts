import { childrenOf, equal, findNode, fixed, requireSafe, safeUrl, simulate } from './tree.ts'
import { partition, protectCopies } from './sources.ts'
import type {
  Binding, BoundSpace, Capture, CaptureOptions, Change, Link,
  NativeFields, NativeNode, NodeRecord, Plan, RemoteState, Step,
} from './types.ts'

function byOrder(a: NodeRecord, b: NodeRecord): number {
  return a.sort - b.sort || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}

const canonical = (url: string): string => url ? new URL(url).href : ''
const under = (b: Binding, space: BoundSpace): string => space.id === b.active ? b.bar : space.folder

// Compare with the last observed native tree, even offline. The caller persists
// the new baseline and any queued operations in one storage.local write.
function collectOne(
  board: NativeNode[], b: Binding, { approved = [], seed = [] }: CaptureOptions = {},
): Capture {
  const prev = new Map(b.links.map(link => [link.native, link.node]))
  const links: Link[] = []
  const changes: Change[] = []

  function visit(children: NativeNode[], spaceId: string, parentId: string | null): void {
    const items = children.map(child => {
      const before = prev.get(child.id) ?? null
      requireSafe(!before || before.spaceId === spaceId,
        '检测到跨空间移动，已保留原数据。请将条目移回，再分别复制和整理。')
      const url = child.url ?? ''
      const after: NodeRecord = {
        id: before?.id ?? crypto.randomUUID(),
        spaceId, parentId,
        type: child.children ? 'folder' : 'bookmark',
        title: child.title,
        url: before && canonical(before.url) === url ? before.url : url,
        sort: before?.sort ?? 0,
        deletedAt: null,
      }
      return { child, before, after }
    })
    let last = 0
    if (!parentId && seed.length) {
      for (const row of seed) {
        if (!row.parentId && row.spaceId === spaceId) last = Math.max(last, row.sort)
      }
    }
    // Keep sort keys for simple appends. Rebalance if an insertion changed
    // the relative order of existing siblings.
    let previous: NodeRecord | undefined
    let needsReorder = false
    for (const { before, after } of items) {
      if (!before || before.parentId !== parentId) after.sort = last + 1024
      if (previous && byOrder(previous, after) >= 0) needsReorder = true
      previous = after
      last = after.sort
    }
    if (needsReorder) items.forEach(({ after }, i) => { after.sort = (i + 1) * 1024 })
    for (const { child, before, after } of items) {
      if (!before || !equal(before, after)) changes.push({ before, after })
      links.push({ native: child.id, node: after })
      prev.delete(child.id)
      if (child.children) visit(child.children, spaceId, after.id)
    }
  }

  for (const space of b.spaces) {
    if (space.id === b.active) {
      requireSafe(!childrenOf(board, space.folder).length,
        '当前空间的存放目录应为空，请把新条目放回书签栏。')
    }
    const top = childrenOf(board, under(b, space))
    visit(top.filter(n => !fixed(b, n)), space.id, null)
  }
  const missing = [...prev.values()]
  if (missing.length) {
    requireSafe(missing.length <= 50, '超过 50 个节点缺失，已暂停此配置文件。请先恢复或重新绑定。')
    if (missing.length !== approved.length || missing.some(n => !approved.includes(n.id))) return { missing }
    const now = Date.now()
    for (const before of missing) changes.push({ before, after: { ...before, deletedAt: now } })
  }
  return { changes, binding: { ...b, links } }
}

export function collect(board: NativeNode[], binding: Binding, options: CaptureOptions = {}): Capture {
  if (!binding.peer) return collectOne(board,binding,options)
  const b = protectCopies(board,binding)
  const peer=b.peer!
  const approved=new Set(options.approved)
  const capture=(source:Binding,seed:NodeRecord[])=>collectOne(board,source,{
    seed, approved:source.links.filter(l=>approved.has(l.node.id)).map(l=>l.node.id),
  })
  const primary=capture(b,options.seed ?? [])
  if (b.accountOffline) return primary
  const cohort=capture(peer,[...(options.seed ?? []),...('binding' in primary?primary.binding.links.map(l=>l.node):[])])
  if ('missing' in primary || 'missing' in cohort) {
    const missing=[...('missing' in primary?primary.missing:[]),...('missing' in cohort?cohort.missing:[])]
    requireSafe(missing.length<=50,'超过 50 个节点缺失，已停止双来源写入。')
    return {missing}
  }
  const changes=[...primary.changes,...cohort.changes]
  const deletions=changes.filter(c=>c.after.deletedAt!==null).length
  requireSafe(deletions===0 || (deletions===approved.size && deletions<=50 && !changes.some(c=>!c.before)),
    '两个来源同时出现新增与缺失，请先核对浏览器同步状态。')
  return {changes,binding:{...primary.binding,peer:cohort.binding}}
}

// Project daemon data outside the space-switch transaction. Remote tombstones
// move only the root of the retired subtree into the local archive.
export function projection(board: NativeNode[], b: Binding, remote: RemoteState): Plan {
  if (!b.peer) return projectOne(board,b,remote)
  const {local,account}=partition(b,remote.nodes)
  const main=projectOne(board,b,{...remote,nodes:local})
  if (b.accountOffline) return main
  const peer=projectOne(board,b.peer,{...remote,nodes:account})
  return {steps:[...main.steps,...peer.steps],binding:{...main.binding,peer:peer.binding}}
}

function projectOne(board: NativeNode[], b: Binding, remote: RemoteState): Plan {
  const tree = structuredClone(board)
  const rows = new Map(remote.nodes.map(n => [n.id, n]))
  const bound = new Set(b.spaces.map(s => s.id))
  const current = new Map(b.links.map(l => [l.node.id, l.native]))
  const steps: Step[] = [], links: Link[] = []
  const children = new Map<string, NodeRecord[]>()
  const key = (space: string, parent: string | null) => space + ':' + (parent ?? '')
  requireSafe(rows.size === remote.nodes.length, '服务端书签 ID 重复。')
  for (const space of b.spaces) {
    requireSafe(remote.spaces.some(s => s.id === space.id), '已绑定空间在服务中缺失，已暂停。')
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
  function add(step: Step): void {
    simulate(tree, step)
    steps.push(step)
  }
  const order: { parent: string; wanted: string[] }[] = []
  function walk(spaceId: string, parentId: string | null, parent: string): void {
    const wanted: string[] = []
    for (const node of children.get(key(spaceId, parentId)) ?? []) {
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
  requireSafe(links.length === count, '服务端目录存在循环或孤立节点。')
  for (const { native, node } of b.links) {
    const next = rows.get(node.id)
    requireSafe(next && next.spaceId === node.spaceId, '服务端节点未找到或跨空间移动，保留本地内容。')
    if (next.deletedAt != null && (!node.parentId || rows.get(node.parentId)?.deletedAt == null))
      add({ kind: 'move', id: native, parent: b.archive })
  }
  for (const { parent, wanted } of order) {
    const actual = childrenOf(tree, parent).filter(n => !fixed(b, n))
    requireSafe(wanted.length === actual.length, '目录内容已改变。')
    if (wanted.some((id, i) => actual[i]?.id !== id)) {
      for (const id of wanted) add({ kind: 'move', id, parent })
    }
  }
  return { steps, binding: { ...b, links } }
}
