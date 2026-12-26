import type { BookmarksApi, NativeNode } from '@yopo/bookmark-core'

// The platform's serialized tree is not the same as WXT's Chromium API types.
type RawNode = Omit<NativeNode, 'source' | 'children'> & {
  type?: string
  index?: number
  children?: RawNode[]
}
type BookmarkPort = Omit<BookmarksApi,'getTree'|'get'> & {
  getTree(): Promise<RawNode[]>
  get?(ids: [string, ...string[]]): Promise<RawNode[]>
}

// Firefox Places GUIDs are stable across locales. Do not infer a folder role
// from the title of a user-created folder or from an array index.
export function firefoxTree(tree: RawNode[]): NativeNode[] {
  function visit(item: RawNode, depth: number): NativeNode {
    const { id, title, url, parentId, type, children } = item
    const node: NativeNode = { id, title: title ?? '', source: 'firefox' }
    if (parentId !== undefined) node.parentId = parentId
    if (item.unmodifiable) node.unmodifiable = item.unmodifiable
    if (type === 'separator') node.unmodifiable = 'separator'
    if (url !== undefined) node.url = url
    if (children) {
      node.children = children.map(c => visit(c, depth + 1))
      if (depth === 1 && id === 'toolbar_____') node.folderType = 'bookmarks-bar'
      if (depth === 1 && id === 'unfiled_____') node.folderType = 'other'
    }
    return node
  }
  return tree.map(root => visit(root, 0))
}

export function bookmarkAdapter(api: BookmarkPort, target: 'firefox'|'chromium'): BookmarksApi {
  return {
    async getTree() {
      const tree = await api.getTree()
      // Existing snapshots include Chromium's optional fields. Keep them intact.
      return target === 'firefox' ? firefoxTree(tree) : tree
    },
    get: api.get && (async ids => {
      const nodes = await api.get!(ids)
      if (target !== 'firefox') return nodes
      return nodes.map(node => ({
        ...node, title: node.title ?? '', source: 'firefox' as const,
        unmodifiable: node.type === 'separator' ? 'separator' : node.unmodifiable,
      }))
    }),
    create: fields => api.create(fields),
    update: (id,fields) => api.update(id,fields),
    move: (id,destination) => api.move(id,destination),
  }
}
