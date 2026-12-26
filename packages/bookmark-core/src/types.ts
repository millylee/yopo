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
  move(id: string, destination: { parentId: string }): Promise<unknown>
  update(id: string, fields: NativeFields): Promise<unknown>
  create(fields: NativeFields & { parentId: string }): Promise<{ id: string }>
}

export interface Space {
  id: string
  name: string
}

export interface BoundSpace extends Space {
  folder: string
}

export interface NodeRecord {
  id: string
  spaceId: string
  parentId: string | null
  type: 'folder' | 'bookmark'
  title: string
  url: string
  sort: number
  deletedAt: number | null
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
}

export interface Preview {
  token: string
  scope: Scope
  choices: { scope: Scope; count: number }[]
  spaces: Space[]
  total: number
  items: { id: string; title: string; allowed: boolean }[]
}

export interface BindOptions {
  token: string
  active: string
  selected: string[]
  allowAccount?: boolean
  allowFirefox?: boolean
}

export interface SyncOptions {
  wake?: boolean
  approved?: string[]
}

export interface CaptureOptions {
  approved?: string[]
  seed?: NodeRecord[]
}

export interface Change {
  before: NodeRecord | null
  after: NodeRecord
}

export type Capture =
  | { missing: NodeRecord[] }
  | { changes: Change[]; binding: Binding }

export type Step =
  | { kind: 'move'; id: string; parent: string }
  | { kind: 'create'; id: string; parent: string; fields: NativeFields }
  | { kind: 'edit'; id: string; fields: NativeFields }

export interface Plan {
  steps: Step[]
  binding: Binding
}

export interface Job extends Plan {
  before: NativeNode[]
  at: number
  type: 'switch' | 'projection'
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

export interface ApplyRequest {
  action: 'apply'
  id: string
  clientId: string
  changes: Change[]
  wake?: boolean
}

export interface BackupRequest {
  action: 'backup'
  reason: 'initial' | 'switch'
  id: string
  clientId: string
  wake: boolean
  backup: { before: NativeNode[]; binding: InitialBinding | Binding }
}

export type NativeRequest =
  | { action: 'open' }
  | { action: 'state'; offset: number; wake: boolean }
  | { action: 'watch'; revision: number; wake: boolean }
  | BackupRequest
  | ApplyRequest

export interface RemoteState {
  spaces: Space[]
  revision: number
  nodes: NodeRecord[]
  nextOffset?: number | null
  url?: string
}

export type NativeResponse =
  | { ok: false; error: string }
  | { ok: true; url: string }
  | { ok: true; status: 'committed' | 'queued'; revision?: number }
  | ({ ok: true } & RemoteState)
  | { ok: true; revision?: number }

// Keep the storage shape stable across background worker restarts and upgrades.
// The job and its progress live in separate keys to avoid rewriting the snapshot
// after every move. Both are written together when an operation is started.
export interface StorageState {
  binding?: Binding
  preview?: {
    token: string
    scope?: Scope
    spaces: Space[]
    bar: NativeNode[]
    barId: string
    otherId: string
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
  send(request: NativeRequest): Promise<unknown>
}
