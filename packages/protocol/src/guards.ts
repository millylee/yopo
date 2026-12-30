import type { DesktopUpdate, NodeRecord, Space } from './library.ts'
import type { RemoteState } from './native.ts'
import type { CommandResult, LinkCheck, LinkReport, PreviewCommand, PreviewResult, SyncConfig, WebState } from './web.ts'

export const protocolVersion = 1

export function requireCompatible(value:unknown) {
  if (isObject(value) && value.protocolVersion !== undefined && value.protocolVersion !== protocolVersion)
    throw new Error('本机协议不兼容，未提交改动。请升级 Yopo，保留现有队列和备份。')
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isSpace(value: unknown): value is Space {
  return isObject(value) && typeof value.id === 'string' && typeof value.name === 'string' &&
    (value.archived === undefined || typeof value.archived === 'boolean') &&
    (value.color === undefined || (typeof value.color === 'string' && /^(#[0-9a-f]{6})?$/i.test(value.color))) &&
    (value.icon === undefined || typeof value.icon === 'string')
}

function isNode(value: unknown): value is NodeRecord {
  return isObject(value) && typeof value.id === 'string' && typeof value.spaceId === 'string' &&
    (value.parentId === null || typeof value.parentId === 'string') &&
    (value.type === 'folder' || value.type === 'bookmark') &&
    typeof value.title === 'string' && typeof value.url === 'string' && Number.isFinite(value.sort) &&
    (value.deletedAt === null || Number.isSafeInteger(value.deletedAt))
}

export function validBuildInfo(value: Record<string, unknown>) {
  return (value.buildChannel === undefined || ['local','preview','release'].some(c => c === value.buildChannel)) &&
    (value.buildId === undefined || (typeof value.buildId === 'string' && /^[a-f0-9]{8}$/i.test(value.buildId)))
}

export function isDesktopUpdate(value: unknown): value is DesktopUpdate {
  return isObject(value) && value.ok === true && typeof value.version === 'string' &&
    /^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(value.version) &&
    (value.buildChannel === 'preview' || value.buildChannel === 'release') &&
    typeof value.buildId === 'string' && /^[a-f0-9]{8}$/.test(value.buildId)
}

export function isRemoteState(value: unknown): value is RemoteState {
  return isObject(value) && Number.isSafeInteger(value.revision) &&
    (value.protocolVersion === undefined || value.protocolVersion === protocolVersion) &&
    (value.daemonVersion === undefined || typeof value.daemonVersion === 'string') &&
    validBuildInfo(value) &&
    (value.navigationVersion === undefined || Number.isSafeInteger(value.navigationVersion)) &&
    (value.navigationRevision === undefined || (typeof value.navigationRevision === 'number' &&
      Number.isSafeInteger(value.navigationRevision) && value.navigationRevision >= 0)) &&
    (value.transferVersion === undefined || Number.isSafeInteger(value.transferVersion)) &&
    (value.publicConflict === undefined || typeof value.publicConflict === 'boolean') &&
    Array.isArray(value.spaces) && value.spaces.every(isSpace) &&
    Array.isArray(value.nodes) && value.nodes.every(isNode) &&
    (value.nextOffset == null || Number.isSafeInteger(value.nextOffset)) &&
    (value.url === undefined || typeof value.url === 'string')
}

function isConfig(value: unknown): value is SyncConfig {
  return isObject(value) && ['local','webdav','s3'].some(k => value.kind === k) &&
    ['endpoint','username','bucket','region'].every(k => typeof value[k] === 'string') &&
    (value.lastSync === null || Number.isSafeInteger(value.lastSync)) &&
    (value.error === null || typeof value.error === 'string') && typeof value.dirty === 'boolean' &&
    (value.conflict === undefined || typeof value.conflict === 'boolean') &&
    !('password' in value || 'secret' in value)
}

export function isWebState(value: unknown): value is WebState {
  return isObject(value) && value.ok === true && isRemoteState(value) && value.nextOffset == null &&
    (value.locale === undefined || ['zh-CN','zh-TW','en'].some(code=>value.locale===code)) &&
    (value.syncPaused === undefined || typeof value.syncPaused === 'boolean') &&
    (value.navigationTransferVersion === undefined || Number.isSafeInteger(value.navigationTransferVersion)) &&
    (value.spacePrefsVersion === undefined || Number.isSafeInteger(value.spacePrefsVersion)) &&
    (value.checkLinksVersion === undefined || Number.isSafeInteger(value.checkLinksVersion)) &&
    (value.retention === undefined || (isObject(value.retention) && Number.isSafeInteger(value.retention.days))) &&
    isConfig(value.defaultSync) && Array.isArray(value.sync) &&
    value.sync.every(s => isObject(s) && typeof s.spaceId === 'string' &&
      ['inherit','custom','local'].some(mode => s.mode === mode) &&
      typeof s.conflict === 'boolean' && isConfig(s)) &&
    Array.isArray(value.snapshots) && value.snapshots.every(s => isObject(s) &&
      typeof s.id === 'string' && typeof s.reason === 'string' && Number.isSafeInteger(s.createdAt))
}

export function isLinkReport(command: LinkCheck, value: unknown): value is LinkReport {
  if (!isObject(value) || value.ok !== true || !Array.isArray(value.results)) return false
  const expected = new Set(command.ids)
  return command.ids.length === expected.size && value.results.length === expected.size &&
    value.results.every(row => isObject(row) && typeof row.id === 'string' && expected.delete(row.id) &&
      ['ok','broken','unknown','skipped'].some(status => status === row.status) &&
      (row.code == null || Number.isSafeInteger(row.code)) && (row.reason == null || typeof row.reason === 'string'))
}

export function isPreviewResult<C extends PreviewCommand>(cmd: C, value: unknown): value is PreviewResult<C> {
  if (!isObject(value) || value.ok !== true || !Number.isSafeInteger(value.revision)) return false
  const matches = (item: unknown, id: string) => isNode(item) && item.id === id
  switch (cmd.action) {
    case 'previewRestore': return Array.isArray(value.changes) && value.changes.every(c =>
      isObject(c) && typeof c.id === 'string' && matches(c.after,c.id) &&
      (c.before === null || matches(c.before,c.id))) &&
      Array.isArray(value.spaces) && value.spaces.every(s => isObject(s) && typeof s.id === 'string' &&
        typeof s.before === 'string' && typeof s.after === 'string')
    case 'previewConflict': return typeof value.tag === 'string' && value.tag.length > 0 &&
      typeof value.localName === 'string' && typeof value.remoteName === 'string' &&
      Array.isArray(value.items) && value.items.every(c => isObject(c) && typeof c.id === 'string' &&
        (c.local === null || matches(c.local,c.id)) && (c.remote === null || matches(c.remote,c.id)) &&
        (c.local !== null || c.remote !== null)) &&
      new Set(value.items.map(c => c.id)).size === value.items.length
    case 'previewCleanup': return value.days === cmd.days && typeof value.token === 'string' &&
      value.token.length > 0 && [value.backups,value.snapshots,value.operations].every(n =>
        typeof n === 'number' && Number.isSafeInteger(n) && n >= 0)
    case 'previewRemoteCopy': return typeof value.exists === 'boolean' && typeof value.canRemove === 'boolean' &&
      typeof value.reason === 'string' && typeof value.token === 'string' && (!value.canRemove || (value.exists && !!value.token)) &&
      typeof value.location === 'string' && typeof value.name === 'string' &&
      (value.lastSync === null || Number.isSafeInteger(value.lastSync)) &&
      [value.bookmarks,value.folders,value.trashed].every(n =>
        typeof n === 'number' && Number.isSafeInteger(n) && n >= 0) &&
      Array.isArray(value.nodes) && value.nodes.every(n => isNode(n) && n.spaceId === cmd.spaceId)
  }
}

export function isCommandResult(value: unknown): value is CommandResult {
  return isObject(value) && value.ok === true &&
    (value.status === undefined || value.status === 'committed') &&
    (value.revision === undefined || Number.isSafeInteger(value.revision)) &&
    (value.conflicts === undefined || Number.isSafeInteger(value.conflicts))
}
