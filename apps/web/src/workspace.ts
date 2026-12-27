import { createContext, useContext } from 'react'
import type { NavigationMeta, NavPin, NodeRecord, SnapshotInfo, Space, WebCommand, WebState } from '@yopo/protocol'
import type { NavRow } from './navigationPlan'
import type { Index, Layout, Page, Route } from './library'
import type { useLibrary } from './useLibrary'

export type Editor =
  | { kind: 'icons'; meta: NavigationMeta }
  | { kind: 'card'; row: NavRow; pins: NavPin[]; spaceId: string; revision: number; navigationRevision: number }
  | { kind: 'space'; before?: Space }
  | { kind: 'node'; type: NodeRecord['type']; before?: NodeRecord; spaceId: string; parentId: string | null }
  | { kind: 'storage'; space?: Space }
  | { kind: 'transfer'; ids: string[] }
  | { kind: 'restore'; snapshot: SnapshotInfo }
  | { kind: 'cleanup'; days: number }
  | { kind: 'conflict' | 'remoteCopy'; space: Space }
  | { kind: 'confirm'; title: string; message: string; submit: string; command: WebCommand; success: string }

export type Menu = { node: NodeRecord; anchor: HTMLButtonElement }
export type Visit = (page: Page, spaceId?: string, folderId?: string | null) => void

type Workspace = ReturnType<typeof useLibrary> & {
  data: WebState
  index: Index
  route: Route
  layout: Layout
  setLayout(mode: Layout): void
  visit: Visit
  query: string
  setQuery(q: string): void
  globalSearch(): void
  limit: number
  more(): void
  add(type: NodeRecord['type'], destination?: string): void
  edit(editor: Editor): void
  setMenu(menu: Menu | null): void
  closeEditor(): void
}

export const WorkspaceContext = createContext<Workspace | null>(null)

export function useWorkspace(): Workspace {
  const value = useContext(WorkspaceContext)
  if (!value) throw new Error('Workspace provider missing')
  return value
}
