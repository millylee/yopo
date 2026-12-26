import {
  hasPublicSpace,
  PUBLIC_SPACE,
  type ManagerItem,
  type ManagerState,
  type MovePreview,
} from '@yopo/protocol'
import { orderedForest, planTransfer, treeKey } from '@yopo/sdk'
import { boardFrom, canManage, childrenOf, equal, requireSafe } from './tree.ts'
import { collect, projection } from './reconcile.ts'
import { managedRoots, overlap, signature } from './sources.ts'
import type {
  Binding,
  Change,
  NativeNode,
  NodeRecord,
  RemoteState,
  StorageState,
  TransferJob,
} from './types.ts'

const unready = '有未完成的操作或待核对的书签，请先在扩展弹窗中完成同步或恢复。'
const stale = '书签已改变，请先在扩展弹窗中同步，再刷新管理页。'
interface Pin {
  node: NativeNode
  peer: boolean
}

export async function managementContext(raw: NativeNode[], state: StorageState, remote: RemoteState) {
  const b = state.binding
  requireSafe(b, '请先通过扩展接入浏览器书签。')
  requireSafe(!remote.publicConflict, '旧库已有名为 public 的自定义空间，已保留原内容，暂不能管理公共空间。')
  const shared = remote.spaces.find((s) => s.id === PUBLIC_SPACE)
  requireSafe(hasPublicSpace(remote) && shared, '请先升级并重启 Yopo 0.4 或更高版本的本地服务。')
  requireSafe(!b.spaces.some((s) => s.id === PUBLIC_SPACE), '原空间与公共空间 ID 重复，请先核对。')
  const board = boardFrom(raw, b)
  const spaces = [
    shared,
    ...remote.spaces.filter((s) => !s.archived && b.spaces.some((existing) => existing.id === s.id)),
  ]
  const items: ManagerItem[] = []
  const view: ManagerState = { kind: 'manager', stamp: '', active: b.active, spaces, items }
  const links = [...b.links, ...(b.peer?.links ?? [])]
  const mapped = new Map(links.map((l) => [l.node.id, l]))
  const tree = orderedForest(remote.nodes)
  if (state.paused) view.blocked = 'Yopo 已暂停。请在扩展弹窗中继续同步后再移动。'
  else if (b.accountOffline) view.blocked = '账户目录暂不可见，恢复并核对来源后再移动。'
  else if (
    state.job ||
    state.progress ||
    state.transferJob ||
    state.missing?.length ||
    state.outbox?.length ||
    state.attachJob ||
    state.joinJob ||
    state.migrationJob
  )
    view.blocked = unready
  else {
    const capture = collect(board, b)
    if (
      'missing' in capture ||
      capture.changes.length ||
      !equal(capture.binding, b) ||
      links.some((l) => !equal(l.node, tree.byId.get(l.node.id))) ||
      projection(board, b, remote).steps.length
    )
      view.blocked = stale
  }

  const pins = new Map<string, Pin>()
  for (const side of b.peer && !b.accountOffline ? [b, b.peer] : [b]) {
    const peer = side !== b
    const scope = side.scope ?? 'local'
    const fixed = new Set(side.fixed)
    const native = childrenOf(raw, side.bar).filter((n) => fixed.has(n.id))
    if (native.length !== fixed.size) view.blocked = '部分原固定项不可见，请核对原生书签栏和来源。'
    const duplicates =
      b.peer && !b.accountOffline
        ? overlap(
            peer
              ? managedRoots(board, b)
              : managedRoots(board, b.peer).filter((n) => !b.peer!.fixed.includes(n.id)),
            native,
          )
        : new Set<string>()
    function list(node: NativeNode, parentId: string | null, protectedReason?: string) {
      const id = '$pin:' + scope + ':' + node.id
      const blocked =
        protectedReason ??
        (duplicates.has(node.id)
          ? '另一来源已有相同内容，保留原件'
          : !canManage(node.children ? { ...node, children: [] } : node, scope)
            ? '条目受保护、来源不明或网址不受支持'
            : undefined)
      const note = blocked ?? (!canManage(node, scope) ? '含受保护的条目，可单独选择其他子项' : undefined)
      items.push({
        id,
        parentId,
        scope,
        spaceId: null,
        type: node.children ? 'folder' : 'bookmark',
        title: node.title,
        url: node.url ?? '',
        selectable: !note,
        note,
      })
      if (!note) pins.set(id, { node, peer })
      for (const child of node.children ?? []) list(child, id, blocked)
    }
    for (const n of native) list(n, null)
  }
  const available = new Set(spaces.map((s) => s.id))
  for (const { id, parentId, spaceId, title, type, url } of tree.rows) {
    if (!available.has(spaceId)) continue
    const selectable = mapped.has(id)
    items.push({
      id,
      parentId,
      spaceId,
      type,
      title,
      url,
      selectable,
      note: selectable ? undefined : '此项尚未绑定，若原固定项与之相同，可将它移入本空间以关联。',
    })
  }
  // The dialog uses labels from the displayed list. Reject a stale tab even
  // when a changed folder still has the same native ID and item count.
  const payload = new TextEncoder().encode(JSON.stringify([remote.revision, view]))
  const digest = await crypto.subtle.digest('SHA-256', payload)
  view.stamp = Array.from(new Uint8Array(digest), (x) => x.toString(16).padStart(2, '0')).join('')
  return { view, binding: b, board, remote, pins, tree, mapped }
}

type Context = Awaited<ReturnType<typeof managementContext>>

// Adopt a fixed tree by linking its existing native IDs. A previous projection
// may have skipped a matching restored pin. Reuse each such logical tree once.
function adopt(ctx: Context, ids: Set<string>, destination: string, staged: Binding) {
  const { tree, pins, mapped } = ctx
  const matches = new Map<string, NodeRecord[]>()
  const restored = new Set<string>()
  for (const roots of tree.spaces.values())
    for (const root of roots) {
      const key = treeKey(root, tree.children)
      restored.add(key.replaceAll('&#x27;', "'"))
      const group = matches.get(key) ?? []
      group.push(root)
      matches.set(key, group)
    }
  let sort = tree.spaces.get(destination)?.at(-1)?.sort ?? 0
  const changes: Change[] = []
  let folders = 0,
    bookmarks = 0,
    reused = 0
  function visit(side: Binding, n: NativeNode, parentId: string | null, index: number, old?: NodeRecord) {
    const row: NodeRecord = old ?? {
      id: crypto.randomUUID(),
      spaceId: destination,
      parentId,
      sort: index,
      title: n.title,
      url: n.url ?? '',
      type: n.children ? 'folder' : 'bookmark',
      deletedAt: null,
    }
    if (old) requireSafe(!mapped.has(old.id), '目标条目已映射，请先核对重名内容。')
    else changes.push({ before: null, after: row })
    side.links.push({ native: n.id, node: row })
    if (n.children) folders++
    else bookmarks++
    const children = old ? tree.children.get(old.id) : undefined
    n.children?.forEach((child, i) => visit(side, child, row.id, (i + 1) * 1024, children?.[i]))
  }
  for (const [id, { node, peer }] of pins) {
    if (!ids.has(id)) continue
    const side = peer ? staged.peer! : staged
    const key = signature(node, false)
    requireSafe(
      matches.has(key) || !restored.has(key.replaceAll('&#x27;', "'")),
      '书签库中已有疑似 HTML 恢复前的同一条目，请核对单引号和标题后重试。',
    )
    const group = matches.get(key) ?? []
    const index = group.findIndex((row) => row.spaceId === destination && !mapped.has(row.id))
    const old = index === -1 ? undefined : group.splice(index, 1)[0]
    if (old) reused++
    else {
      requireSafe(!group.length, '其他空间或本浏览器已存在相同的条目或完整文件夹，请先核对，未执行移动。')
      requireSafe(Number.isFinite(sort + 1024) && sort + 1024 > sort, '目标空间的排序值超出范围。')
      sort += 1024
    }
    side.fixed = side.fixed.filter((n) => n !== node.id)
    visit(side, node, null, sort, old)
  }
  return { changes, roots: ids.size, folders, bookmarks, fromFixed: ids.size, reused }
}

export function prepareMove(ctx: Context, ids: string[], destination: string) {
  const { view, binding, remote, board } = ctx
  requireSafe(!view.blocked, view.blocked ?? unready)
  requireSafe(
    Array.isArray(ids) && ids.length && view.spaces.some((s) => s.id === destination),
    '请选择条目和目标空间。',
  )
  const selected = new Set(ids)
  const items = view.items.filter((n) => selected.has(n.id))
  requireSafe(
    items.length === selected.size && items.every((n) => n.selectable && n.spaceId === items[0]?.spaceId),
    '请从同一来源选择可移动的条目。',
  )
  // Only the selected root owns its descendants. Moving a single child out
  // of a private folder never enrolls its ancestors or siblings.
  const covered = new Set<string>()
  for (const item of view.items) {
    if (item.parentId && covered.has(item.parentId)) {
      selected.delete(item.id)
      covered.add(item.id)
    } else if (selected.has(item.id)) covered.add(item.id)
  }
  const staged = structuredClone(binding)
  const { changes, ...counts } =
    items[0]?.spaceId === null
      ? adopt(ctx, selected, destination, staged)
      : { ...planTransfer(remote.nodes, ids, destination), fromFixed: 0, reused: 0 }
  const next = new Map(remote.nodes.map((n) => [n.id, n]))
  for (const { after } of changes) next.set(after.id, after)
  const plan = projection(board, staged, { ...remote, nodes: [...next.values()] })
  requireSafe(
    plan.steps.every((step) => step.kind === 'move'),
    '此次移动需要额外的创建或编辑，请先核对书签并同步。',
  )
  const summary: MovePreview = { kind: 'movePreview', token: crypto.randomUUID(), destination, ...counts }
  const job: TransferJob = {
    before: board,
    binding,
    plan,
    request: {
      action: 'apply',
      transfer: true,
      revision: remote.revision,
      id: crypto.randomUUID(),
      clientId: binding.clientId,
      changes,
    },
  }
  return { summary, job }
}
