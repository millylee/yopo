import { hasPublicSpace, PUBLIC_SPACE, type BindingProof, type RecoveryPreview } from '@yopo/protocol'
import type { NativeClient } from '@yopo/sdk'
import type { Binding, BookmarksApi, NativeNode, RemoteState } from './types.ts'
import { boardFrom, publicRoots, requireSafe, roots } from './tree.ts'
import { collect, projection } from './reconcile.ts'

const unsupported = '仅支持核对原 Chromium 配置中的单一本机书签来源。'
const conflict = '切换备份与当前书签不一致，已停止找回。请核对原配置和完整备份。'
const changed = '书签栏与服务中有重叠或无法确认的新增项，请先核对。'

async function proofFor(client: NativeClient, bar: string, other: string, store: string, folders: string[]) {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      client.request({ action: 'lookupBinding', bar, other, store, folders }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('查找切换备份超时，请稍后重试。')), 8000)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

// Mirror the array order in src/native/lookup.rs, including binary64 sort keys.
async function digest(values: unknown[]) {
  const bytes = new TextEncoder().encode(JSON.stringify(values))
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return Array.from(hash, (v) => v.toString(16).padStart(2, '0')).join('')
}

function recordsDigest(links: Binding['links']) {
  const bits = new DataView(new ArrayBuffer(8))
  return digest(links.map(({native, node: n}) => {
    bits.setFloat64(0, n.sort)
    return [native, n.id, n.spaceId, n.parentId, n.type, n.title, n.url,
      bits.getBigUint64(0).toString(16).padStart(16, '0')]
  }))
}

// A switch snapshot was taken *before* the requested switch. Undo the
// parking swap in memory, leaving fixed, shared and archived items intact.
// Hash every child in order, excluding only proven post-checkpoint additions.
function originalDigest(board: NativeNode[], b: Binding, oldActive: string, added: Set<string>) {
  const before = structuredClone(board)
  if (b.active !== oldActive) {
    const directory = (id: string) => {
      const folder = b.spaces.find(s => s.id === id)?.folder
      const root = before.find(n => n.id === folder)
      requireSafe(root?.children, conflict)
      return root
    }
    const bar = before[0]!
    const keep = new Set([...b.fixed, ...publicRoots(b)])
    const source = directory(oldActive)
    directory(b.active).children = bar.children!.filter(n => !keep.has(n.id))
    bar.children = [...bar.children!.filter(n => keep.has(n.id)), ...source.children!]
    source.children = []
  }
  const sequence: unknown[] = []
  function visit(n: NativeNode) {
    const children = n.children?.filter(c => !added.has(c.id))
    sequence.push([n.id, n.title, n.url ?? null, children?.length ?? null])
    children?.forEach(visit)
  }
  before.forEach(visit)
  return digest(sequence)
}

// A title, URL, folder name or empty toolbar alone does not identify a space.
function activeSpace(proof: BindingProof, bar: NativeNode, store: NativeNode, links: Binding['links']) {
  const visible = new Set(bar.children!.map(n => n.id))
  const occupied = new Set(store.children!.filter(n => n.children?.length).map(n => n.id))
  const top = links.filter(l => l.node.parentId === null && l.node.spaceId !== PUBLIC_SPACE)
  const onBar = new Set(top.filter(l => visible.has(l.native)).map(l => l.node.spaceId))
  const mapped = new Set(top.map(l => l.node.spaceId))
  const candidates = proof.spaces.filter(([space, folder]) =>
    !occupied.has(folder) && (onBar.size ? onBar.has(space) : !mapped.has(space)))
  requireSafe(mapped.size && candidates.length === 1 && onBar.size <= 1, conflict)
  return candidates[0]![0]
}

function uploadList(binding: Binding, after: Binding, additional: Set<string>, remote: RemoteState) {
  const existing = new Set(remote.nodes.filter(n => n.type === 'bookmark' && !n.deletedAt)
    .map(n => new URL(n.url).href))
  const existingFolders = new Set(remote.nodes.filter(n => n.type === 'folder' && !n.deletedAt)
    .map(n => JSON.stringify([n.spaceId, n.parentId, n.title])))
  const paths = new Map<string, string>()
  const space = binding.spaces.find(s => s.id === binding.active)!.name
  const uploads: { title: string; path: string }[] = []
  for (const {native, node} of after.links) {
    const path = node.parentId ? paths.get(node.parentId) : space
    requireSafe(path !== undefined, conflict)
    if (node.type === 'folder') paths.set(node.id, path + ' / ' + node.title)
    if (!additional.has(native)) continue
    requireSafe(node.spaceId === binding.active && (node.type === 'bookmark'
      ? !existing.has(new URL(node.url).href)
      : !existingFolders.has(JSON.stringify([node.spaceId, node.parentId, node.title]))), changed)
    uploads.push({ title: node.title || node.url, path })
  }
  return uploads
}

export async function locateBinding(
  tree: NativeNode[], index: Map<string, NativeNode>, api: BookmarksApi,
  client: NativeClient, validate: (value: unknown) => void,
) {
  const {bar, other} = roots(tree, 'local')
  requireSafe(!tree[0]?.children?.some(n => n.syncing || n.source === 'firefox'), unsupported)
  // A pre-existing personal "Yopo" folder makes provision.ts append a
  // six-hex-digit suffix. Only a real management layout is a candidate.
  const stores = other.children.filter(n => (n.title === 'Yopo' || n.title.startsWith('Yopo · ')) &&
    n.children?.some(child => child.title === '本机存档' && child.children))
  const store = stores[0]
  requireSafe(stores.length === 1 && store?.children && /^Yopo(?: · [a-f0-9]{6})?$/.test(store.title) &&
    store.children.length >= 2 && store.children.length <= 257 && api.get, unsupported)
  const folders = store.children.map(n => n.id)
  const proof = await proofFor(client, bar.id, other.id, store.id, folders)
  const rootIds: [string, ...string[]] = [store.id, ...folders]
  const rootsNow = await api.get(rootIds) as (NativeNode & {dateAdded?: number})[]
  requireSafe(rootIds.every(id => {
    const added = rootsNow.find(n => n.id === id)?.dateAdded
    return added && added > 0 && added <= proof.at
  }) && proof.at <= Date.now() && index.get(proof.archive)?.title === '本机存档', conflict)

  const remote = await client.state()
  requireSafe(!remote.publicConflict, conflict)
  const rows = new Map(remote.nodes.map(n => [n.id, n]))
  const links = proof.links.map(([native, id]) => {
    const node = rows.get(id)
    const date = (index.get(native) as NativeNode & {dateAdded?: number} | undefined)?.dateAdded
    requireSafe(node && node.deletedAt === null && date && date > 0 && date <= proof.at, conflict)
    return {native, node}
  })
  requireSafe(await recordsDigest(links) === proof.recordsDigest, conflict)
  const spaces = proof.spaces.map(([id, folder]) => {
    const space = remote.spaces.find(s => s.id === id && !s.archived)
    requireSafe(space && index.get(folder)?.title === space.name, conflict)
    return { id, folder, name: space.name }
  })
  const binding: Binding = {
    clientId: proof.clientId, scope: 'local', bar: bar.id, other: other.id,
    store: store.id, archive: proof.archive, spaces, fixed: proof.fixed, links,
    active: activeSpace(proof, bar, store, links),
  }
  validate(binding)
  const before = boardFrom(tree, binding)
  const captured = collect(before, binding)
  requireSafe(!('missing' in captured) && captured.changes.every(ch => !ch.before), conflict)
  const linked = new Set(links.map(l => l.native))
  const added = new Set(captured.binding.links.map(l => l.native).filter(id => !linked.has(id)))
  for (const id of added) {
    const date = (index.get(id) as NativeNode & {dateAdded?: number}).dateAdded
    requireSafe(date && date > proof.at, changed)
  }
  requireSafe(await originalDigest(before, binding, proof.active, added) === proof.beforeDigest, conflict)
  const uploads = uploadList(binding, captured.binding, added, remote)

  // Dry run against a temporary view, without queuing or committing changes.
  const future = {...remote, nodes: [...remote.nodes, ...captured.changes.map(c => c.after)]}
  const steps = projection(before, captured.binding, future).steps
  requireSafe(steps.every(s => s.kind === 'create' || (s.kind === 'move' && s.parent !== binding.archive)), conflict)
  const bound = new Set(spaces.map(s => s.id))
  if (hasPublicSpace(remote)) bound.add(PUBLIC_SPACE)
  const mapped = new Set(links.map(l => l.node.id))
  const downloads = remote.nodes.filter(n => bound.has(n.spaceId) && !n.deletedAt && !mapped.has(n.id)).length
  requireSafe(steps.filter(s => s.kind === 'create').length === downloads, conflict)

  let privateNodes = 0
  function count(n: NativeNode) { privateNodes++; n.children?.forEach(count) }
  const barIds = new Set(bar.children.map(n => n.id))
  for (const id of proof.fixed) {
    requireSafe(barIds.has(id), conflict)
    count(index.get(id)!)
  }
  index.get(proof.archive)!.children!.forEach(count)
  const relink: RecoveryPreview['relink'] = {at: proof.at, uploads, downloads, privateNodes}
  return { binding, before, relink, revision: remote.revision }
}
