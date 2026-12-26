import type { Binding, NativeNode, NodeRecord, RootPair, SourceSnapshot, StorageState } from './types.ts'
import type { ScopeIssue } from '@yopo/protocol'
import { boardFrom, childrenOf, equal, requireSafe, rootOptions } from './tree.ts'

export function additionalPair(tree: NativeNode[], b: Binding) {
  if (b.peer || b.scope === 'firefox') return
  const other = b.scope === 'account' ? 'local' : 'account'
  return rootOptions(tree).choices.find((c) => c.scope === other)
}

// Equality is intentionally strict and hierarchical. Never identify a bookmark
// by URL alone, and never delete the user's second copy.
export function signature(node: NativeNode, normalizeQuotes = true): string {
  function content(n: NativeNode): unknown {
    return [
      normalizeQuotes ? n.title.replaceAll('&#x27;', "'") : n.title,
      n.children ? n.children.map(content) : n.url,
    ]
  }
  return JSON.stringify(content(node))
}

export function overlap(existing: NativeNode[], incoming: NativeNode[]): Set<string> {
  const counts = new Map<string, number>()
  for (const n of existing) {
    const key = signature(n)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const protectedIds = new Set<string>()
  for (const n of incoming) {
    const key = signature(n)
    const count = counts.get(key) ?? 0
    if (count > 0) {
      counts.set(key, count - 1)
      protectedIds.add(n.id)
    }
  }
  return protectedIds
}

export function managedRoots(board: NativeNode[], b: Binding): NativeNode[] {
  return [b.bar, ...b.spaces.map((s) => s.folder)].flatMap((id) => childrenOf(board, id))
}

// During an account change a copied subtree often has new native IDs. Leave
// such additions in place and outside the upload queue. Already mapped nodes
// retain their identities even when the user changes their title or URL.
export function protectCopies(board: NativeNode[], b: Binding): Binding {
  const peer = b.peer!
  if (b.accountOffline) return b
  const known = (s: Binding) => new Set([...s.fixed, ...s.links.map((l) => l.native)])
  const first = known(b),
    second = known(peer)
  const local = managedRoots(board, b),
    account = managedRoots(board, peer)
  function verify(nodes: NativeNode[], foreign: Set<string>) {
    for (const n of nodes) {
      requireSafe(!foreign.has(n.id), '检测到跨来源移动，已停止写入。')
      if (n.children) verify(n.children, foreign)
    }
  }
  verify(local, second)
  verify(account, first)
  function protect(s: Binding, other: NativeNode[], seen: Set<string>) {
    const incoming = childrenOf(board, s.bar).filter((n) => !seen.has(n.id))
    if (!incoming.length) return s
    const duplicates = overlap(other, incoming)
    // Chrome may deliver the folder before its contents. Keep an unowned
    // prefix of an existing folder out of the upload queue even on that event.
    function prefix(source: NativeNode, candidate: NativeNode): boolean {
      if (source.title !== candidate.title) return false
      if (!source.children || !candidate.children)
        return source.url === candidate.url && !source.children && !candidate.children
      return (
        candidate.children.length <= source.children.length &&
        candidate.children.every((child, i) => prefix(source.children![i]!, child))
      )
    }
    for (const n of incoming) {
      if (n.children && other.some((o) => prefix(o, n))) duplicates.add(n.id)
    }
    return duplicates.size ? { ...s, fixed: [...s.fixed, ...duplicates] } : s
  }
  // For simultaneous new copies keep the local item as the canonical one.
  const main = protect(
    b,
    account.filter((n) => second.has(n.id)),
    first,
  )
  return { ...main, peer: protect(peer, local, second) }
}

// Route each logical tree exactly once. New roots belong on the local side;
// new children inherit their parent's physical store, even while it is hidden.
export function partition(b: Binding, rows: NodeRecord[]) {
  const byId = new Map(rows.map((n) => [n.id, n]))
  requireSafe(byId.size === rows.length, '服务端书签 ID 重复。')
  const owners = new Map<string, 'local' | 'account'>()
  for (const link of b.links) owners.set(link.node.id, 'local')
  for (const link of b.peer!.links) {
    requireSafe(!owners.has(link.node.id), '书签来源映射冲突。')
    owners.set(link.node.id, 'account')
  }
  const memo = new Map<string, 'local' | 'account'>()
  function owner(n: NodeRecord, depth = 0): 'local' | 'account' {
    if (memo.has(n.id)) return memo.get(n.id)!
    requireSafe(depth <= 128, '书签树层级异常。')
    const stored = owners.get(n.id)
    let result = stored ?? 'local'
    if (n.parentId && n.deletedAt === null) {
      const parent = byId.get(n.parentId)
      requireSafe(
        parent && parent.spaceId === n.spaceId && parent.type === 'folder' && parent.deletedAt === null,
        '书签父目录无效。',
      )
      const inherited = owner(parent, depth + 1)
      requireSafe(!stored || stored === inherited, '目标文件夹属于另一种书签来源，已停止跨来源写入。')
      result = inherited
    }
    memo.set(n.id, result)
    return result
  }
  const result: { local: NodeRecord[]; account: NodeRecord[] } = { local: [], account: [] }
  for (const row of rows) result[owner(row)].push(row)
  return result
}

export function snapshotSources(b: Binding, board: NativeNode[], previous?: SourceSnapshot): SourceSnapshot {
  const cut = b.spaces.length + 2
  const account = b.accountOffline ? previous?.account : board.slice(cut)
  requireSafe(account?.length === cut, '账户书签快照缺失，已停止写入。')
  return { clientId: b.clientId, at: Date.now(), local: board.slice(0, cut), account }
}

export type Presence = { issue?: ScopeIssue; offline?: boolean }

// No inference from the Chrome sign-in preference. Treat a partial pair, an
// account replacement, and a clean loss of both account roots differently.
export function inspectUnified(tree: NativeNode[], b: Binding, state: StorageState): Presence {
  const account = b.peer!
  const { choices } = rootOptions(tree)
  const local = choices.find((c) => c.scope === 'local')
  const cloud = choices.find((c) => c.scope === 'account')
  const issue = (message: string): Presence => ({
    issue: {
      message,
      canMigrate: false,
      localCount: local?.bar.children.length ?? 0,
      fixedCount: b.fixed.length + account.fixed.length,
    },
  })
  function matches(pair: RootPair | undefined, source: Binding) {
    return pair && pair.bar.id === source.bar && pair.other.id === source.other
  }
  if (!matches(local, b)) return issue('本机目录已改变。已保留两边的映射，恢复原目录后再核对。')
  if (
    tree[0]?.children?.some(
      (n) => (n.folderType === 'bookmarks-bar' || n.folderType === 'other') && typeof n.syncing !== 'boolean',
    )
  )
    return issue('浏览器没有提供完整的账户来源标识，已暂停并保留原映射。')
  const visible = tree[0]?.children?.some(
    (n) => n.syncing === true && (n.folderType === 'bookmarks-bar' || n.folderType === 'other'),
  )
  if (visible && !matches(cloud, account))
    return issue('账户目录不完整或身份已改变，已暂停。请核对原账户，避免重复导入。')
  const offline = !visible
  const transition = offline !== Boolean(b.accountOffline)
  const previous = state.sourceSnapshot
  if (previous?.clientId !== b.clientId) return issue('缺少双来源快照。已暂停，请先检查备份。')
  if (
    transition &&
    (state.transferJob ||
      state.job ||
      state.progress ||
      state.attachJob ||
      state.joinJob ||
      state.missing?.length ||
      state.outbox?.length)
  )
    return issue('来源在任务期间改变。已保留任务、快照和离线队列，请先恢复之前的书签来源。')
  try {
    const board = boardFrom(tree, { ...b, accountOffline: offline })
    if (!state.job) {
      for (const side of offline ? [b] : [b, account]) {
        const present = new Set(childrenOf(board, side.bar).map((n) => n.id))
        if (side.fixed.some((id) => !present.has(id))) {
          return issue('部分固定书签不可见、被移走或重新编号，已停止自动导入。')
        }
        const known = new Set([...side.fixed, ...side.links.map((l) => l.native)])
        const nativeIds = new Set<string>()
        function scan(n: NativeNode) {
          nativeIds.add(n.id)
          n.children?.forEach(scan)
        }
        for (const node of managedRoots(board, side)) if (!side.fixed.includes(node.id)) scan(node)
        if (side.links.some((l) => !nativeIds.has(l.native)) && [...nativeIds].some((id) => !known.has(id)))
          return issue('同时检测到旧条目缺失和新 ID，可能是浏览器重新同步。已暂停新增和删除。')
        const prior = side === b ? previous.local : previous.account
        const pins = new Set(side.fixed)
        const protectedIds = new Set<string>()
        function remember(n: NativeNode) {
          protectedIds.add(n.id)
          n.children?.forEach(remember)
        }
        childrenOf(prior, side.bar)
          .filter((n) => pins.has(n.id))
          .forEach(remember)
        function containsFixed(n: NativeNode): boolean {
          return protectedIds.has(n.id) || !!n.children?.some(containsFixed)
        }
        if (managedRoots(board, side).some((n) => !pins.has(n.id) && containsFixed(n)))
          return issue('固定目录中的条目被移入托管区域，已暂停以避免意外上传。')
      }
    }
    if (transition && previous) {
      const cut = b.spaces.length + 2
      if (
        !equal(board.slice(0, cut), previous.local) ||
        (!offline && !equal(board.slice(cut), previous.account))
      )
        return issue('来源改变时发现目录或书签变化，已暂停。不会猜测新旧节点的对应关系。')
    }
    if (offline && previous) {
      const known = new Set([...b.fixed, ...b.links.map((l) => l.native)])
      const incoming = managedRoots(board, b).filter((n) => !known.has(n.id))
      if (incoming.length && overlap(managedRoots(previous.account, account), incoming).size)
        return issue('本机出现疑似账户书签副本。已保留原件并暂停同步，请先核对。')
    }
    return { offline }
  } catch (error) {
    return issue(error instanceof Error ? error.message : '书签目录暂时不可用，已暂停。')
  }
}

// Relink a re-created account store only if its entire ordered tree matches.
// Approval is bound to this precise set of IDs. Never rename or move anything.
export async function reconnectCandidate(tree: NativeNode[], state: StorageState) {
  const b = state.binding,
    previous = state.sourceSnapshot
  if (
    !b?.peer ||
    !previous ||
    previous.clientId !== b.clientId ||
    state.outbox?.length ||
    state.attachJob ||
    state.missing?.length ||
    state.transferJob ||
    state.job ||
    state.progress ||
    state.joinJob ||
    state.migrationJob
  )
    return
  const pair = rootOptions(tree).choices.find((c) => c.scope === 'account')
  if (!pair) return
  const old = b.peer
  const matches = pair.other.children.filter(
    (dir) =>
      dir.children &&
      !dir.unmodifiable &&
      dir.syncing === true &&
      (dir.id === old.store || dir.title === 'Yopo' || dir.title.startsWith('Yopo · ')) &&
      dir.children.length === old.spaces.length + 1 &&
      dir.children.every(
        (n, index) =>
          n.children &&
          n.syncing === true &&
          !n.unmodifiable &&
          n.title === (index === 0 ? previous.account.at(-1)?.title : previous.account[index]?.title),
      ),
  )
  const store = matches[0]
  if (matches.length !== 1 || !store?.children) return
  const ids = new Map<string, string>()
  function match(left: NativeNode[], right: NativeNode[]): boolean {
    return (
      left.length === right.length &&
      left.every((n, index) => {
        const candidate = right[index]
        if (
          !candidate ||
          ids.has(n.id) ||
          candidate.title !== n.title ||
          candidate.url !== n.url ||
          candidate.syncing !== true ||
          candidate.unmodifiable ||
          !!candidate.children !== !!n.children
        )
          return false
        ids.set(n.id, candidate.id)
        return !n.children || match(n.children, candidate.children!)
      })
    )
  }
  if (!match(previous.account, [pair.bar, ...store.children.slice(1), store.children[0]!])) return
  if ([...old.fixed, ...old.links.map((l) => l.native)].some((id) => !ids.has(id))) return
  const peer: Binding = {
    ...old,
    bar: pair.bar.id,
    other: pair.other.id,
    store: store.id,
    archive: store.children[0]!.id,
    fixed: old.fixed.map((id) => ids.get(id)!),
    spaces: old.spaces.map((s) => ({ ...s, folder: ids.get(s.folder)! })),
    links: old.links.map((l) => ({ ...l, native: ids.get(l.native)! })),
  }
  const binding = { ...b, accountOffline: false, peer }
  try {
    const board = boardFrom(tree, binding)
    if (!equal(board.slice(0, b.spaces.length + 2), previous.local)) return
    const digest = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(JSON.stringify([binding, board])),
    )
    const token = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
    return { binding, board, token }
  } catch {
    return
  }
}
