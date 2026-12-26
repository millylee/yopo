import type { ManagerItem } from '@yopo/protocol'

// '$' is outside the space ID alphabet. A user space named "fixed" is ordinary.
export const FIXED = '$fixed'

export interface Row {
  item: ManagerItem
  index: number
  parent?: Row
  depth: number
  end: number
  movable: boolean
}

/** The background supplies a depth-first list, already in native order. Each
 * subtree is the contiguous range [row.index, row.end). No URL deduplication. */
export function buildRows(items: ManagerItem[], source: string) {
  const rows: Row[] = []
  const stack: Row[] = []
  for (const item of items) {
    if ((item.spaceId ?? FIXED) !== source) continue
    while (stack.length && stack.at(-1)?.item.id !== item.parentId) {
      const previous = stack.pop()!
      previous.end = rows.length
    }
    const parent = stack.at(-1)
    const top = item.parentId === null
    const movable = item.selectable && (top || !!parent)
    const row: Row = {
      item, parent, index: rows.length, depth: stack.length, end: rows.length + 1, movable,
    }
    rows.push(row)
    if (item.type === 'folder') stack.push(row)
  }
  for (const row of stack) row.end = rows.length
  return rows
}

export function findRows(rows: Row[], query: string, collapsed: Set<string>) {
  const text = query.toLowerCase().trim()
  const matched = rows.map(row => !text || (row.item.title + ' ' + row.item.url).toLowerCase().includes(text))
  const visible = matched.slice()
  // Include the path to a hit without implicitly selecting its ancestors.
  for (let i = rows.length - 1; i >= 0; i--) {
    const { parent } = rows[i]!
    if (visible[i] && parent) visible[parent.index] = true
  }
  const display: Row[] = []
  for (let i = 0; i < rows.length;) {
    const row = rows[i]!
    if (visible[i]) display.push(row)
    i = !text && collapsed.has(row.item.id) ? row.end : i + 1
  }
  return { matched, display, searching: Boolean(text) }
}

export function selectionInfo(rows: Row[], selected: Set<string>) {
  const roots: Row[] = []
  const partial = new Set<number>()
  const covered = new Set<number>()
  let end = 0
  let bookmarks = 0
  for (const row of rows) {
    if (row.index < end) covered.add(row.index)
    else if (row.movable && selected.has(row.item.id)) {
      roots.push(row)
      end = row.end
    } else continue
    if (row.item.type === 'bookmark') bookmarks++
  }
  for (let i = rows.length - 1; i >= 0; i--) {
    const { parent, item } = rows[i]!
    if (parent && !covered.has(i) && (partial.has(i) || selected.has(item.id))) partial.add(parent.index)
  }
  return { roots, covered, partial, bookmarks, folders: roots.length + covered.size - bookmarks }
}

export function selectBatch(rows: Row[], selected: Set<string>, matched: boolean[], invert: boolean) {
  const { partial, covered } = selectionInfo(rows, selected)
  const next = new Set<string>()
  // A protected folder cannot be moved as a unit. Never flatten it into
  // individual links through a blanket "select all". Users may still pick a
  // child directly or find it by searching for its own title or address.
  let protectedUntil = 0
  for (let i = 0; i < rows.length;) {
    const { item, movable, end } = rows[i]!
    if (!movable && matched[i]) protectedUntil = Math.max(protectedUntil, end)
    const eligible = movable && i >= protectedUntil && matched[i] && !covered.has(i)
    // For a partially selected folder, invert the children rather than
    // selecting the entire parent and re-including the user's original picks.
    const include = eligible && !(invert && partial.has(i))
      ? !invert || !selected.has(item.id)
      : selected.has(item.id)
    if (include) next.add(item.id)
    i = include ? end : i + 1
  }
  return next
}

export function toggleSelection(row: Row, rows: Row[], selected: Set<string>) {
  const next = new Set(selected)
  if (!next.delete(row.item.id)) {
    next.add(row.item.id)
    for (let i = row.index + 1; i < row.end; i++) next.delete(rows[i]!.item.id)
  }
  return next
}
