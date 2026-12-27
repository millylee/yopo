import type { NavigationMeta, NavItem, NavPin, NodeRecord, Space, SyncConfig } from '@yopo/protocol'
import { t, spaceLabel } from './i18n.ts'
import { redacted, storageURL, type Index, type Route } from './library.ts'

// Match navigation/transfer.rs and remote.rs. Never include account credentials.
export function navigationObject(config: SyncConfig, spaceId: string) {
  const url = storageURL(config.endpoint)
  if (!url || url.search || url.hash || !spaceId || config.kind === 'local') return ''
  if (config.kind === 's3') {
    if (!config.bucket) return ''
    url.pathname = '/' + config.bucket + '/yopo/v1/yopo.nav.v1.' + spaceId + '.json'
  } else {
    url.pathname = url.pathname.replace(/\/?$/, '/') + 'yopo-nav-v1-' + spaceId + '.json'
  }
  return url.href
}

export type NavView = 'mixed' | 'gallery' | 'compact'
export type NavGroup = { space: Space; folder?: NodeRecord; path: string; nodes: NodeRecord[] }
export type NavRow = { node: NodeRecord; item: NavItem; pin?: NavPin; group: NavGroup }
export type NavSection = { group?: NavGroup; rows: NavRow[] }

export function showPreview(view: NavView, { item }: NavRow) {
  return view === 'gallery' || (view === 'mixed' && !!item.cover && item.preview !== false)
}

// Traverse each real directory only once. The group path is shared by all its cards.
export function directories(index: Index, route: Route) {
  const spaces = route.space ? [route.space] : [...index.personal]
  const shared = index.publicSpace
  if (shared && route.space !== shared && !route.folder) spaces.push(shared)
  const groups: NavGroup[] = []
  for (const space of spaces) {
    const folder = route.folder
    const root = [spaceLabel(space), ...(folder ? [...index.parents(folder), folder].map(f => f.title) : [])]
      .map(redacted).join(' / ')
    const stack: Pick<NavGroup, 'folder' | 'path'>[] = [{ folder, path: root }]
    while (stack.length) {
      const { folder, path } = stack.pop()!
      const children = index.branch(space.id, folder?.id)
      const nodes = children.filter(n => n.type === 'bookmark')
      groups.push({ space, folder, path, nodes })
      for (let i = children.length - 1; i >= 0; i--) {
        const sub = children[i]
        if (sub.type === 'folder') stack.push({ folder: sub, path: path + ' / ' + redacted(sub.title || t("未命名")) })
      }
    }
  }
  return groups
}

export function catalog(groups: NavGroup[], route: Route, meta?: NavigationMeta) {
  const items = new Map(meta?.items.map(item => [item.id, item]))
  const bySpace = new Map<string, Map<string, NavPin>>()
  for (const pin of meta?.pins ?? []) {
    const space = bySpace.get(pin.spaceId) ?? new Map<string, NavPin>()
    space.set(pin.id, pin)
    bySpace.set(pin.spaceId, space)
  }
  const rows: NavRow[] = []
  for (const group of groups) {
    // In All, use each bookmark's own space. In a personal space, public
    // bookmarks may also be starred specifically for that personal space.
    const pins = bySpace.get((route.space ?? group.space).id)
    for (const node of group.nodes) {
      rows.push({ node, group, pin: pins?.get(node.id), item: items.get(node.id) ?? { id: node.id } })
    }
  }
  const order = new Map<string, NavPin[]>()
  for (const [space, pins] of bySpace) {
    order.set(space, [...pins.values()].sort((a, b) => a.rank - b.rank || a.id.localeCompare(b.id)))
  }
  return { rows, order }
}

const normalize = (value: string) => value.normalize('NFKC').toLowerCase().trim()

export function sections(rows: NavRow[], query: string, favorites: boolean, filtered: boolean, limit: number) {
  const terms = normalize(query).split(/\s+/).filter(Boolean)
  const starred: NavRow[] = []
  const rest: NavRow[] = []
  let count = 0
  for (const row of rows) {
    const { group, node, item, pin } = row
    if (favorites && !pin) continue
    if (terms.length) {
      const text = normalize([redacted(node.title), redacted(node.url), redacted(item.description ?? ''),
        group.path, pin ? t("常用") : ''].join(' '))
      if (!terms.every(term => text.includes(term))) continue
    }
    count++
    if (pin && !filtered) starred.push(row)
    else if (rest.length < limit) rest.push(row)
  }
  starred.sort((a, b) => a.pin!.rank - b.pin!.rank || a.node.id.localeCompare(b.node.id))
  const result: NavSection[] = []
  if (starred.length) result.push({ rows: starred.slice(0, limit) })
  let current: NavSection | undefined
  for (const row of rest.slice(0, Math.max(0, limit - starred.length))) {
    if (row.group !== current?.group) {
      current = { group: row.group, rows: [] }
      result.push(current)
    }
    current.rows.push(row)
  }
  return { result, count }
}

// Move a single reference between its new neighbors. Never mutate native sort keys.
export function rankAt(pins: NavPin[], id: string, destination: number) {
  const others = pins.filter(pin => pin.id !== id)
  const before = others[destination - 1]?.rank
  const after = others[destination]?.rank
  if (before === undefined) return (after ?? 0) - 1
  if (after === undefined) return before + 1
  return before + (after - before) / 2
}
