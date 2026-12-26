import test from 'node:test'
import assert from 'node:assert/strict'
import { buildIndex, parseRoute, visibleGroups } from '../src/library.ts'
import { batchRows, changeSelection, matchingRows, movePreview, selection } from '../src/batch.ts'

const node = (id, fields = {}) => ({
  id, type: 'bookmark', title: id, url: 'https://example.org/' + id, deletedAt: null,
  spaceId: 'work', parentId: null, sort: 1, ...fields,
})
const folder = (id, fields) => node(id, { type: 'folder', url: '', ...fields })
const data = {
  revision: 42,
  transferVersion: 1,
  spaces: [{ id: 'work', name: '工作' }, { id: 'home', name: '家庭' }, { id: 'public', name: '公共空间' }],
  nodes: [
    node('z', { sort: 2 }),
    node('child', { parentId: 'sub' }),
    node('shared', { spaceId: 'public' }),
    folder('parent'),
    node('retired', { parentId: 'parent', deletedAt: 123 }),
    node('second', { parentId: 'parent', sort: 3 }),
    folder('sub', { parentId: 'parent' }),
    node('family', { spaceId: 'home' }),
  ],
  defaultSync: { kind: 'local' }, sync: [],
}
const index = buildIndex(data)
const work = parseRoute('#space/work', index)
const rows = batchRows(index, work)
const selected = (...ids) => selection(rows, new Set(ids))

test('ordinary homepage shows public separately without duplicating counts or descendants', () => {
  assert.deepEqual(index.personal.map(s => s.id), ['work', 'home'])
  assert.equal(index.count, 5)
  assert.equal(index.counts.get('work'), 3)
  assert.equal(index.counts.get('public'), 1)
  assert.deepEqual(index.branch('work').map(n => n.id), ['parent', 'z'])
  assert.deepEqual(visibleGroups(index, work, '').map(g => g.space.id), ['public', 'work'])
  assert.deepEqual(visibleGroups(index, parseRoute('#space/home', index), '').map(g => g.space.id), ['public', 'home'])
  assert.deepEqual(visibleGroups(index, parseRoute('#space/public', index), '').flatMap(g => g.rows.map(n => n.id)), ['shared'])
  assert.deepEqual(visibleGroups(index, parseRoute('#all', index), '').map(g => g.space.id), ['public', 'work', 'home'])
  const inner = parseRoute('#space/work/parent', index)
  assert.deepEqual(visibleGroups(index, inner, '').flatMap(g => g.rows.map(n => n.id)), ['sub', 'second'])
  assert.deepEqual(visibleGroups(index, parseRoute('#all', index), 'shared')[0].rows.map(n => n.id), ['shared'])
  assert.deepEqual(visibleGroups(index, parseRoute('#trash', index), '')[0].rows.map(n => n.id), ['retired'])
})

test('legacy daemons and pre-existing public IDs do not enable automatic exposure or transfers', () => {
  for (const legacy of [
    { ...data, publicConflict: true },
    { ...data, transferVersion: undefined },
    { ...data, spaces: data.spaces.filter(s => s.id !== 'public') },
  ]) {
    const old = buildIndex(legacy)
    assert.equal(old.publicSpace, undefined)
    assert.equal(old.canTransfer, false)
    assert.deepEqual(visibleGroups(old, work, '').flatMap(g => g.rows.map(n => n.id)), ['parent', 'z'])
    assert.throws(() => movePreview(legacy, ['z'], 'home'), /版本/)
  }
})

test('select-all uses the physical tree order and collapses overlapping selected children', () => {
  assert.deepEqual(rows.map(({ node, depth }) => [node.id, depth]),
    [['parent', 0], ['sub', 1], ['child', 2], ['second', 1], ['z', 0]])
  const all = selection(rows, changeSelection(selected('child'), rows, 'select'))
  assert.deepEqual([...all.roots], ['parent', 'z'])
  assert.equal(all.included.size, 5)
  assert.equal(selection(rows, changeSelection(all, rows, 'invert')).included.size, 0)
  assert.deepEqual(batchRows(index, parseRoute('#space/work/sub', index)).map(r => r.node.id), ['child'])
})

test('inverting a partial selection keeps deselected leaves out, including in search', () => {
  const child = matchingRows(rows, '  ORG/ChiLd ')
  const first = selection(rows, changeSelection(selected('z'), child, 'select'))
  assert.deepEqual([...first.roots], ['child', 'z'])
  assert.deepEqual([...first.partial].sort(), ['parent', 'sub'])
  const inverse = selection(rows, changeSelection(first, rows, 'invert'))
  assert.deepEqual([...inverse.roots], ['second'])
  const filtered = selection(rows, changeSelection(first, child, 'invert'))
  assert.deepEqual([...filtered.roots], ['z'])
})

test('selection includes matching results beyond the first page', () => {
  const many = Array.from({ length: 240 }, (_, i) => node('result-' + i))
  const list = batchRows(buildIndex({ ...data, nodes: many }), work)
  const matches = matchingRows(list, 'result-')
  assert.equal(selection(list, changeSelection(selected(), matches, 'select')).roots.size, 240)
})

test('move preview is one revision-bound operation, maintains order and hierarchy, excludes trash', () => {
  const { command, folders, bookmarks, roots } = movePreview(data, ['z', 'child', 'parent'], 'public')
  assert.equal(command.action, 'apply')
  assert.equal(command.clientId, 'web')
  assert.equal(command.transfer, true)
  assert.equal(command.revision, data.revision)
  assert.ok(command.id)
  assert.deepEqual([roots, folders, bookmarks], [2, 2, 3])
  const after = command.changes.map(ch => ch.after)
  assert.deepEqual(after.map(n => n.id), ['parent', 'sub', 'child', 'second', 'z'])
  assert.deepEqual(after.map(n => n.parentId), [null, 'parent', 'sub', 'parent', null])
  assert.ok(after.every(n => n.spaceId === 'public'))
  assert.ok(after[0].sort > index.branch('public')[0].sort && after.at(-1).sort > after[0].sort)
  assert.equal(index.byId.get('parent').spaceId, 'work')
  assert.equal(movePreview(data, ['shared'], 'home').command.changes[0].after.spaceId, 'home')
})

test('move preview rejects missing targets, trashed nodes and exact duplicates', () => {
  const duplicate = { ...index.byId.get('z'), id: 'copy', spaceId: 'home' }
  assert.throws(() => movePreview({ ...data, nodes: [...data.nodes, duplicate] }, ['z'], 'home'), /相同|重复/)
  assert.throws(() => movePreview(data, ['z'], 'missing'), /目标/)
  assert.throws(() => movePreview(data, ['z'], 'work'), /目标/)
  assert.throws(() => movePreview(data, ['retired'], 'home'))
})
