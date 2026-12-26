import type { Change, NodeRecord } from '@yopo/protocol'

const order = (a: NodeRecord, b: NodeRecord) => a.sort - b.sort || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

/** The same traversal drives selection, preview and commit. Never depend on the
 * enumeration order of the DB or the order in which checkboxes were clicked. */
export function orderedForest(nodes: NodeRecord[]) {
  const children = new Map<string, NodeRecord[]>()
  const spaces = new Map<string, NodeRecord[]>()
  const byId = new Map<string, NodeRecord>()
  for (const n of nodes) {
    if (n.deletedAt !== null) continue
    if (byId.has(n.id)) throw new Error('书签 ID 重复，请重新同步。')
    byId.set(n.id, n)
    const map = n.parentId === null ? spaces : children
    const key = n.parentId ?? n.spaceId
    const list = map.get(key) ?? []
    list.push(n)
    map.set(key, list)
  }
  for (const list of [...children.values(), ...spaces.values()]) list.sort(order)
  const rows: NodeRecord[] = []
  function visit(n: NodeRecord, depth: number) {
    if (depth > 128) throw new Error('书签层级异常。')
    rows.push(n)
    for (const child of children.get(n.id) ?? []) {
      if (n.type !== 'folder' || child.spaceId !== n.spaceId) throw new Error('书签所属目录不一致。')
      visit(child, depth + 1)
    }
  }
  for (const list of spaces.values()) for (const root of list) visit(root, 0)
  if (rows.length !== byId.size) throw new Error('书签树中有循环或孤立节点，已停止移动。')
  return { byId, children, spaces, rows }
}

/** Full ordered contents distinguish legitimate repeated addresses. */
export function treeKey(root: NodeRecord, children: Map<string, NodeRecord[]>): string {
  function shape(n: NodeRecord): unknown {
    return [n.title, n.type === 'folder' ? (children.get(n.id) ?? []).map(shape) : new URL(n.url).href]
  }
  return JSON.stringify(shape(root))
}

export function planTransfer(nodes: NodeRecord[], ids: string[], destination: string) {
  const tree = orderedForest(nodes)
  const selected = new Set(ids)
  if (!destination || !selected.size) throw new Error('请选择条目和目标空间。')
  for (const id of selected) {
    const n = tree.byId.get(id)
    if (!n) throw new Error('选中条目已不存在，请刷新后重试。')
    if (n.spaceId === destination) throw new Error('选中的条目已在目标空间，请取消选择。')
  }
  const target = tree.spaces.get(destination) ?? []
  const occupied = new Set(target.map((n) => treeKey(n, tree.children)))
  let sort = target.at(-1)?.sort ?? 0
  const changes: Change[] = []
  const moved = new Set<string>()
  let roots = 0,
    folders = 0
  for (const before of tree.rows) {
    const within = before.parentId !== null && moved.has(before.parentId)
    if (!within && !selected.has(before.id)) continue
    const after = { ...before, spaceId: destination }
    if (!within) {
      const key = treeKey(before, tree.children)
      if (occupied.has(key))
        throw new Error('目标空间或所选内容中已有相同的条目或完整文件夹，请先核对，未执行移动。')
      occupied.add(key)
      roots++
      after.parentId = null
      after.sort = sort + 1024
      if (!Number.isFinite(after.sort) || after.sort <= sort) throw new Error('目标空间的排序值超出范围。')
      sort = after.sort
    }
    if (before.type === 'folder') folders++
    moved.add(before.id)
    changes.push({ before, after })
  }
  return { changes, roots, folders, bookmarks: changes.length - folders }
}
