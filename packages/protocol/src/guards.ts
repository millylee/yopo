import type { NodeRecord, Space } from './library.ts'
import type { RemoteState } from './native.ts'
import type { CommandResult, SyncConfig, WebState } from './web.ts'

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isSpace(value: unknown): value is Space {
  return isObject(value) && typeof value.id === 'string' && typeof value.name === 'string'
}

function isNode(value: unknown): value is NodeRecord {
  return isObject(value) && typeof value.id === 'string' && typeof value.spaceId === 'string' &&
    (value.parentId === null || typeof value.parentId === 'string') &&
    (value.type === 'folder' || value.type === 'bookmark') &&
    typeof value.title === 'string' && typeof value.url === 'string' && Number.isFinite(value.sort) &&
    (value.deletedAt === null || Number.isSafeInteger(value.deletedAt))
}

export function isRemoteState(value: unknown): value is RemoteState {
  return isObject(value) && Number.isSafeInteger(value.revision) &&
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
    isConfig(value.defaultSync) && Array.isArray(value.sync) &&
    value.sync.every(s => isObject(s) && typeof s.spaceId === 'string' &&
      ['inherit','custom','local'].some(mode => s.mode === mode) &&
      typeof s.conflict === 'boolean' && isConfig(s)) &&
    Array.isArray(value.snapshots) && value.snapshots.every(s => isObject(s) &&
      typeof s.id === 'string' && typeof s.reason === 'string' && Number.isSafeInteger(s.createdAt))
}

export function isCommandResult(value: unknown): value is CommandResult {
  return isObject(value) && value.ok === true &&
    (value.status === undefined || value.status === 'committed') &&
    (value.revision === undefined || Number.isSafeInteger(value.revision)) &&
    (value.conflicts === undefined || Number.isSafeInteger(value.conflicts))
}
