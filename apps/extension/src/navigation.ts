import { isObject, isOfflineItem, type Binding, type NodeRecord, type OfflineItem, type Space } from '@yopo/protocol'
import { orderedForest } from '@yopo/sdk'

export interface LocalNavigation {
  binding?: Binding
  available?: Space[]
  revision?: number
  transferVersion?: number
  publicConflict?: boolean
  dashboardPublic?: boolean
  navigationBlocked?: boolean
  navigationCache?: unknown
}

export const localFields: (keyof LocalNavigation)[] = [
  'binding', 'available', 'revision', 'transferVersion', 'publicConflict', 'dashboardPublic', 'navigationBlocked',
]

/** Shared by the offline page and the popup. No browser or native calls here. */
export function visibleNavigation(state: LocalNavigation) {
  const b = state.binding
  if (!b || state.navigationBlocked) return
  const bound = new Set(b.spaces.map(s => s.id))
  const shared = state.transferVersion === 1 && !state.publicConflict && !bound.has('public') &&
    state.dashboardPublic !== false
  const spaces = (state.available ?? b.spaces).filter(s => bound.has(s.id) && !s.archived)
  const visible = new Set(spaces.map(s => s.id))
  if (shared) visible.add('public')
  const links = b.links.concat(b.accountOffline ? [] : (b.peer?.links ?? []))
  const tree = orderedForest(links.map(l => l.node).filter(n => visible.has(n.spaceId)))
  const active = visible.has(b.active) ? b.active : spaces[0]?.id
  // Include both source identities. A returning or replaced account starts with no cached pictures.
  const identity = b.clientId && JSON.stringify([b.clientId, b.scope, b.bar, b.peer?.clientId,
    b.peer?.bar, !!b.accountOffline, shared, active])
  const cache = state.navigationCache
  const details = new Map<string, OfflineItem>()
  if (identity && isObject(cache) && cache.identity === identity && cache.revision === state.revision &&
      Number.isSafeInteger(cache.revision) && Array.isArray(cache.items) && cache.items.length <= cacheLimit) {
    for (const item of cache.items) {
      if (isOfflineItem(item) && matches(tree.byId.get(item.id), item)) details.set(item.id, item)
    }
  }
  return { tree, spaces, active, shared, details, identity }
}

export function matches(node: NodeRecord | undefined, item: Pick<OfflineItem, 'id' | 'url' | 'spaceId'>) {
  return node?.type === 'bookmark' && node.deletedAt === null && node.id === item.id &&
    node.spaceId === item.spaceId && node.url === item.url
}

export function ordinaryUrl(raw: string) {
  try {
    if (!/^https?:\/\/[^/@?#]+(?:[/?#]|$)/i.test(raw) || /[\s\\]/.test(raw)) return
    const url = new URL(raw)
    if (!url.username && !url.password) return url.href
  } catch { /* Not a capturable page. */ }
}

export interface CaptureTab {
  id?: number
  windowId: number
  active: boolean
  incognito: boolean
  url?: string
  pendingUrl?: string
  status?: string
}

export function samePage(expected: CaptureTab, current?: CaptureTab) {
  return expected.id !== undefined && expected.id === current?.id && current.windowId === expected.windowId &&
    current.active && expected.active && current.incognito === false && expected.incognito === false &&
    !current.pendingUrl && !expected.pendingUrl && current.status !== 'loading' && expected.status !== 'loading' &&
    !!expected.url && !!ordinaryUrl(expected.url) && expected.url === current.url
}

export function captureChoices(state: LocalNavigation, tab: CaptureTab) {
  if (!samePage(tab, tab)) return []
  const view = visibleNavigation(state)
  if (!view?.identity) return []
  const url = ordinaryUrl(tab.url!)
  return view.tree.rows.filter(n => n.type === 'bookmark' && ordinaryUrl(n.url) === url).map(node => {
    const path = [node.title]
    let parent = node.parentId
    while (parent) {
      const folder = view.tree.byId.get(parent)!
      path.unshift(folder.title)
      parent = folder.parentId
    }
    const space = view.spaces.find(s => s.id === node.spaceId)
    return { node, path, space, identity: view.identity }
  })
}

export interface CaptureTarget {
  tab: CaptureTab
  identity: string
  id: string
  spaceId: string
  url: string
  revision: number
}

export type CaptureCommand = CaptureTarget & (
  | {cmd: 'captureCheck'}
  | {cmd: 'captureSave'; navigationRevision: number; cover: string}
)

export function currentTarget(state: LocalNavigation, target: CaptureTarget) {
  if (state.revision !== target.revision) return false
  return captureChoices(state, target.tab).some(({identity, node}) =>
    identity === target.identity && matches(node, target))
}

export async function checkedCapture(check: () => Promise<boolean>, capture: () => Promise<string>) {
  if (!(await check())) throw new Error('Page changed')
  const pixels = await capture()
  if (!(await check())) throw new Error('Page changed')
  return pixels
}

// Ten bounded native reads at most, performed only following a normal sync.
const cacheLimit = 80
export function cacheTargets(view: NonNullable<ReturnType<typeof visibleNavigation>>) {
  const shared: NodeRecord[] = [], active: NodeRecord[] = [], others: NodeRecord[] = []
  for (const n of view.tree.rows) {
    const queue = view.shared && n.spaceId === 'public' ? shared : n.spaceId === view.active ? active : others
    if (queue.length < cacheLimit && n.type === 'bookmark' && ordinaryUrl(n.url)) queue.push(n)
  }
  return [...shared.slice(0, 16), ...active, ...shared.slice(16), ...others].slice(0, cacheLimit)
}
