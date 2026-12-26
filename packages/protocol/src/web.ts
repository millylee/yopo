import type { NodeRecord, Space } from './library.ts'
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

export interface WebState {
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

export interface Credentials {
  endpoint?: string
  username?: string
  password?: string
  bucket?: string
  region?: string
}

export type WebCommand =
  | Omit<ApplyRequest, 'wake'>
  | { action: 'space'; space: Space; localOnly?: boolean }
  | { action: 'snapshot' }
  | { action: 'restore'; snapshotId: string; revision: number }
  | ({ action: 'configureDefault'; kind: StorageKind } & Credentials)
  | ({ action: 'configure'; spaceId: string; kind: StorageKind | 'inherit' } & Credentials)
  | { action: 'prepareNutstore' }
  | { action: 'syncDefault' }
  | { action: 'sync'; spaceId: string; resolve?: never }
  | { action: 'sync'; spaceId: string; resolve: 'local' | 'remote'; revision: number }

export interface CommandResult {
  ok: true
  revision?: number
  status?: 'committed'
  conflicts?: number
}
