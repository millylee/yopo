import test from 'node:test'
import assert from 'node:assert/strict'
import { buildIndex, parseRoute } from '../src/library.ts'
import { catalog, directories, navigationObject, rankAt, sections, showPreview } from '../src/navigationPlan.ts'

test('transfer preview names the distinct navigation object and never exposes credentials', () => {
  const webdav = { kind: 'webdav', endpoint: 'https://files.example.org/dav/Yopo/' }
  const s3 = { kind: 's3', endpoint: 'https://storage.example.org/', bucket: 'backups' }
  assert.equal(navigationObject(webdav, 'work'), 'https://files.example.org/dav/Yopo/yopo-nav-v1-work.json')
  assert.equal(navigationObject(s3, 'work'), 'https://storage.example.org/backups/yopo/v1/yopo.nav.v1.work.json')
  for (const endpoint of ['https://user:pass@host/', 'https://host/?token=1', 'not a URL']) {
    assert.equal(navigationObject({ ...webdav, endpoint }, 'home'), '')
  }
})

const spaces = ['work', 'home', 'public', 'old'].map(id => ({ id, name: id, archived: id === 'old' }))
const bookmark = (id, spaceId = 'work', parentId = null) => ({
  id, title: id, type: 'bookmark', sort: 1, spaceId, parentId, deletedAt: null,
  url: 'https://login:secret@example.org/notes',
})
const folder = (id, parentId = null) => ({ ...bookmark(id, 'work', parentId), type: 'folder', url: '' })
const nodes = [folder('design'), folder('nested', 'design'), bookmark('a', 'work', 'nested'),
  bookmark('b'), bookmark('c', 'home'), bookmark('d', 'public'), bookmark('e', 'old'),
  { ...bookmark('f'), deletedAt: 10 }]
const index = buildIndex({ spaces, transferVersion: 1, nodes, sync: [] })
const meta = {
  items: [{ id: 'a', description: 'Favorite color', cover: 'cover' }],
  pins: [{ spaceId: 'work', id: 'd', rank: 1 }, { spaceId: 'work', id: 'b', rank: 2 }],
}

function open(hash) {
  const route = parseRoute(hash, index)
  return catalog(directories(index, route), route, meta)
}

test('nested navigation includes each bookmark once and redacts credentials when searching', () => {
  const { rows } = open('#nav')
  assert.deepEqual(rows.map(r => r.node.id), ['b', 'a', 'c', 'd'])
  assert.equal(sections(rows, 'secret', false, false, 100).count, 0)
  assert.equal(sections(rows, 'login', false, false, 100).count, 0)
  const hit = sections(rows, 'ＮＯＴＥＳ color', false, false, 100)
  assert.equal(hit.count, 1)
  assert.equal(hit.result[0].group.path, 'work / design / nested')
  assert.deepEqual(open('#nav/work/design').rows.map(r => r.node.id), ['a'])
  assert.equal(parseRoute('#nav/home/nested', index).folder, undefined)
})

test('shared bookmarks only inherit the chosen space’s favorites, with separate ordering', () => {
  const { rows, order } = open('#nav/work')
  const snapshot = structuredClone(nodes)
  assert.deepEqual(sections(rows, '', true, false, 100).result[0].rows.map(r => r.node.id), ['d', 'b'])
  assert.equal(sections(open('#nav/home').rows, '', true, false, 100).count, 0)
  assert.equal(sections(open('#nav/public').rows, '', true, false, 100).count, 0)
  assert.equal(rankAt(order.get('work'), 'b', 0), 0)
  assert.equal(rankAt(order.get('work'), 'd', 1), 3)
  assert.equal(rankAt(order.get('work'), 'new', 1), 1.5)
  assert.deepEqual(nodes, snapshot)
})

test('mixed shows a saved cover unless hidden, gallery always reserves art, compact never does', () => {
  const { rows } = open('#nav')
  const covered = rows.find(row => row.node.id === 'a')
  assert.equal(showPreview('mixed', covered), true)
  assert.equal(showPreview('mixed', { ...covered, item: { ...covered.item, preview: false } }), false)
  assert.equal(showPreview('mixed', rows[0]), false)
  assert.equal(showPreview('gallery', rows[0]), true)
  assert.equal(showPreview('compact', covered), false)
})

test('navigation paginates across groups without truncating the search index', () => {
  const nodes = Array.from({length: 50000}, (_, n) => bookmark('item' + n))
  const library = buildIndex({ spaces, nodes, sync: [] })
  const route = parseRoute('#nav', library)
  const { rows } = catalog(directories(library, route), route)
  const first = sections(rows, '', false, false, 100)
  assert.equal(first.count, 50000)
  assert.equal(first.result[0].rows.length, 100)
  assert.equal(sections(rows, 'item49999', false, false, 100).count, 1)
})
