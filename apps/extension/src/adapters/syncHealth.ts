import { isObject, protocolVersion, type NativeNode, type ProviderCheckpoint, type Status } from '@yopo/protocol'

// Only a hint to offer recovery. Folder names never establish ownership.
export function hasManagementFolder(tree: NativeNode[]) {
  return tree.some(root => root.children?.some(other =>
    other.folderType === 'other' && other.children?.some(folder =>
      (folder.title === 'Yopo' || folder.title.startsWith('Yopo · ')) &&
      folder.children?.some(child => child.title === '本机存档' && !!child.children))))
}

const timestamp = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v > 0 && v <= 8_640_000_000_000_000

export function writebackTime(value: unknown, clientId?: string) {
  return clientId && isObject(value) && value.clientId === clientId && timestamp(value.at)
    ? value.at : undefined
}

// A status read never starts the daemon. Reuse only the most recent successful
// state / long poll. After a worker restart, disconnect, downgrade or stale
// revision an unavailable provider is safer than a stale success indicator.
export class ProviderCache {
  private seenAt = 0
  private revision?: number
  private rows = new Map<string, ProviderCheckpoint>()

  reset() {
    this.rows.clear()
    this.revision = undefined
  }

  observe(data: unknown) {
    this.reset()
    if (!isObject(data) || data.ok !== true || typeof data.revision !== 'number' ||
        !Number.isSafeInteger(data.revision) || !Array.isArray(data.syncHealth) ||
        (data.protocolVersion !== undefined && data.protocolVersion !== protocolVersion)) return
    for (const row of data.syncHealth) {
      if (!isObject(row) || typeof row.spaceId !== 'string') continue
      const { kind, status, lastSync } = row
      if ((kind !== 'local' && kind !== 'webdav' && kind !== 's3') ||
          (status !== 'synced' && status !== 'local' && status !== 'paused' &&
           status !== 'pending' && status !== 'error' && status !== 'conflict') ||
          (status === 'local') !== (kind === 'local') ||
          (lastSync === null && status === 'synced') ||
          (lastSync !== null && !timestamp(lastSync))) continue
      this.rows.set(row.spaceId, { kind, status, lastSync })
    }
    this.revision = data.revision
    this.seenAt = Date.now()
  }

  active(space: string, revision?: number) {
    const age = Date.now() - this.seenAt
    if (revision !== this.revision || age < 0 || age > 90_000) return
    return this.rows.get(space)
  }
}

export function syncPhase(state: Status) {
  if (state.scopeIssue || state.review || state.missing.length) return 'review'
  if (state.paused) return 'paused'
  // The Host may have queued a batch durably without committing it. Keep
  // showing the outstanding receipt alongside the existing error details.
  if (state.pending) return 'pending'
  if (state.problem || state.job) return 'failed'
  if (state.health?.collecting) return 'collecting'
  return state.lastSync ? 'checked' : 'waiting'
}
