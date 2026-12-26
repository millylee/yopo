import { t } from './i18n.ts'
import { planTransfer } from '@yopo/sdk'
import type { NodeRecord, Space, WebCommand, WebState } from '@yopo/protocol'
import { matchesSearch, type Index, type Route } from './library.ts'

export interface BatchRow {
  node: NodeRecord
  depth: number
  space: Space
}

// Use the physical tree, not the composed homepage. Selecting a whole space
// must never silently include the public collection displayed above it.
export function batchRows(index: Index, { space, folder }: Route): BatchRow[] {
  const rows: BatchRow[] = []
  function visit(source: Space, parentId: string | null, depth: number) {
    for (const node of index.branch(source.id, parentId)) {
      rows.push({ node, depth, space: source })
      if (node.type === 'folder') visit(source, node.id, depth + 1)
    }
  }
  if (space) visit(space, folder?.id ?? null, 0)
  else {
    if (index.publicSpace) visit(index.publicSpace, null, 0)
    for (const source of index.personal) visit(source, null, 0)
  }
  return rows
}

export function matchingRows(rows: BatchRow[], query: string) {
  const search = query.trim().toLowerCase()
  return search ? rows.filter(({ node }) => matchesSearch(node, search)) : rows
}

// One pass down includes descendants; one pass up marks partial selections.
// Only top-level selected IDs are sent to the move planner.
export function selection(rows: BatchRow[], picked: ReadonlySet<string>) {
  const roots = new Set<string>()
  const included = new Set<string>()
  const partial = new Set<string>()
  for (const { node } of rows) {
    if (node.parentId && included.has(node.parentId)) included.add(node.id)
    else if (picked.has(node.id)) {
      roots.add(node.id)
      included.add(node.id)
    }
  }
  for (let i = rows.length - 1; i >= 0; i--) {
    const { id, parentId } = rows[i].node
    if (parentId && !included.has(parentId) && (included.has(id) || partial.has(id))) partial.add(parentId)
  }
  return { roots, included, partial }
}

export function changeSelection(
  current: ReturnType<typeof selection>,
  matches: BatchRow[],
  action: 'select' | 'invert' | 'toggle',
) {
  const next = new Set(current.roots)
  for (const { node: { id } } of matches) {
    if (action !== 'select' && current.roots.has(id)) next.delete(id)
    // When inverting a partially selected folder, invert its children only.
    // Checking the folder itself would accidentally include the old selection.
    else if (!current.included.has(id) && !(action === 'invert' && current.partial.has(id))) next.add(id)
  }
  return next
}

export function movePreview(data: WebState, ids: string[], destination: string) {
  if (data.transferVersion !== 1 || data.publicConflict || !data.spaces.some(s => s.id === 'public'))
    throw new Error(t("请先确认公共空间与本地服务版本。"))
  if (!data.spaces.some(s => s.id === destination)) throw new Error(t("请选择一个可用的目标空间。"))
  const { changes, roots, folders, bookmarks } = planTransfer(data.nodes, ids, destination)
  const command: WebCommand = {
    action: 'apply', id: crypto.randomUUID(), clientId: 'web', transfer: true, revision: data.revision, changes,
  }
  return { command, roots, folders, bookmarks }
}
