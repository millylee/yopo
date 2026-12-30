import type { BuildInfo, NodeRecord, Space } from './library.ts'
import type { ApplyRequest } from './native.ts'

export type StorageKind = 'local' | 'webdav' | 's3'
export type SyncMode = 'inherit' | 'custom' | 'local'

/** Credentials are write-only. No password or secret key is part of a state response. */
export interface SyncConfig {
  kind: StorageKind
  endpoint: string
  username: string
  bucket: string
  region: string
  lastSync: number | null
  error: string | null
  dirty: boolean
  conflict?: boolean
}

export interface SpaceSync extends SyncConfig {
  spaceId: string
  mode: SyncMode
  conflict: boolean
}

export interface SnapshotInfo {
  id: string
  createdAt: number
  reason: string
}

export interface WebState extends BuildInfo {
  daemonVersion?: string
  navigationVersion?: number
  navigationTransferVersion?: number
  navigationRevision?: number
  spacePrefsVersion?: number
  checkLinksVersion?: number
  locale?: 'zh-CN' | 'zh-TW' | 'en'
  syncPaused?: boolean
  retention?: {days: number}
  transferVersion?: number
  publicConflict?: boolean
  ok: true
  revision: number
  spaces: Space[]
  nodes: NodeRecord[]
  snapshots: SnapshotInfo[]
  sync: SpaceSync[]
  defaultSync: SyncConfig
}

export type Resolution = 'local' | 'remote'

export interface LinkCheck {
  action: 'checkLinks'
  ids: string[]
  revision: number
  confirmed: true
}

export interface LinkReport {
  ok: true
  results: { id: string; status: 'ok' | 'broken' | 'unknown' | 'skipped'; code?: number; reason?: string }[]
}

export interface RestorePreview {
  ok: true
  revision: number
  changes: { id: string; before: NodeRecord | null; after: NodeRecord }[]
  spaces: { id: string; before: string; after: string }[]
}

export interface ConflictPreview {
  ok: true
  revision: number
  tag: string
  localName: string
  remoteName: string
  items: { id: string; local: NodeRecord | null; remote: NodeRecord | null }[]
}

export interface CleanupPreview {
  ok: true
  revision: number
  token: string
  days: number
  backups: number
  operations: number
  snapshots: number
}

export interface RemoteCopyPreview {
  ok: true
  revision: number
  token: string
  exists: boolean
  canRemove: boolean
  reason: string
  location: string
  lastSync: number | null
  name: string
  bookmarks: number
  folders: number
  trashed: number
  nodes: NodeRecord[]
}

export type PreviewCommand =
  | { action: 'previewRestore'; snapshotId: string }
  | { action: 'previewConflict'; spaceId: string }
  | { action: 'previewCleanup'; days: number }
  | { action: 'previewRemoteCopy'; spaceId: string }

export type PreviewResult<C extends PreviewCommand> =
  C extends { action: 'previewRestore' } ? RestorePreview :
  C extends { action: 'previewConflict' } ? ConflictPreview :
  C extends { action: 'previewCleanup' } ? CleanupPreview :
  C extends { action: 'previewRemoteCopy' } ? RemoteCopyPreview : never

export interface Credentials {
  endpoint?: string
  username?: string
  password?: string
  bucket?: string
  region?: string
}

export type WebCommand =
  | Omit<ApplyRequest, 'wake'>
  | { action:'preferences'; locale?:WebState['locale']; syncPaused?:boolean }
  | { action:'spacePrefs'; spaceId:string; revision:number; name?:string; icon?:string; color?:string;
      archived?:boolean; confirmed?:true; order?:string[] }
  | { action: 'space'; space: Space; localOnly?: boolean }
  | { action: 'snapshot' }
  | { action: 'restore'; snapshotId: string; revision: number }
  | { action: 'cleanup'; days: number; revision: number; token: string; confirmed: true }
  | { action: 'removeRemoteCopy'; spaceId: string; revision: number; token: string; confirmed: true }
  | ({ action: 'configureDefault'; kind: StorageKind } & Credentials)
  | ({ action: 'configure'; spaceId: string; kind: StorageKind | 'inherit' } & Credentials)
  | { action: 'prepareNutstore' }
  | { action: 'syncDefault' }
  | { action: 'sync'; spaceId: string; resolve?: never }
  | { action: 'sync'; spaceId: string; resolve: 'local' | 'remote'; revision: number }
  | { action: 'sync'; spaceId: string; resolve: 'items'; tag: string; revision: number;
      nameChoice: Resolution; choices: Record<string, Resolution> }

export interface CommandResult {
  ok: true
  revision?: number
  status?: 'committed'
  conflicts?: number
}
