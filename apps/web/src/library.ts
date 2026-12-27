import { t, locale } from './i18n.ts'
import type { Change, NodeRecord, Space, SpaceSync, WebCommand, WebState } from '@yopo/protocol'

export type Page = 'nav' | 'all' | 'space' | 'sync' | 'history' | 'trash' | 'workspaces' | 'organize'
export type Route = { page: Page; space?: Space; folder?: NodeRecord }
export type Layout = 'grid' | 'list'

export const formatTime = (ms: number) => new Date(ms).toLocaleString(locale(), { hour12: false })
export const spaceIcon = (id: string) => id === 'home' || id === 'work' ? id : 'space'

export function bookmarkLink(value: string): URL | null {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : null
  } catch {
    return null
  }
}

// Sync endpoints use separate credential fields. Never accept URL userinfo there.
export function storageURL(value: string): URL | null {
  const url = bookmarkLink(value)
  return url && !url.username && !url.password ? url : null
}

function bookmarkInput(text: string) {
  const scheme = /^[a-z][a-z\d+.-]*:/i.test(text) && !/^[^:/]+:\d+(?:[/?#]|$)/.test(text)
  return text ? bookmarkLink(scheme ? text : 'https://' + text) : null
}

export function hasBookmarkUserInfo(text: string) {
  if (!text.includes('@')) return false
  const url = bookmarkInput(text.trim())
  return Boolean(url?.username || url?.password)
}

export function bookmarkURL(text: string) {
  const url = bookmarkInput(text)
  if (!url) throw new Error(t("请填写有效的 HTTP 或 HTTPS 网址。"))
  return url
}

function append<T>(map: Map<string | null, T[]>, id: string | null, item: T) {
  const siblings = map.get(id)
  if (siblings) siblings.push(item)
  else map.set(id, [item])
}

// Look up nodes by ID only. Equal URLs and identically named folders remain distinct.
export function buildIndex({ spaces, nodes, sync, defaultSync, publicConflict, transferVersion }: WebState) {
  const byId = new Map(nodes.map(n => [n.id, n]))
  const bySpace = new Map(spaces.map(s => [s.id, s]))
  // An older daemon may already have an unrelated user-created "public" ID.
  const publicSpace = !publicConflict && transferVersion === 1 ? bySpace.get('public') : undefined
  const personal = spaces.filter(s => s !== publicSpace && !s.archived)
  const archived = spaces.filter(s => s !== publicSpace && s.archived)
  const visible = spaces.filter(s=>s === publicSpace || !s.archived)
  const canTransfer = Boolean(publicSpace && personal.length)
  const byParent = new Map<string | null, NodeRecord[]>()
  const tree = new Map<string, Map<string | null, NodeRecord[]>>()
  const counts = new Map<string, number>()
  const trash: NodeRecord[] = []
  let count = 0
  for (const n of nodes) {
    append(byParent, n.parentId, n)
    if (n.deletedAt !== null) {
      const parent = n.parentId ? byId.get(n.parentId) : null
      if (parent?.deletedAt !== n.deletedAt) trash.push(n)
      continue
    }
    if (n.type === 'bookmark') {
      counts.set(n.spaceId, (counts.get(n.spaceId) ?? 0) + 1)
      if (!bySpace.get(n.spaceId)?.archived) count++
    }
    let space = tree.get(n.spaceId)
    if (!space) {
      space = new Map()
      tree.set(n.spaceId, space)
    }
    append(space, n.parentId, n)
  }
  for (const space of tree.values()) {
    for (const rows of space.values()) {
      rows.sort((a, b) => a.sort - b.sort || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    }
  }
  trash.sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0))

  function branch(spaceId: string, parentId: string | null = null) {
    return tree.get(spaceId)?.get(parentId) ?? []
  }

  function parents(node: NodeRecord) {
    const list: NodeRecord[] = []
    const seen = new Set<string>()
    let key = node.parentId
    while (key && !seen.has(key)) {
      const parent = byId.get(key)
      if (!parent) break
      list.push(parent)
      seen.add(key)
      key = parent.parentId
    }
    return list.reverse()
  }

  // An item trashed before its parent has its own restoration boundary.
  function subtree(node: NodeRecord) {
    const group = [node]
    for (const current of group) {
      for (const child of byParent.get(current.id) ?? []) {
        if (child.deletedAt === node.deletedAt) group.push(child)
      }
    }
    return group
  }

  function folders(spaceId: string, exclude?: string) {
    const options: { id: string; label: string }[] = []
    const stack = branch(spaceId).map(node => ({ node, depth: 0 })).reverse()
    while (stack.length) {
      const next = stack.pop()
      if (!next || next.node.type !== 'folder' || next.node.id === exclude) continue
      const { node, depth } = next
      options.push({
        id: node.id,
        label: '　'.repeat(Math.min(depth, 12)) + '└ ' + (node.title || t("未命名")),
      })
      const children = branch(spaceId, node.id)
      for (let i = children.length - 1; i >= 0; i--) stack.push({ node: children[i], depth: depth + 1 })
    }
    return options
  }

  const configs = new Map(sync.map(c => [c.spaceId, c]))
  function config(spaceId: string): SpaceSync {
    return configs.get(spaceId) ?? { ...defaultSync, spaceId, mode: 'inherit', conflict: false }
  }
  const inherited = spaces.filter(s => config(s.id).mode === 'inherit')
  return {
    bySpace, byId, count, counts, trash, branch, parents, subtree, folders, config, inherited,
    publicSpace, personal, archived, visible, canTransfer,
  }
}

export type Index = ReturnType<typeof buildIndex>

export type Group = { space?: Space; rows: NodeRecord[] }

// Only top-level browsing composes the public section with an ordinary space.
// Tree traversal, ownership, counts, search and bulk operations stay scoped.
export function visibleGroups(index: Index, route: Route, search: string): Group[] {
  if (search) {
    const rows = Array.from(index.byId.values()).filter(node =>
      node.deletedAt == null && !index.bySpace.get(node.spaceId)?.archived &&
      (!route.space || node.spaceId === route.space.id) &&
      matchesSearch(node, search))
    return [{ rows }]
  }
  if (route.page === 'trash') return [{ rows: index.trash }]
  const { publicSpace, personal, branch } = index
  const { space, folder } = route
  if (space && (folder || !publicSpace || space.id === publicSpace.id)) {
    return [{ rows: branch(space.id, folder?.id) }]
  }
  const groups = (space ? [space] : personal).map(s => ({ space: s, rows: branch(s.id) }))
  if (publicSpace) groups.unshift({ space: publicSpace, rows: branch(publicSpace.id) })
  return groups
}

// Never index URL userinfo, including URLs used as titles.
export function redacted(text: string) {
  if (!text.includes('@')) return text
  const url = bookmarkLink(text)
  if (!url?.username && !url?.password) return text
  url.username = ''
  url.password = ''
  return url.href
}

export function matchesSearch(node: NodeRecord, search: string) {
  const text = (redacted(node.title) + ' ' + redacted(node.url)).normalize('NFKC').toLowerCase()
  return search.normalize('NFKC').toLowerCase().trim().split(/\s+/).every(term => text.includes(term))
}

export function parseRoute(hash: string, index: Index): Route {
  const [page, sid, fid] = hash.slice(1).split('/')
  const space = index.bySpace.get(sid)
  const folder = index.byId.get(fid)
  if ((page === 'space' || page === 'nav') && space && !space.archived) {
    const inSpace = folder?.spaceId === sid && folder.type === 'folder' && folder.deletedAt == null
    return { page, space, folder: inSpace ? folder : undefined }
  }
  if (page === 'nav' || page === 'sync' || page === 'history' || page === 'trash' || page === 'workspaces' || page === 'organize') return { page }
  return { page: 'all' }
}

export function apply(changes: Change[]): WebCommand {
  return { action: 'apply', clientId: 'web', id: crypto.randomUUID(), changes }
}

export function reorder(siblings: NodeRecord[], pos: number, offset: -1 | 1): Change[] {
  const to = pos + offset
  if (!siblings[pos] || !siblings[to]) return []
  const ordered = siblings.slice()
  ordered[pos] = siblings[to]
  ordered[to] = siblings[pos]
  // Two clients may have inserted at the same position. Renumber only when a
  // tie involving the swapped pair would lose the requested order.
  const low = Math.min(pos, to)
  const high = low + 1
  const tied = siblings[low - 1]?.sort === siblings[low].sort ||
    siblings[low].sort === siblings[high].sort || siblings[high].sort === siblings[high + 1]?.sort
  return ordered.flatMap((before, i) => {
    const sort = tied ? i + 1 : siblings[i].sort
    return before.sort === sort ? [] : [{ before, after: { ...before, sort } }]
  })
}
