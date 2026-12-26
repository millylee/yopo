import type { Scope } from './native.ts'
import type { Space } from './library.ts'

export const PUBLIC_SPACE = 'public'

// 0.3 and older let users choose arbitrary space IDs, including "public".
export function hasPublicSpace(state: { transferVersion?: number; publicConflict?: boolean }) {
  return state.transferVersion === 1 && !state.publicConflict
}

export interface ManagerItem {
  id: string
  parentId: string | null
  spaceId: string | null // null is an unshared, existing browser pin
  type: 'folder' | 'bookmark'
  title: string
  url: string
  scope?: Scope
  selectable: boolean
  note?: string
}

export interface ManagerState {
  kind: 'manager'
  stamp: string
  spaces: Space[]
  items: ManagerItem[]
  active: string
  blocked?: string
  notice?: string
}

export interface MovePreview {
  kind: 'movePreview'
  token: string
  destination: string
  roots: number
  bookmarks: number
  folders: number
  fromFixed: number
  reused: number
}

export type ManagerRequest =
  | { cmd: 'manager' }
  | { cmd: 'planMove'; stamp: string; ids: string[]; destination: string }
  | { cmd: 'applyMove'; token: string; confirmed: true }
export type ManagerResponse = { result: ManagerState | MovePreview } | { error: string }
