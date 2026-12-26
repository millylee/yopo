import { hasPublicSpace, PUBLIC_SPACE, type NativeReview } from '@yopo/protocol'
import { orderedForest, treeKey } from '@yopo/sdk'
import { planNativeDrag, type NativeDrag } from './drag.ts'
import { collect, projection } from './reconcile.ts'
import { signature } from './sources.ts'
import {
  boardFrom,
  canManage,
  childrenOf,
  equal,
  findNode,
  requireSafe,
  simulate,
  snapshotNode,
} from './tree.ts'
import type {
  Binding,
  Job,
  MisplacedIndex,
  NativeNode,
  Plan,
  RemoteState,
  Step,
  StorageApi,
  StorageState,
  TransferJob,
} from './types.ts'

const sides = (b: Binding) => (b.peer && !b.accountOffline ? [b, b.peer] : [b])
const stale = '书签、空间或同步版本已变化，请先同步并重新核对。'

function visit(n: NativeNode, fn: (node: NativeNode) => void) {
  fn(n)
  for (const child of n.children ?? []) visit(child, fn)
}

// Storage folders are already roots of the normal snapshot. Represent only
// the remaining direct children of Yopo to avoid duplicate IDs during replay.
function extras(tree: NativeNode[], side: Binding) {
  const reserved = new Set([side.archive, ...side.spaces.map((s) => s.folder)])
  return childrenOf(tree, side.store).filter((n) => !reserved.has(n.id))
}

export function repairBoard(tree: NativeNode[], b: Binding, normal = boardFrom(tree, b)) {
  const width = b.spaces.length + 2
  return sides(b).flatMap((side, i) => [
    ...normal.slice(i * width, (i + 1) * width),
    {
      id: side.store,
      title: findNode(tree, side.store)!.title,
      children: extras(tree, side).map(snapshotNode),
    },
  ])
}

export function normalBoard(board: NativeNode[], b: Binding) {
  return board.filter((n) => n.id !== b.store && n.id !== b.peer?.store)
}

interface Candidate {
  side: Binding
  node: NativeNode
  from: string
  inArchive: boolean
}

function archiveIds(side: Binding, board: NativeNode[], stored: StorageState) {
  const index = stored.misplacedIndex
  const saved =
    index?.clientId === side.clientId &&
    index.archives.find((a) => a.bar === side.bar && a.archive === side.archive)
  if (saved) return new Set(saved.ids)
  // Upgrade: prefer a known pre-upgrade snapshot. Without any baseline,
  // treat old archives as private history instead of proposing to import it.
  const privateIds = stored.privateIndex
  if (
    privateIds?.clientId === side.clientId &&
    privateIds.archive === side.archive &&
    privateIds.bar === side.bar
  )
    return new Set(privateIds.ids)
  const snap = stored.sourceSnapshot
  const old = snap?.clientId === side.clientId && findNode([...snap.local, ...snap.account], side.archive)
  const ids = new Set<string>()
  for (const child of (old && old.children) || childrenOf(board, side.archive))
    visit(child, (n) => ids.add(n.id))
  return ids
}

// Unknown archive entries remain pending across ordinary syncs. Only a
// completed Yopo archive move or explicit "keep" acknowledges them.
export async function rememberLocations(
  storage: StorageApi,
  b: Binding,
  board: NativeNode[],
  tree?: NativeNode[],
  job?: Job,
) {
  const { misplacedIndex: prior } = await storage.get('misplacedIndex')
  const current = prior?.clientId === b.clientId ? prior : undefined
  const protectedIds = new Set(current?.protectedIds)
  const archives: MisplacedIndex['archives'] = []
  for (const side of sides(b)) {
    const existing = current?.archives.find((a) => a.bar === side.bar && a.archive === side.archive)
    const ids = existing
      ? new Set(existing.ids)
      : archiveIds(side, board, await storage.get(['privateIndex', 'sourceSnapshot']))
    const moved = new Set(
      job?.steps.filter((s) => s.kind === 'move' && s.parent === side.archive).map((s) => s.id),
    )
    for (const n of childrenOf(board, side.archive)) {
      if (job?.type === 'repair' || moved.has(n.id)) visit(n, (c) => ids.add(c.id))
      visit(n, (c) => protectedIds.add(c.id))
    }
    const active = side.spaces.find((s) => s.id === side.active)
    requireSafe(active, stale)
    for (const n of childrenOf(board, active.folder)) visit(n, (c) => protectedIds.add(c.id))
    if (tree) for (const n of extras(tree, side)) visit(n, (c) => protectedIds.add(c.id))
    archives.push({ bar: side.bar, archive: side.archive, ids: [...ids] })
  }
  if (b.accountOffline && b.peer) {
    const saved = current?.archives.find((a) => a.bar === b.peer!.bar && a.archive === b.peer!.archive)
    if (saved) archives.push(saved)
  }
  for (const link of [...b.links, ...(b.peer?.links ?? [])]) protectedIds.delete(link.native)
  const next = { clientId: b.clientId, archives, protectedIds: [...protectedIds] }
  return equal(current, next) ? undefined : next
}

function candidates(tree: NativeNode[], b: Binding, board: NativeNode[], state: StorageState) {
  const pending: Candidate[] = []
  for (const side of sides(b)) {
    const active = side.spaces.find((s) => s.id === side.active)
    requireSafe(active, stale)
    const label = side.scope === 'account' ? '账户' : side.scope === 'firefox' ? 'Firefox' : '本机'
    const base = label + ' / ' + findNode(tree, side.store)!.title
    for (const node of extras(tree, side)) pending.push({ node, side, from: base, inArchive: false })
    const folder = findNode(tree, active.folder)!
    for (const node of folder.children ?? [])
      pending.push({ node, side, from: base + ' / ' + folder.title, inArchive: false })
    const known = archiveIds(side, board, state)
    function check(parent: NativeNode, path: string) {
      for (const node of parent.children ?? []) {
        if (!known.has(node.id)) pending.push({ node, side, from: path, inArchive: true })
        else if (node.children) check(node, path + ' / ' + node.title)
      }
    }
    const archive = findNode(tree, side.archive)!
    check(archive, base + ' / ' + archive.title)
  }
  return pending
}

export interface ReviewContext {
  review: NativeReview
  binding: Binding
  board: NativeNode[]
  before: NativeNode[]
  candidates: Candidate[]
  drag?: NativeDrag
  revision?: number
}

export async function reviewContext(
  tree: NativeNode[],
  state: StorageState,
): Promise<ReviewContext | undefined> {
  const b = state.binding
  if (
    !b ||
    state.job ||
    state.progress ||
    state.joinJob ||
    state.attachJob ||
    state.migrationJob ||
    state.transferJob
  )
    return
  const board = boardFrom(tree, b)
  const pending = candidates(tree, b, board, state)
  const drag = pending.length ? undefined : planNativeDrag(board, b)
  if (!pending.length && !drag) return
  const before = drag ? board : repairBoard(tree, b, board)
  const managed = new Set([...b.links, ...(b.peer?.links ?? [])].map((l) => l.native))
  const reserved = new Set(
    sides(b).flatMap((s) => [
      s.bar,
      s.other,
      s.store,
      s.archive,
      ...s.fixed,
      ...s.spaces.map((p) => p.folder),
    ]),
  )
  const review: NativeReview = {
    kind: drag ? 'drag' : 'misplaced',
    token: '',
    items: drag?.paths ?? [],
    bookmarks: drag?.bookmarks ?? 0,
    folders: drag?.folders ?? 0,
    canApply: true,
    canKeep: !drag,
  }
  if (!drag) {
    review.active = b.active
    review.destinations = b.spaces.filter((s) => !s.archived).map(({ id, name }) => ({ id, name }))
    if (hasPublicSpace(state) && !b.spaces.some((s) => s.id === PUBLIC_SPACE))
      review.destinations.push({ id: PUBLIC_SPACE, name: '公共空间' })
  }
  for (const { side, node, from } of pending) {
    visit(node, (n) => {
      requireSafe(
        !managed.has(n.id) && !reserved.has(n.id),
        '已有书签被移出原目录，已保留原件，请先移回原位置再同步。',
      )
      if (n.children) review.folders++
      else review.bookmarks++
    })
    if (!canManage(node, side.scope)) {
      review.reason = '含无法安全移动的条目，请先在浏览器中核对来源、网址和写入权限。'
      review.canApply = review.canKeep = false
    }
    review.items.push({
      title: node.title || node.url || '未命名',
      from,
      to: side.spaces.find((s) => s.id === side.active)!.name + ' / 书签栏',
    })
  }
  if (state.paused || b.accountOffline || state.outbox?.length || state.missing?.length) {
    review.reason = '请先恢复来源并完成待处理的同步，再核对这些书签。'
    review.canApply = review.canKeep = false
  }
  const bytes = new TextEncoder().encode(JSON.stringify([b, before, review, state.revision]))
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  review.token = Array.from(new Uint8Array(digest), (x) => x.toString(16).padStart(2, '0')).join('')
  return { binding: b, board, before, review, candidates: pending, drag, revision: state.revision }
}

export function keepPlan(ctx: ReviewContext): Plan {
  requireSafe(ctx.review.canKeep, '无法将此操作保留在本机存档。')
  const steps: Step[] = ctx.candidates
    .filter((n) => !n.inArchive)
    .map(({ node, side }) => ({ kind: 'move', id: node.id, parent: side.archive }))
  return { steps, binding: ctx.binding }
}

export function transferPlan(ctx: ReviewContext, remote: RemoteState, destination?: string): TransferJob {
  const { binding, before, drag } = ctx
  const target = destination ?? binding.active
  if (!drag)
    requireSafe(
      remote.spaces.some((s) => s.id === target && !s.archived),
      stale,
    )
  if (drag)
    requireSafe(
      drag.to.every((id) => remote.spaces.some((s) => s.id === id && !s.archived)),
      '目标空间已归档，请先恢复空间或移回原目录。',
    )
  requireSafe(drag ? destination === undefined : ctx.review.destinations?.some((s) => s.id === target), stale)
  requireSafe(ctx.review.canApply && hasPublicSpace(remote) && remote.revision === ctx.revision, stale)
  const original = orderedForest(remote.nodes)
  const links = [...binding.links, ...(binding.peer?.links ?? [])]
  requireSafe(
    links.every((l) => equal(original.byId.get(l.node.id), l.node)),
    stale,
  )
  const expected = structuredClone(before)
  const steps: Step[] = []
  const occupied = new Set(
    (original.spaces.get(target) ?? []).map((n) => treeKey(n, original.children).replaceAll('&#x27;', "'")),
  )
  for (const { node, side } of ctx.candidates) {
    const key = signature(node)
    requireSafe(!occupied.has(key), '目标空间已存在相同的条目或完整文件夹，请核对后再导入。')
    occupied.add(key)
    const parent =
      target === binding.active || target === PUBLIC_SPACE
        ? side.bar
        : side.spaces.find((s) => s.id === target)?.folder
    requireSafe(parent, stale)
    const step: Step = { kind: 'move', id: node.id, parent }
    simulate(expected, step)
    steps.push(step)
  }
  const after = drag ? expected : normalBoard(expected, binding)
  const capture = drag ?? collect(after, binding)
  requireSafe(!('missing' in capture), stale)
  if (!drag) {
    const added = new Set<string>()
    for (const { node } of ctx.candidates) visit(node, (n) => added.add(n.id))
    const linked = [...capture.binding.links, ...(capture.binding.peer?.links ?? [])]
    const allowed = new Set(linked.filter((l) => added.has(l.native)).map((l) => l.node.id))
    requireSafe(
      added.size === allowed.size &&
        capture.changes.length === added.size &&
        capture.changes.every(
          (c) =>
            !c.before &&
            c.after.spaceId === (target === PUBLIC_SPACE ? binding.active : target) &&
            allowed.has(c.after.id),
        ),
      '还存在其他修改或疑似副本，请先同步、核对后再确认。',
    )
    // Public and active roots share the toolbar. Only the reviewed new
    // records get public ownership; ordinary capture must never infer it.
    if (target === PUBLIC_SPACE) {
      let sort = original.spaces.get(target)?.at(-1)?.sort ?? 0
      const promoted = new Map(
        capture.changes.map((c) => {
          const after = { ...c.after, spaceId: target }
          if (after.parentId === null) {
            requireSafe(Number.isFinite(sort + 1024) && sort + 1024 > sort, '目标空间排序超出范围。')
            sort += 1024
            after.sort = sort
          }
          c.after = after
          return [after.id, after] as const
        }),
      )
      for (const link of linked) link.node = promoted.get(link.node.id) ?? link.node
    }
  }
  const next = new Map(remote.nodes.map((n) => [n.id, n]))
  for (const { after: node } of capture.changes) next.set(node.id, node)
  const projected = projection(after, capture.binding, { ...remote, nodes: [...next.values()] })
  requireSafe(projected.steps.length === 0, stale)
  const check = collect(after, projected.binding)
  requireSafe(!('missing' in check) && !check.changes.length, stale)
  return {
    binding,
    before,
    repair: !drag,
    plan: { steps, binding: projected.binding },
    request: {
      action: 'apply',
      transfer: true,
      id: crypto.randomUUID(),
      clientId: binding.clientId,
      revision: remote.revision,
      changes: capture.changes,
    },
  }
}
