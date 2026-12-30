export interface BuildInfo {
  buildChannel?: 'local' | 'preview' | 'release'
  buildId?: string
  desktopUpdateVersion?: number
}

export interface DesktopUpdate {
  ok: true
  version: string
  buildChannel: 'preview' | 'release'
  buildId: string
}

export interface Space {
  id: string
  name: string
  color?: string
  icon?: string
  archived?: boolean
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

export interface Change {
  before: NodeRecord | null
  after: NodeRecord
}
