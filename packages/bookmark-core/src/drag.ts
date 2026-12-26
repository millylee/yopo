import { PUBLIC_SPACE } from '@yopo/protocol'
import { orderedForest, treeKey } from '@yopo/sdk'
import { collect } from './reconcile.ts'
import { childrenOf, equal, fixed, publicRoots, requireSafe } from './tree.ts'
import type { Binding, Change, NativeNode, NodeRecord } from './types.ts'

export interface NativeDrag {
  changes: Change[]
  binding: Binding
  roots: string[]
  from: string[]
  to: string[]
  bookmarks: number
  folders: number
  paths: { title: string; from: string; to: string }[]
}

const mixed = '跨空间拖动同时包含其他变化。未提交，请把条目移回原目录，先同步其他修改。'
const source = '检测到跨来源移动，请将条目移回原来的本机或账户目录。'
const duplicate = '目标目录已存在内容相同的书签或完整文件夹。未提交，请移回原目录并核对。'
const split = '文件夹的子项或层级也发生了变化。未提交，请先移回原目录并核对。'

type Forest = ReturnType<typeof orderedForest>
type Placement = { before: NodeRecord; spaceId: string; parentId: string | null; side: Binding }

function siblings(tree: Forest, node: NodeRecord) {
  return (node.parentId === null ? tree.spaces.get(node.spaceId) : tree.children.get(node.parentId)) ?? []
}

// Native stores give us two independent sequences at a space root. Insert
// before each next stationary sibling, retaining the original interleaving
// of existing local and account records. Trailing runs go at the end.
function insertRoots(
  original: NodeRecord[],
  placed: Placement[],
  roots: Set<string>,
  next: Map<string, NodeRecord>,
) {
  const pending = new Map<Binding, NodeRecord[]>()
  const inserts = new Map<string, NodeRecord[]>()
  for (const { before, side } of placed) {
    if (roots.has(before.id)) {
      const run = pending.get(side) ?? []
      run.push(next.get(before.id)!)
      pending.set(side, run)
    } else if (pending.has(side)) {
      inserts.set(before.id, pending.get(side)!)
      pending.delete(side)
    }
  }
  const ordered = original
    .filter((n) => !roots.has(n.id))
    .flatMap((n) => [...(inserts.get(n.id) ?? []), next.get(n.id)!])
  for (const run of pending.values()) ordered.push(...run)
  requireSafe(ordered.length === placed.length, mixed)

  // Prefer integer keys that round-trip exactly through SQLite and JSON.
  // If there is no room, rebalance only this sibling group in the same transaction.
  for (let i = 0; i < ordered.length; ) {
    if (!roots.has(ordered[i]!.id)) {
      i++
      continue
    }
    const start = i
    while (i < ordered.length && roots.has(ordered[i]!.id)) i++
    const right = ordered[i]?.sort
    let left = ordered[start - 1]?.sort ?? (right === undefined ? 0 : right - (i - start + 1) * 1024)
    const gap = right === undefined ? 1024 : Math.floor((right - left) / (i - start + 1))
    for (let j = start; j < i; j++) {
      const sort = left + gap
      if (!Number.isSafeInteger(sort) || sort <= left || (right !== undefined && sort >= right)) {
        ordered.forEach((n, index) => {
          n.sort = (index + 1) * 1024
        })
        return
      }
      ordered[j]!.sort = sort
      left = sort
    }
  }
}

/** Read a settled native tree. No browser edits, uploads or new IDs here.
 * Only a provable cross-space move takes this path. Normal edits go to
 * collect(), and private, unbound and missing nodes never become transfers. */
export function planNativeDrag(board: NativeNode[], binding: Binding): NativeDrag | undefined {
  const sides = binding.peer && !binding.accountOffline ? [binding, binding.peer] : [binding]
  const owners = new Map<string, { side: Binding; node: NodeRecord }>()
  for (const side of binding.peer ? [binding, binding.peer] : [binding]) {
    for (const { native, node } of side.links) {
      requireSafe(!owners.has(native), source)
      owners.set(native, { side, node })
    }
  }
  const placements = new Map<string, Placement>()
  const moving = new Set<string>()
  let ambiguous = false
  for (const side of sides) {
    const shared = publicRoots(side)
    const bar = childrenOf(board, side.bar)
    const pins = new Set(bar.filter((n) => fixed(side, n)).map((n) => n.id))
    if (side.fixed.some((id) => !pins.has(id))) ambiguous = true
    function visit(n: NativeNode, spaceId: string, parentId: string | null) {
      const known = owners.get(n.id)
      if (!known) ambiguous = true
      else {
        const { node: before } = known
        requireSafe(known.side === side, source)
        if (placements.has(before.id)) ambiguous = true
        placements.set(before.id, { side, before, spaceId, parentId })
        if (before.spaceId !== spaceId) moving.add(before.id)
      }
      for (const child of n.children ?? []) visit(child, spaceId, known?.node.id ?? null)
    }
    for (const n of bar) {
      if (!pins.has(n.id)) visit(n, shared.has(n.id) ? PUBLIC_SPACE : side.active, null)
    }
    for (const space of side.spaces) {
      const children = childrenOf(board, space.folder)
      if (space.id === side.active) {
        // The active storage folder is reserved for misplaced-input recovery.
        if (children.length) ambiguous = true
      } else for (const n of children) visit(n, space.id, null)
    }
  }
  if (!moving.size) return
  requireSafe(
    !binding.accountOffline && (!binding.peer || binding.peer.active === binding.active),
    '账户来源尚未恢复，请先核对原目录后再跨空间移动。',
  )
  requireSafe(!binding.spaces.some((s) => s.id === PUBLIC_SPACE), '旧版公共空间标识存在冲突，请先核对。')
  requireSafe(!ambiguous && placements.size === owners.size, mixed)
  const old = orderedForest(Array.from(owners.values(), (entry) => entry.node))
  requireSafe(old.byId.size === placements.size, mixed)
  const names = new Map(binding.spaces.map((s) => [s.id, s.name]))
  names.set(PUBLIC_SPACE, '公共空间')
  const roots = new Set<string>()
  const next = new Map<string, NodeRecord>()
  const groups = new Map<string, Placement[]>()
  let folders = 0
  for (const [id, p] of placements) {
    const { before, spaceId, parentId } = p
    requireSafe(names.has(before.spaceId) && names.has(spaceId), mixed)
    if (before.parentId) requireSafe(placements.get(before.parentId)?.side === p.side, source)
    if (moving.has(id)) {
      if (before.type === 'folder') folders++
      if (before.parentId && moving.has(before.parentId)) {
        requireSafe(before.parentId === parentId && placements.get(parentId)?.spaceId === spaceId, split)
      } else {
        requireSafe(!parentId || !moving.has(parentId), split)
        roots.add(id)
      }
    } else requireSafe(before.parentId === parentId, mixed)
    next.set(id, { ...before, spaceId, parentId })
    const key = JSON.stringify([spaceId, parentId])
    const group = groups.get(key) ?? []
    group.push(p)
    groups.set(key, group)
  }
  requireSafe(roots.size, split)
  const targets = [...groups.values()].filter((group) => group.some((p) => roots.has(p.before.id)))
  for (const group of targets) {
    insertRoots(siblings(old, next.get(group[0]!.before.id)!), group, roots, next)
  }

  // Re-run normal capture against the proposed locations. It must be a
  // no-op, including titles, URL normalization, subtree order and pin IDs.
  const shifted = structuredClone(binding)
  for (const side of shifted.peer ? [shifted, shifted.peer] : [shifted]) {
    for (const link of side.links) link.node = next.get(link.node.id)!
  }
  const confirmed = collect(board, shifted)
  requireSafe(!('missing' in confirmed) && !confirmed.changes.length, mixed)

  const final = orderedForest([...next.values()])
  for (const group of targets) {
    const occupied = new Map<string, boolean>()
    for (const n of siblings(final, next.get(group[0]!.before.id)!)) {
      const key = treeKey(n, final.children).replaceAll('&#x27;', "'")
      const moved = roots.has(n.id)
      requireSafe(!occupied.has(key) || (!moved && !occupied.get(key)), duplicate)
      occupied.set(key, moved)
    }
  }
  function path(tree: Forest, id: string) {
    let node = tree.byId.get(id)!
    const parts = [names.get(node.spaceId)!]
    while (node.parentId) {
      node = tree.byId.get(node.parentId)!
      parts.splice(1, 0, node.title || '未命名')
    }
    return parts.join(' / ')
  }
  const changes: Change[] = []
  for (const [id, after] of next) {
    const before = old.byId.get(id)!
    if (!equal(before, after)) changes.push({ before, after })
  }
  return {
    changes,
    binding: confirmed.binding,
    roots: [...roots],
    from: [...new Set([...roots].map((id) => old.byId.get(id)!.spaceId))],
    to: [...new Set([...roots].map((id) => next.get(id)!.spaceId))],
    folders,
    bookmarks: moving.size - folders,
    paths: [...roots].map((id) => ({
      title: next.get(id)!.title || '未命名',
      from: path(old, id),
      to: path(final, id),
    })),
  }
}
