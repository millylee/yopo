import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildRows, FIXED, findRows, selectBatch, selectionInfo, toggleSelection } from '../src/entrypoints/manage/tree.ts'

function row(id, parentId = null, type = 'bookmark', selectable = true) {
  return { id, title: id, parentId, type, spaceId: null, url: '', selectable }
}
const items = [
  row('dev', null, 'folder'),
  row('docs','dev'),
  row('nested','dev','folder'),
  row('example','nested'),
  row('private',null,'folder',false),
  row('sensitive','private', 'bookmark',false),
  row('available','private'),
  row('last'),
]
const rows = buildRows(items, FIXED)
const search = query => findRows(rows,query,new Set(['dev']))

test('batch selection preserves protected folder structure and skips covered descendants', () => {
  const ids = selectBatch(rows,new Set(),search('').matched,false)
  assert.deepEqual([...ids],['dev','last'])
  const info = selectionInfo(rows,ids)
  assert.equal(info.bookmarks,3)
  assert.equal(info.folders,2)
  assert.deepEqual([...info.covered],[1,2,3])
  assert.equal(selectBatch(rows,ids,search('').matched,true).size,0)
  assert.deepEqual([...selectBatch(rows,new Set(),search('available').matched,false)],['available'])
})

test('search shows the path but only selects the requested child, then selects its parent once', () => {
  const result = search('example')
  assert.deepEqual(result.display.map(r=>r.item.id),['dev','nested','example'])
  const selected = selectBatch(rows,new Set(),result.matched,false)
  assert.deepEqual([...selected],['example'])
  assert.deepEqual([...selectionInfo(rows,selected).partial],[2,0])
  assert.deepEqual([...toggleSelection(rows[0],rows,selected)],['dev'])
  assert.deepEqual([...selectBatch(rows,selected,search('').matched,true)],['docs','last'])
})
