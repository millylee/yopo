import type {
  MovePreview,
  ApplyRequest,
  Binding,
  Change,
  InitialBinding,
  Link,
  NativeNode,
  NativeRequest,
  NodeRecord,
  Scope,
  Space,
} from '@yopo/protocol'

// Retain the original type exports for consumers of @yopo/bookmark-core.
export type {
  Space,
  BoundSpace,
  NodeRecord,
  Change,
  Scope,
  NativeNode,
  Link,
  InitialBinding,
  Binding,
  ApplyRequest,
  BackupRequest,
  NativeRequest,
  RemoteState,
  NativeResponse,
  Preview,
  BindOptions,
} from '@yopo/protocol'

export type Folder = NativeNode & { children: NativeNode[] }

export interface RootPair {
  scope: Scope
  bar: Folder
  other: Folder
}

export interface NativeFields {
  title: string
  url?: string
}

// Deliberately exclude remove/removeTree. Even remote tombstones are projected
// by moving their corresponding native subtrees into an archive.
export interface BookmarksApi {
  getTree(): Promise<NativeNode[]>
  /** A point lookup does not enumerate the children of a folder. */
  get?(ids: [string, ...string[]]): Promise<(NativeNode & { index?: number })[]>
  move(id: string, destination: { parentId: string; index?: number }): Promise<unknown>
  update(id: string, fields: NativeFields): Promise<unknown>
  create(fields: NativeFields & { parentId: string; index?: number }): Promise<{ id: string }>
}

export interface SyncOptions {
  wake?: boolean
  approved?: string[]
}

export interface CaptureOptions {
  approved?: string[]
  seed?: NodeRecord[]
  publicSeed?: boolean
}

export type Capture = { missing: NodeRecord[] } | { changes: Change[]; binding: Binding }

export type Step =
  | { kind: 'move'; id: string; parent: string; index?: 0 }
  | { kind: 'create'; id: string; parent: string; fields: NativeFields }
  | { kind: 'edit'; id: string; fields: NativeFields }

export interface Plan {
  steps: Step[]
  binding: Binding
}

export interface Job extends Plan {
  before: NativeNode[]
  at: number
  type: 'switch' | 'projection' | 'repair'
  /** The maximum unacknowledged prefix must survive worker upgrades. */
  batchSize?: number
}

export interface Progress {
  done: number
  created: Record<string, string>
}

export interface Backup {
  before: NativeNode[]
  binding: Binding
  at: number
}

export interface FixedBackup {
  clientId: string
  at: number
  nodes: NativeNode[]
}

export interface PrivateIndex {
  clientId: string
  bar: string
  archive: string
  ids: string[]
}

export interface LocalPlan {
  token: string
  old: Binding
  bar: NativeNode
  other: string
  fixed: NativeNode[]
  backupAt: number | null
  revision: number
  managedCount: number
}

export interface SourcePreview {
  scope: Scope
  bar: NativeNode[]
  barId: string
  otherId: string
}

export interface SourceSnapshot {
  clientId: string
  at: number
  local: NativeNode[]
  account: NativeNode[]
}

export interface JoinJob {
  initial: InitialBinding[]
  seedLinks?: Record<string, Binding['links']>
  old?: Binding
  oldBoard?: NativeNode[]
  before: NativeNode[]
  other: NativeNode[]
  names: string[]
  revision: number
  created: string[]
  existing?: Binding
}

export interface AttachJob {
  old: Binding
  before: NativeNode[]
  space: Space
  storeChildren: string[][]
  created: string[]
}

// Keep the storage shape stable across background worker restarts and upgrades.
// The job and its progress live in separate keys to avoid rewriting the snapshot
// after every move. Both are written together when an operation is started.
export interface TransferJob {
  repair?: boolean
  before: NativeNode[]
  binding: Binding
  plan: Plan
  request: ApplyRequest
}

// These IDs are scoped to the browser profile and never leave storage.local.
export interface MisplacedIndex {
  clientId: string
  archives: { bar: string; archive: string; ids: string[] }[]
  protectedIds: string[]
}

export interface StorageState {
  relinkPending?: {
    fingerprint: string
    reused: Link[]
    attempt?: { request: ApplyRequest; after: Binding }
  } | null
  restoreJob?: import('./recovery.ts').RecoveryPlan | null
  restorePreview?: import('./recovery.ts').RecoveryPlan | null
  restoreProgress?: { created: string[]; inFlight: boolean } | null
  restoreBackup?: { binding?: Binding; before: NativeNode[]; at: number }
  misplacedIndex?: MisplacedIndex
  nativeReviewBackup?: Backup
  transferVersion?: number
  publicConflict?: boolean
  movePreview?: {
    summary: MovePreview
    ids: string[]
    before: NativeNode[]
    binding: Binding
    revision: number
  } | null
  transferBackup?: Backup
  transferJob?: TransferJob | null
  binding?: Binding
  privateIndex?: PrivateIndex
  sourceSnapshot?: SourceSnapshot
  sourceBackup?: { binding: Binding; snapshot: SourceSnapshot }
  unifiedBackup?: { at: number; initial: InitialBinding[]; before: NativeNode[]; old?: Binding }
  joinJob?: JoinJob | null
  attachJob?: AttachJob | null
  fixedBackup?: FixedBackup
  migrationPreview?: LocalPlan | null
  migrationBackup?: LocalPlan
  migrationJob?: { created: string[] } | null
  preview?: {
    token: string
    scope?: Scope
    spaces: Space[]
    bar: NativeNode[]
    barId: string
    otherId: string
    sources?: SourcePreview[]
    protectedIds?: string[]
    folderMatches?: import('@yopo/protocol').FolderMatch[]
    joining?: Binding
    oldBoard?: NativeNode[]
    revision?: number
  } | null
  initialBackup?: { at: number; bar: NativeNode; binding: InitialBinding }
  switchBackup?: Backup
  projectionBackup?: Backup
  job?: Job | null
  progress?: Progress | null
  missing?: NodeRecord[]
  outbox?: ApplyRequest[]
  available?: Space[]
  lastSync?: number
  revision?: number
  problem?: string | null
  paused?: boolean
}

export interface StorageApi {
  get(keys: string | string[]): Promise<StorageState>
  set(values: StorageState): Promise<void>
}

export interface BridgeOptions {
  storage: StorageApi
  api: BookmarksApi
  beforeCapture?: (tree: NativeNode[], binding: Binding) => Promise<void>
  send(request: NativeRequest): Promise<unknown>
}
