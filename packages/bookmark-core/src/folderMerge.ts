import { PUBLIC_SPACE, hasPublicSpace, type FolderDifference, type FolderMatch } from '@yopo/protocol'
import { signature } from './sources.ts'
import { canManage, requireSafe } from './tree.ts'
import type { Link, NativeNode, NodeRecord, RemoteState, RootPair } from './types.ts'

export function seedTree(rows: NodeRecord[]) {
  const children = new Map<string | null, NodeRecord[]>()
  const records = new Map<string, NodeRecord>()
  for (const n of rows) {
    if (n.deletedAt !== null) continue
    records.set(n.id, n)
    const siblings = children.get(n.parentId) ?? []
    siblings.push(n)
    children.set(n.parentId, siblings)
  }
  for (const group of children.values())
    group.sort((a, b) => a.sort - b.sort || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  function shape(n: NodeRecord, depth = 0): NativeNode {
    requireSafe(depth <= 128, '初始书签层级无效。')
    const { id, title } = n
    if (n.type === 'bookmark') return { id, title, url: new URL(n.url).href }
    return { id, title, children: (children.get(id) ?? []).map((child) => shape(child, depth + 1)) }
  }
  return { records, shape, roots: children.get(null) ?? [] }
}

function groupBy<T>(nodes: T[], key: (n: T) => string) {
  const groups = new Map<string, T[]>()
  for (const n of nodes) {
    const k = key(n)
    const list = groups.get(k) ?? []
    list.push(n)
    groups.set(k, list)
  }
  return groups
}

function inventory(root: NativeNode) {
  const urls = new Set<string>()
  let count = 0
  function scan(n: NativeNode) {
    count++
    if (n.url) urls.add(n.url)
    n.children?.forEach(scan)
  }
  scan(root)
  return { count, urls }
}

// URL overlap can veto a second projection. It can never establish identity.
export function overlapURLs(a: NativeNode, b: NativeNode) {
  const left = inventory(a).urls
  return [...inventory(b).urls].some((url) => left.has(url))
}

// A title can contain an embedded URL, including its login. Never send such
// credentials to the popup. Matching and capture still use unmodified data.
export function previewTitle(text: string) {
  const clean = text.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '')
  return clean.includes('@') ? clean.replace(/([a-z][a-z\d+.-]*:[/\\]{1,2}|\/\/)[^/\\?#]*@/gi, '$1') : clean
}

// Limit both the serialized preview and each individual expansion. Reserve
// a sample for each side so a large import cannot hide the other direction.
function differences(native: NativeNode[], remote: NativeNode[], links: Link[], conflict: FolderMatch['conflict'],
  flagged: Set<string>, limit: number) {
  const details: FolderDifference[] = []
  let total = 0
  function scan(nodes: NativeNode[], source: FolderDifference['source'], known: Set<string>, cap: number) {
    function visit(n: NativeNode, parent: string) {
      const marked = source === 'browser' && flagged.has(n.id)
      const changed = marked || !known.has(n.id)
      if (changed) total++
      let path = ''
      if (details.length < cap) {
        const title = previewTitle(n.title) || '…'
        const raw = parent ? parent + ' / ' + title : title
        path = raw.length > 224 ? raw.slice(0, 72) + '…' + raw.slice(-151) : raw
        if (changed) {
          const kind = conflict && conflict !== 'unrelated' ? 'conflict' : marked ? 'order' : 'added'
          details.push({ source, kind, path, folder: !!n.children })
        }
      }
      n.children?.forEach((child) => visit(child, path))
    }
    nodes.forEach((n) => visit(n, ''))
  }
  scan(native, 'browser', new Set(links.map(l => l.native)), Math.ceil(limit / 2))
  scan(remote, 'space', new Set(links.map(l => l.node.id)), limit)
  return { details, omitted: total - details.length }
}

// A nested folder needs its own evidence. Identical leaf occurrences are
// consumed once, in order, under the same parent, never across paths.
function compare(native: NativeNode, space: NativeNode, records: Map<string, NodeRecord>) {
  const links: Link[] = []
  const flagged = new Set<string>()
  let ambiguous = false
  const leftOver = new Set<string>()
  const rightOver = new Set<string>()
  function unmatched(node: NativeNode, urls: Set<string>) {
    if (node.url) urls.add(node.url)
    node.children?.forEach((child) => unmatched(child, urls))
  }
  const key = (n: NativeNode) => JSON.stringify([n.title, n.children ? null : n.url])
  function folder(a: NativeNode, b: NativeNode): number {
    const left = groupBy(a.children!, key)
    const right = groupBy(b.children!, key)
    const pairs = new Map<string, string>()
    let evidence = 0
    for (const k of new Set([...left.keys(), ...right.keys()])) {
      const local = left.get(k) ?? []
      const remote = right.get(k) ?? []
      const count = Math.min(local.length, remote.length)
      if (count && local[0]!.children && (local.length !== 1 || remote.length !== 1)) {
        ambiguous = true
        for (const item of local) flagged.add(item.id)
      }
      for (let i = 0; i < count; i++) {
        const x = local[i]!, y = remote[i]!
        pairs.set(x.id, y.id)
        if (x.children) evidence += folder(x, y)
        else {
          links.push({ native: x.id, node: records.get(y.id)! })
          evidence++
        }
      }
      for (const x of local.slice(count)) unmatched(x, leftOver)
      for (const y of remote.slice(count)) unmatched(y, rightOver)
    }
    const paired = a.children!.map((n) => pairs.get(n.id)).filter((id) => id !== undefined)
    const target = new Set(paired)
    const expected = b.children!.filter((n) => target.has(n.id))
    if (paired.some((id, i) => id !== expected[i]?.id)) flagged.add(a.id)
    if (!evidence && (a.children!.length || b.children!.length)) ambiguous = true
    links.push({ native: a.id, node: records.get(b.id)! })
    return evidence
  }
  const evidence = folder(native, space)
  const browser = inventory(native), daemon = inventory(space)
  const differentPath = [...leftOver].some((url) => rightOver.has(url))
  const conflict = differentPath ? 'ambiguous' : !evidence ? 'unrelated' : ambiguous ? 'ambiguous' : undefined
  return {
    conflict,
    links,
    flagged,
    matched: links.length,
    browserOnly: browser.count - links.length,
    spaceOnly: daemon.count - links.length,
  } as const
}

export interface FolderPlan {
  preview: FolderMatch
  links: Link[]
}

// Compute once for display and again from the verified tree at commit.
// The popup never supplies trusted mappings or raw bookmark URLs.
export function folderPlans(
  pairs: RootPair[], remote: RemoteState, spaces: string[], protectedIds: Set<string>, joining: boolean,
): FolderPlan[] {
  const plans: FolderPlan[] = []
  let budget = 192
  const candidates = pairs.flatMap(({ bar, scope }) =>
    bar.children.filter((n) => n.children).map((n) => ({ n, scope })))
  if (!candidates.length) return plans
  const native = groupBy(candidates, ({ n }) => n.title)
  const { roots, shape, records } = seedTree(remote.nodes)
  const shared = hasPublicSpace(remote)
  const visible = new Set(spaces)
  if (shared) visible.add(PUBLIC_SPACE)
  const targets = roots.filter((n) => n.type === 'folder' && visible.has(n.spaceId) && native.has(n.title))
  const sharedNames = new Set(shared ? targets.filter((n) => n.spaceId === PUBLIC_SPACE).map((n) => n.title) : [])
  for (const group of groupBy(targets, (n) => JSON.stringify([n.spaceId, n.title])).values()) {
    const first = group[0]!
    const sources = native.get(first.title)!
    const { n, scope } = sources[0]!
    const id = n.id, spaceId = first.spaceId
    const target = shape(first)
    if (group.length === 1 && sources.every((s) => signature(s.n, false) === signature(target, false))) continue
    function add(counts: Pick<FolderMatch, 'matched' | 'browserOnly' | 'spaceOnly'>,
      links: Link[], conflict?: FolderMatch['conflict'], flagged = new Set<string>()) {
      const diff = differences(sources.map((s) => s.n), group.map((row, i) => i ? shape(row) : target),
        links, conflict, flagged, Math.min(budget, 20))
      budget -= diff.details.length
      plans.push({ preview: { id, spaceId, ...counts, ...diff, ...(conflict ? { conflict } : {}) }, links })
    }
    const blocked = (conflict: FolderMatch['conflict']) =>
      add({ matched: 0, browserOnly: 0, spaceOnly: 0 }, [], conflict)
    if (sharedNames.has(first.title)) blocked('shared')
    else if (group.length !== 1 || sources.length !== 1 || !n.title.trim()) blocked('ambiguous')
    else if (!canManage(n, scope) || protectedIds.has(n.id)) blocked('protected')
    else {
      const { links, conflict, flagged, ...counts } = compare(n, target, records)
      // A second source cannot claim the original source's managed IDs.
      if (joining && conflict !== 'unrelated') blocked('protected')
      else add(counts, links, conflict, flagged)
    }
  }
  return plans
}
