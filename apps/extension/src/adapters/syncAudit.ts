import { boardFrom, equal, fixed, publicRoots, type StorageState } from '@yopo/bookmark-core'
import { isObject, PUBLIC_SPACE, type Binding, type NativeNode, type NativeRequest } from '@yopo/protocol'
import type { NativeInput } from './nativeEvents'

export type AuditScope = StorageState & { nativeInput?: NativeInput }
type ReadHost = (request: Extract<NativeRequest, { action: 'syncAudit' }>) => Promise<unknown>
type Entry = { space: string; parent: string | null; folder: boolean; tag: string }
type Index = Map<string, Entry>
type RemoteDiff = { at: number; count: number; localOnly: number; remoteOnly: number; changed: number }
type Checkpoint = { kind: 'local' | 'webdav' | 's3' | 'unknown'; diff?: RemoteDiff }
export type AuditRow = {
  local: number
  browser?: { count: number; browserOnly: number; localOnly: number; changed: number }
  remote: Checkpoint
}
export type SyncAudit = {
  active: string
  revision: number
  cloudPaused: boolean
  ticket?: string
  paused: boolean
  checkedAt: number
  unavailable?: 'offline' | 'source' | 'busy'
  personal: AuditRow
  shared?: AuditRow
}

export type LiveComparison = {
  personal?: RemoteDiff
  shared?: RemoteDiff
  error?: 'paused' | 'busy' | 'cooldown' | 'retry'
}

export async function auditLive(
  audit: SyncAudit, send: (request: Extract<NativeRequest, { action: 'syncAuditLive' }>) => Promise<unknown>,
): Promise<LiveComparison> {
  if (!audit.ticket || audit.cloudPaused) return { error: 'retry' }
  const reply = await send({ action: 'syncAuditLive', ticket: audit.ticket, confirmed: true, wake: false })
  if (!isObject(reply)) return { error: 'retry' }
  if (reply.ok !== true || reply.revision !== audit.revision) {
    const { reason } = reply
    return { error: reason === 'paused' || reason === 'busy' || reason === 'cooldown' ? reason : 'retry' }
  }
  // No fallback to a cached count. One destination can fail while the
  // other returns an independently validated object.
  return {
    personal: checkpoint(reply.activeLive, audit.personal.local).diff,
    shared: audit.shared ? checkpoint(reply.publicLive, audit.shared.local).diff : undefined,
  }
}

const validId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(v)
const count = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= 50_000
function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('unavailable')
}

function checkpoint(raw: unknown, local: number): Checkpoint {
  if (!isObject(raw) || (raw.kind !== 'local' && raw.kind !== 'webdav' && raw.kind !== 's3'))
    return { kind: 'unknown' }
  const { kind, at, count: size, localOnly, remoteOnly, changed } = raw
  if (kind === 'local' || !count(size) || !count(localOnly) || !count(remoteOnly) || !count(changed) ||
      typeof at !== 'number' || !Number.isSafeInteger(at) || at <= 0 || at > 8_640_000_000_000_000 ||
      local - localOnly !== size - remoteOnly || size - remoteOnly < changed) return { kind }
  return { kind, diff: { at, count: size, localOnly, remoteOnly, changed } }
}

// The audit is independent of the sync client. Never feed an audit page into
// a normal state read, the projection planner, or the last-success indicators.
async function desktop(spaceId: string, send: ReadHost) {
  const nodes: Index = new Map()
  let revision: number | undefined, shared: boolean | undefined
  for (;;) {
    let timer: ReturnType<typeof setTimeout> | undefined
    let page: unknown
    try {
      page = await Promise.race([
        send({ action: 'syncAudit', wake: false, spaceId, offset: nodes.size, revision }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('unavailable')), 10_000)
        }),
      ])
    } finally {
      clearTimeout(timer)
    }
    check(isObject(page) && page.ok === true && typeof page.revision === 'number' &&
      Number.isSafeInteger(page.revision) && typeof page.public === 'boolean' &&
      Array.isArray(page.entries) && page.entries.length <= 1300 && nodes.size + page.entries.length <= 50_000)
    revision ??= page.revision
    shared ??= page.public
    check(revision === page.revision && shared === page.public)
    for (const row of page.entries) {
      check(Array.isArray(row) && row.length === 5)
      const [id, space, parent, kind, tag] = row
      check(validId(id) && !nodes.has(id) && (space === spaceId || (shared && space === PUBLIC_SPACE)) &&
        (parent === null || validId(parent)) && (kind === 'bookmark' || kind === 'folder') &&
        typeof tag === 'string' && /^[0-9a-f]{64}$/.test(tag))
      nodes.set(id, { space, parent, folder: kind === 'folder', tag })
    }
    if (page.nextOffset === null) return {
      nodes, shared, revision, activeBase: page.activeBase, publicBase: page.publicBase,
      cloudPaused: page.cloudPaused === true,
      ticket: typeof page.auditTicket === 'string' && /^[0-9a-f-]{36}$/.test(page.auditTicket)
        ? page.auditTicket : undefined,
    }
    check(page.entries.length > 0 && page.nextOffset === nodes.size)
  }
}

async function digest(node: NativeNode) {
  const url = node.url ? new URL(node.url).href : ''
  const data = new TextEncoder().encode(JSON.stringify([node.title, url]))
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', data))
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}

// The native tree, not the last binding, is the inventory. Mappings identify
// common rows. Two equal URLs with different identities are still two rows.
async function inventory(board: NativeNode[], b: Binding, state: AuditScope) {
  const result: Index = new Map()
  const pending: { node: NativeNode; entry: Entry }[] = []
  const hidden = new Set<string>()
  const prior = state.privateIndex
  if (prior?.clientId === b.clientId && prior.bar === b.bar && prior.archive === b.archive)
    for (const id of prior.ids) hidden.add(id)
  if (state.nativeInput?.clientId === b.clientId)
    for (const id of state.nativeInput.protectedIds) hidden.add(id)
  const snapshot = state.sourceSnapshot
  for (const side of b.peer ? [b, b.peer] : [b]) {
    const bar = board.find(n => n.id === side.bar)
    check(bar?.children && side.active === b.active)
    if (snapshot?.clientId === b.clientId) {
      const remember = (n: NativeNode) => { hidden.add(n.id); n.children?.forEach(remember) }
      for (const root of side === b ? snapshot.local : snapshot.account) {
        if (root.id === side.archive) remember(root)
        if (root.id === side.bar) root.children?.filter(n => fixed(side, n)).forEach(remember)
      }
    }
    const shared = publicRoots(side)
    const links = new Map(side.links.map(l => [l.native, l.node.id]))
    const visit = (n: NativeNode, space: string, parent: string | null) => {
      if (fixed(side, n) || (!links.has(n.id) && hidden.has(n.id))) return
      const id = links.get(n.id) ?? ':' + n.id
      check(!result.has(id) && result.size < 50_000)
      const entry = { space, parent, folder: !!n.children, tag: '' }
      result.set(id, entry)
      pending.push({ node: n, entry })
      n.children?.forEach(child => visit(child, space, id))
    }
    for (const root of bar.children) visit(root, shared.has(root.id) ? PUBLIC_SPACE : side.active, null)
  }
  for (let i = 0; i < pending.length; i += 128)
    await Promise.all(pending.slice(i, i + 128).map(async ({ node, entry }) => { entry.tag = await digest(node) }))
  return result
}

function compare(local: Index, browser: Index | undefined, space: string, base: unknown): AuditRow {
  const total = (rows: Index) => {
    let value = 0
    for (const item of rows.values()) if (item.space === space && !item.folder) value++
    return value
  }
  const localCount = total(local)
  const row: AuditRow = { local: localCount, remote: checkpoint(base, localCount) }
  if (!browser) return row
  const size = total(browser)
  let matched = 0, changed = 0
  for (const [id, item] of browser) {
    if (item.space !== space || item.folder) continue
    const current = local.get(id)
    if (current?.space !== space || current.folder) continue
    matched++
    let key: string | null = id
    for (let depth = 0; key != null; depth++) {
      check(depth <= 128)
      const a = browser.get(key), b = local.get(key)
      if (!a || !b || a.tag !== b.tag || a.parent !== b.parent || a.folder !== b.folder) {
        changed++
        break
      }
      key = a.parent
    }
  }
  row.browser = { count: size, browserOnly: size - matched, localOnly: localCount - matched, changed }
  return row
}

export async function auditSync(
  read: () => Promise<AuditScope>, tree: () => Promise<NativeNode[]>, send: ReadHost,
): Promise<SyncAudit> {
  const state = await read()
  const b = state.binding
  check(b && validId(b.active) && b.active !== PUBLIC_SPACE && b.spaces.some(s => s.id === b.active))
  let unavailable: SyncAudit['unavailable'], actual: Index | undefined, before: NativeNode[] | undefined
  if (state.job || state.joinJob || state.attachJob || state.transferJob || state.restoreJob || state.migrationJob)
    unavailable = 'busy'
  else if (b.accountOffline) unavailable = 'offline'
  else {
    try {
      before = boardFrom(await tree(), b)
      actual = await inventory(before, b, state)
    } catch {
      unavailable = 'source'
    }
  }
  const local = await desktop(b.active, send)
  if (actual) check(equal(before, boardFrom(await tree(), b)))
  check(equal(state, await read()))
  return {
    active: b.active, revision: local.revision, cloudPaused: local.cloudPaused, ticket: local.ticket,
    paused: !!state.paused, checkedAt: Date.now(), unavailable,
    personal: compare(local.nodes, actual, b.active, local.activeBase),
    shared: local.shared ? compare(local.nodes, actual, PUBLIC_SPACE, local.publicBase) : undefined,
  }
}
