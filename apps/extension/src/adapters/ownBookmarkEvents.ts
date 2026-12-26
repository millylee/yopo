import type { BookmarksApi, NativeFields } from '@yopo/bookmark-core'
import type { NativeEvents } from './nativeEvents.ts'

type Destination = { parentId: string; index?: number }
type Created = { id: string; parentId?: string }

// Bookmarks events may arrive before OR after an API promise resolves. Consume
// exactly one matching event. Never mute user changes for an entire switch.
export function ownBookmarkEvents(api: BookmarksApi, input: NativeEvents) {
  const moves = new Map<string, Destination>()
  const edits = new Map<string, NativeFields>()
  const creates = new Set<string>()
  let creating: Created[] | undefined
  let cleanup: ReturnType<typeof setTimeout> | undefined
  function expire() {
    if (cleanup) return
    cleanup = setTimeout(() => {
      cleanup = undefined
      moves.clear()
      edits.clear()
      creates.clear()
    }, 3000)
  }

  const tracked: BookmarksApi = {
    ...api,
    async move(id, destination) {
      moves.set(id, destination)
      try {
        const result = await api.move(id, destination)
        if (moves.has(id)) expire()
        return result
      } catch (error) {
        moves.delete(id)
        throw error
      }
    },
    async update(id, fields) {
      edits.set(id, fields)
      try {
        const result = await api.update(id, fields)
        if (edits.has(id)) expire()
        return result
      } catch (error) {
        edits.delete(id)
        throw error
      }
    },
    async create(fields) {
      // Yopo serializes create operations. A simultaneous browser create
      // receives its own ID, even if the title and destination are identical.
      const pending = (creating = [] as Created[])
      let createdId: string | undefined
      try {
        const result = await api.create(fields)
        createdId = result.id
        if (!pending.some((n) => n.id === createdId)) {
          creates.add(createdId)
          expire()
        }
        return result
      } finally {
        creating = undefined
        for (const n of pending) if (n.id !== createdId) input.created(n.id, n.parentId)
      }
    },
  }
  return {
    api: tracked,
    created(id: string, node: { parentId?: string }) {
      if (creates.delete(id)) return
      if (creating) creating.push({ id, parentId: node.parentId })
      else input.created(id, node.parentId)
    },
    moved(id: string, info: Destination & { oldParentId: string }) {
      const expected = moves.get(id)
      if (
        expected &&
        expected.parentId === info.parentId &&
        (expected.index === undefined || expected.index === info.index)
      ) {
        moves.delete(id)
        return
      }
      input.placed(id, info.parentId, info.oldParentId)
    },
    changed(id: string, info: Partial<NativeFields>) {
      const expected = edits.get(id)
      if (
        expected &&
        (info.title === undefined || expected.title === info.title) &&
        (info.url === undefined || expected.url === info.url)
      ) {
        edits.delete(id)
        return
      }
      input.change()
    },
  }
}
