import type { Scope } from './native.ts'
import type { Space } from './library.ts'

export interface FolderDifference {
  source: 'browser' | 'space'
  kind: 'added' | 'conflict' | 'order'
  path: string
  folder: boolean
}

export interface FolderMatch {
  id: string
  spaceId: string
  /** Conflict previews never authorize a merge. */
  conflict?: 'ambiguous' | 'shared' | 'unrelated' | 'order' | 'protected'
  matched: number
  browserOnly: number
  spaceOnly: number
  details: FolderDifference[]
  omitted: number
}

export interface Preview {
  token: string
  scope: Scope
  choices: { scope: Scope; count: number }[]
  spaces: Space[]
  total: number
  items: { id: string; title: string; allowed: boolean; scope?: Scope; protected?: boolean }[]
  folderMatches?: FolderMatch[]
  existingStore?: boolean
  joining?: boolean
  active?: string
}

export interface BindOptions {
  token: string
  active: string
  selected: string[]
  confirmFolderMerge?: boolean
  allowAccount?: boolean
  allowFirefox?: boolean
}

export interface ScopeIssue {
  message: string
  canMigrate: boolean
  reconnectToken?: string
  localCount: number
  fixedCount: number
}

export interface MigrationPreview {
  kind: 'localMigration'
  token: string
  localCount: number
  fixedCount: number
  restoreCount: number
  managedCount: number
  spaceCount: number
  backupAt: number | null
}

export interface NativeReview {
  kind: 'misplaced' | 'drag'
  token: string
  items: { title: string; from: string; to: string }[]
  bookmarks: number
  folders: number
  canKeep?: boolean
  canApply: boolean
  reason?: string
  destinations?: Space[]
  active?: string
}

export type ProviderCheckpoint = {
  kind: 'local' | 'webdav' | 's3'
  status: 'local' | 'paused' | 'pending' | 'conflict' | 'error' | 'synced'
  lastSync: number | null
}

// Native Host requests and the worker's internal queue never pass through the popup.
export interface Status {
  health?: {
    orphaned?: boolean
    collecting?: boolean
    lastWriteback?: number
    provider?: ProviderCheckpoint
  }
  review?: NativeReview;
  active?: string;
  scope: Scope;
  spaces?: Space[];
  newSpaces: Space[];
  count?: number;
  fixedCount?: number;
  publicCount?: number;
  publicConflict?: boolean;
  scopeIssue?: ScopeIssue;
  unified?: boolean;
  accountOffline?: boolean;
  additionalSource?: Scope;
  pending: number;
  lastSync?: number | null;
  problem?: string | null;
  paused?: boolean;
  missing: { id: string; title: string }[];
  job: { type: string; done: number; total: number } | null;
}

export interface BindRequest extends BindOptions {
  cmd: 'bind';
}

export interface QuickOptions {
  kind: 'quick'
  stamp: string
  spaces: Space[]
  active: string
  folders: { id: string; spaceId: string; path: string }[]
}

export interface QuickSave {
  cmd: 'quickSave'
  stamp: string
  title: string
  url: string
  spaceId: string
  parentId: string | null
}

export type PopupRequest =
  | { cmd: 'quickPreview' }
  | QuickSave
  | { cmd: 'resolveNative'; token: string; choice: 'apply' | 'keep'; confirmed: true; destination?: string }
  | { cmd: 'checkHost' }
  | { cmd: 'status' }
  | { cmd: 'open' }
  | { cmd: 'preview'; scope?: Scope }
  | { cmd: 'previewAdditional' }
  | { cmd: 'reconnectAccount'; token: string; confirmed: true }
  | BindRequest
  | { cmd: 'attach'; id: string }
  | { cmd: 'switch'; id: string }
  | { cmd: 'sync'; approved?: string[] }
  | { cmd: 'pause' }
  | { cmd: 'previewLocal' }
  | { cmd: 'migrateLocal'; token: string; confirmed: true }
  | { cmd: 'resume' };

export type PopupResult = Status | QuickOptions | Preview | MigrationPreview | {hostVersion: string} | Record<string, never>;
export type PopupResponse = { result: PopupResult } | { error: string };

export interface ProfileState {
  kind: 'profile'
  relinkPending?: boolean
  extensionId: string
  bound: boolean
  paused: boolean
  pending: boolean
  resume?: { done: number; total: number }
  restored?: number
  migrated?: boolean
}

export interface RecoveryPreview {
  kind: 'recovery'
  token: string
  mode: 'recover' | 'migrate' | 'relink'
  relink?: {
    at: number
    uploads: { title: string; path: string }[]
    reused?: { title: string; path: string }[]
    downloads: number
    privateNodes: number
  }
  sourceId: string
  scope: Scope
  dual: boolean
  active: string
  counts: { folders: number; bookmarks: number; matched: number; retained: number }
  additions: { title: string; path: string; folder: boolean }[]
  conflicts: string[]
}

export type RecoveryRequest =
  | {cmd: 'recoveryStatus'}
  | {cmd: 'recoveryExport'}
  | {cmd: 'recoveryPreview'; text: string}
  | {cmd: 'recoveryPreview'; discover: true}
  | {cmd: 'recoveryApply'; token: string; confirmed: true; previousDisabled?: boolean}
  | {cmd: 'recoveryResume'; confirmed: true}

export type RecoveryResult = ProfileState | RecoveryPreview | {kind:'export'; text:string}
export type RecoveryResponse = {result:RecoveryResult} | {error:string}
