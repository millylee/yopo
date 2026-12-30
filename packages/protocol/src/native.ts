import type { BuildInfo, DesktopUpdate, BoundSpace, Space, NodeRecord, Change } from './library.ts'
import type { NavigationOffline, NavigationCapture, NavigationOfflineResult, NavigationResult } from './navigation.ts'

// The browser adapter translates browser-specific flags and root names only.
// Missing Chromium metadata must never imply that a folder is local.
export type Scope = 'local' | 'account' | 'firefox'

export interface NativeNode {
  id: string
  title: string
  url?: string
  parentId?: string
  children?: NativeNode[]
  folderType?: string
  source?: 'chromium' | 'firefox'
  syncing?: boolean
  unmodifiable?: string
}

export interface Link {
  native: string
  node: NodeRecord
}

export interface InitialBinding {
  clientId: string
  scope?: Scope  // absent on pre-scope Chromium installs
  bar: string
  other: string
  active: string
  fixed: string[]
  spaces: Space[]
}

export interface Binding extends InitialBinding {
  store: string
  archive: string
  spaces: BoundSpace[]
  links: Link[]
  /** A dual binding always has a local primary and one account peer. */
  peer?: Binding
  accountOffline?: boolean
}

export interface ApplyRequest {
  action: 'apply'
  id: string
  clientId: string
  changes: Change[]
  wake?: boolean
  /** A transfer is an atomic, revision-checked batch. Ordinary capture never sets this. */
  transfer?: true
  revision?: number
}

export interface BackupRequest {
  action: 'backup'
  reason: 'initial' | 'switch'
  id: string
  clientId: string
  wake: boolean
  backup: { before: NativeNode[]; binding: InitialBinding | Binding }
}

// Only local root IDs are sent to the host. The old snapshot stays on disk.
export interface BindingLookup {
  action: 'lookupBinding'
  bar: string
  other: string
  store: string
  folders: string[]
}

export interface BindingProof {
  ok: true
  at: number
  clientId: string
  active: string
  archive: string
  fixed: string[]
  spaces: [string, string][]
  links: [string, string][]
  beforeDigest: string
  recordsDigest: string
}

export type NativeRequest =
  | { action: 'syncAudit'; spaceId: string; offset: number; revision?: number; wake: false }
  | { action: 'syncAuditLive'; ticket: string; confirmed: true; wake: false }
  | BindingLookup
  | NavigationOffline
  | NavigationCapture
  | { action: 'hostInfo'; wake?: false }
  | { action: 'checkDesktopUpdate'; wake: false }
  | { action: 'open' }
  | { action: 'state'; offset: number; wake: boolean }
  | { action: 'watch'; revision: number; wake: boolean }
  | BackupRequest
  | ApplyRequest

export interface HostInfo extends BuildInfo {
  ok: true
  hostVersion: string
  protocolVersion?: number
}

export interface RemoteState extends BuildInfo {
  navigationVersion?: number
  navigationRevision?: number
  protocolVersion?: number
  daemonVersion?: string
  transferVersion?: number
  publicConflict?: boolean
  spaces: Space[]
  revision: number
  nodes: NodeRecord[]
  nextOffset?: number | null
  url?: string
}

export type NativeResponse =
  | BindingProof
  | NavigationOfflineResult
  | NavigationResult
  | { ok: false; error: string }
  | HostInfo
  | DesktopUpdate
  | { ok: true; url: string }
  | { ok: true; status: 'committed' | 'queued'; revision?: number }
  | ({ ok: true } & RemoteState)
  | { ok: true; revision?: number }
