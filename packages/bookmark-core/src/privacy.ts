import type { Binding, NativeNode, PrivateIndex, StorageApi } from './types.ts'
import { childrenOf, fixed } from './tree.ts'

function remember(ids: Set<string>, items: NativeNode[]) {
  for (const n of items) {
    ids.add(n.id)
    if (n.children) remember(ids, n.children)
  }
}

function protectedIds(b: Binding, board: NativeNode[], ids: Set<string>) {
  const fixed = new Set(b.fixed)
  for (const root of board) {
    if (root.id === b.bar) remember(ids, root.children?.filter((n) => fixed.has(n.id)) ?? [])
    if (root.id === b.archive) remember(ids, root.children ?? [])
  }
}

// Single-source installs before the private index may still have reliable
// native IDs in backups. A missing baseline cannot be inferred from a URL.
async function priorIds(storage: StorageApi, b: Binding, prior?: PrivateIndex) {
  if (prior?.clientId === b.clientId && prior.bar === b.bar && prior.archive === b.archive)
    return new Set(prior.ids)

  const { initialBackup, unifiedBackup, fixedBackup, switchBackup, projectionBackup, transferBackup } =
    await storage.get([
      'initialBackup',
      'unifiedBackup',
      'fixedBackup',
      'switchBackup',
      'projectionBackup',
      'transferBackup',
    ])
  const ids = new Set<string>(b.fixed)
  if (initialBackup?.binding.clientId === b.clientId) protectedIds(b, [initialBackup.bar], ids)
  if (unifiedBackup?.initial.some((s) => s.clientId === b.clientId && s.bar === b.bar))
    protectedIds(b, unifiedBackup.before, ids)
  if (fixedBackup?.clientId === b.clientId)
    remember(
      ids,
      fixedBackup.nodes.filter((n) => ids.has(n.id)),
    )
  for (const backup of [switchBackup, projectionBackup, transferBackup]) {
    if (
      backup?.binding.clientId === b.clientId &&
      backup.binding.bar === b.bar &&
      backup.binding.archive === b.archive
    )
      protectedIds(b, backup.before, ids)
  }
  // A legitimate management transfer may postdate the last backup.
  for (const { native } of b.links) ids.delete(native)
  return ids
}

// Keep only native IDs on this profile. An approved move releases precisely
// the mapped subtree. Previously observed IDs stay protected outside the bar.
function privateIndex(b: Binding, board: NativeNode[], ids: Set<string>): PrivateIndex {
  protectedIds(b, board, ids)
  for (const { native } of b.links) ids.delete(native)
  return { clientId: b.clientId, bar: b.bar, archive: b.archive, ids: [...ids] }
}

export async function snapshotPrivate(storage: StorageApi, b: Binding, board: NativeNode[]) {
  const { privateIndex: prior } = await storage.get('privateIndex')
  return privateIndex(b, board, await priorIds(storage, b, prior))
}

// Inspect the exact tree used for capture, after any durable job has resumed.
// A node still visible elsewhere is a move, even with stale deletion consent.
export async function guardCapture(storage: StorageApi, b: Binding, tree: NativeNode[], board: NativeNode[]) {
  const sides = b.peer && !b.accountOffline ? [b, b.peer] : [b]
  const managed = new Set<string>()
  for (const side of sides) {
    remember(
      managed,
      childrenOf(board, side.bar).filter((n) => !fixed(side, n)),
    )
    for (const space of side.spaces)
      if (space.id !== side.active) remember(managed, childrenOf(board, space.folder))
  }
  const missing = sides.flatMap((s) => s.links).filter((link) => !managed.has(link.native))
  if (missing.length) {
    const present = new Set<string>()
    remember(present, tree)
    if (missing.some((link) => present.has(link.native))) {
      await storage.set({ missing: [] })
      throw new Error('托管书签仍在浏览器中，但已移出管理范围。未传播删除，请将它移回原目录后重新同步。')
    }
  }

  let ids: Set<string>
  if (b.peer) {
    ids = new Set<string>()
    const { sourceSnapshot } = await storage.get('sourceSnapshot')
    if (sourceSnapshot?.clientId === b.clientId) {
      protectedIds(b, sourceSnapshot.local, ids)
      protectedIds(b.peer, sourceSnapshot.account, ids)
    }
  } else {
    const { privateIndex: prior } = await storage.get('privateIndex')
    ids = await priorIds(storage, b, prior)
    const oldSize = ids.size
    const index = privateIndex(b, board, ids)
    // Record new protected IDs even if the daemon is offline or another
    // unsynced change below blocks capture. Do not replace a pre-move backup.
    if (
      prior?.clientId !== b.clientId ||
      prior.bar !== b.bar ||
      prior.archive !== b.archive ||
      oldSize !== ids.size
    )
      await storage.set({ privateIndex: index })
  }
  const { misplacedIndex } = await storage.get('misplacedIndex')
  if (misplacedIndex?.clientId === b.clientId) {
    const linked = new Set(sides.flatMap((s) => s.links.map((l) => l.native)))
    for (const id of misplacedIndex.protectedIds) if (!linked.has(id)) ids.add(id)
  }
  if ([...managed].some((id) => ids.has(id))) {
    await storage.set({ missing: [] })
    throw new Error(
      '检测到旧固定项或本机存档中的书签被拖入托管区域。未上传，请先移回原目录并同步，旧固定项可通过「管理书签」转入。',
    )
  }
}
