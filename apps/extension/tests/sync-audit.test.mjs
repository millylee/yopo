import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { auditSync, auditLive } from '../src/adapters/syncAudit.ts'

const folder = (id, children = [], title = id) => ({ id, title, children, syncing: false })
const link = (id, title = id) => ({ id, title, url: 'https://private.invalid/', syncing: false })
function entry(id, space, parent, title = id, type = 'bookmark') {
  const url = type === 'folder' ? '' : 'https://private.invalid/'
  return [id, space, parent, type, createHash('sha256').update(JSON.stringify([title, url])).digest('hex')]
}
const pair = (native, id, spaceId = 'work', parentId = null) => ({ native, node: { id, spaceId, parentId } })
function fixture() {
  const children = [
    folder('pinned', [link('private')]), folder('folder', [link('known')], 'Renamed'),
    link('added'), link('from-archive'), folder('public', [link('shared')]),
  ]
  const bar = { ...folder('bar', children), folderType: 'bookmarks-bar' }
  const store = folder('store', [folder('archive', [link('archived')]), folder('work'), folder('home', [link('inactive')])])
  const other = { ...folder('other', [store]), folderType: 'other' }
  const tree = [folder('root', [bar, other])]
  const binding = { clientId: 'test', bar: 'bar', other: 'other', active: 'work', archive: 'archive',
    scope: 'local', store: 'store', fixed: ['pinned'], spaces: ['home', 'work'].map(id => ({ id, folder: id })),
    links: [pair('folder', 'f'), pair('known', 'a', 'work', 'f'), pair('public', 's', 'public'),
      pair('shared', 'c', 'public', 's'), pair('gone', 'b'), pair('inactive', 'off', 'home')] }
  const state = { binding, paused: true, privateIndex: {
    clientId: binding.clientId, bar: 'bar', archive: 'archive', ids: ['pinned', 'private', 'from-archive'],
  } }
  const entries = [
    entry('a', 'work', 'f', 'known'), entry('f', 'work', null, 'Original', 'folder'),
    entry('b', 'work', null, 'added'), entry('s', 'public', null, 'public', 'folder'), entry('c', 'public', 's', 'shared'),
  ]
  const pages = [
    { ok: true, public: true, revision: 6, entries: entries.slice(0, 2), nextOffset: 2 },
    { ok: true, public: true, revision: 6, entries: entries.slice(2), nextOffset: null, publicBase: { kind: 'local' },
      activeBase: { kind: 'webdav', count: 3, localOnly: 1, remoteOnly: 2, changed: 0, at: 123 } },
  ]
  const sent = []
  const run = () => auditSync(async () => structuredClone(state), async () => structuredClone(tree), async request => {
    sent.push(request)
    return pages[request.offset ? 1 : 0]
  })
  return { tree, state, sent, pages, run }
}

test('paused audit uses the live tree, protects private items, separates shared and never sends bookmark data', async () => {
  const { tree, state, sent, run } = fixture()
  const original = structuredClone({ tree, state })
  const report = await run()
  assert.deepEqual({ tree, state }, original)
  assert.equal(report.paused, true)
  assert.deepEqual(report.personal, {
    local: 2, browser: { count: 2, browserOnly: 1, localOnly: 1, changed: 1 },
    remote: { kind: 'webdav', diff: { at: 123, count: 3, localOnly: 1, remoteOnly: 2, changed: 0 } },
  })
  assert.deepEqual(report.shared, {
    local: 1, browser: { count: 1, browserOnly: 0, localOnly: 0, changed: 0 }, remote: { kind: 'local' },
  })
  assert.deepEqual(sent, [
    { action: 'syncAudit', wake: false, offset: 0, revision: undefined, spaceId: 'work' },
    { action: 'syncAudit', wake: false, offset: 2, revision: 6, spaceId: 'work' },
  ])
  assert.doesNotMatch(JSON.stringify(report), /private|Renamed|known|https:/)
})

test('a dual binding counts both stores once and never interprets a hidden account as deletions', async () => {
  const { tree, state, run } = fixture()
  const peer = { ...state.binding, scope: 'account', bar: 'peer-bar', other: 'peer-other',
    store: 'peer-store', archive: 'peer-archive', fixed: [], links: [pair('peer-link','b')],
    spaces: ['home', 'work'].map(id => ({ id, folder: 'peer-' + id })) }
  state.binding.peer = peer
  state.binding.links = state.binding.links.filter(l => l.node.id !== 'b')
  const account = n => ({ ...n, syncing: true, ...(n.children && { children: n.children.map(account) }) })
  tree[0].children.push(
    account({ ...folder('peer-bar', [link('peer-link','added')]), folderType:'bookmarks-bar' }),
    account({ ...folder('peer-other',[folder('peer-store', ['peer-home','peer-work','peer-archive'].map(id=>folder(id)))]), folderType:'other' }),
  )
  assert.deepEqual((await run()).personal.browser,{count:3,browserOnly:1,localOnly:0,changed:1})
  tree[0].children.splice(2)
  const absent = await run()
  assert.equal(absent.unavailable, 'source')
  assert.equal(absent.personal.browser, undefined)
  state.binding.accountOffline = true
  const offline = await run()
  assert.equal(offline.unavailable, 'offline')
  assert.equal(offline.shared.browser, undefined)
  assert.equal(offline.personal.local, 2)
})

test('reject mixed revisions, changed native trees, incorrect pagination and missing responses', async () => {
  for (const fields of [{ revision: 9 },{ nextOffset: 2 }, { ok:false }, { public:false }]) {
    const { run, pages } = fixture()
    Object.assign(pages[1], fields)
    await assert.rejects(run())
  }
  const { tree, state, pages } = fixture()
  await assert.rejects(auditSync(async () => state, async () => structuredClone(tree), async request => {
    if (!request.offset) tree[0].children[0].children.push(link('new'))
    return pages[request.offset ? 1 : 0]
  }))
})

test('only explicit live comparison consumes a ticket and cannot substitute the last checkpoint', async () => {
  const { run, pages, sent } = fixture()
  const ticket = 'f03bb257-3a2a-4e88-a983-0e9e11d9dd7e'
  pages[1].auditTicket = ticket
  const report = await run()
  assert.ok(sent.every(request => request.action === 'syncAudit'))
  const live = await auditLive(report, async request => {
    assert.deepEqual(request, { action: 'syncAuditLive', ticket, confirmed: true, wake: false })
    return { ok: true, revision: 6,
      activeLive: { kind: 'webdav', count: 4, at: 124, localOnly: 1, remoteOnly: 3, changed: 1 } }
  })
  assert.equal(live.personal.count, 4)
  assert.equal(live.personal.remoteOnly, 3)
  assert.equal(report.personal.remote.diff.count, 3)
  assert.equal((await auditLive(report, async () => ({ok:true,revision:6}))).personal, undefined)
  assert.equal((await auditLive(report, async () => ({ok:true,revision:7}))).error, 'retry')
  assert.equal((await auditLive(report, async () => ({ok:false,reason:'cooldown'}))).error, 'cooldown')
  for (const extra of [{ticket: undefined}, {cloudPaused: true}]) {
    await auditLive({ ...report, ...extra }, () => assert.fail('must not contact provider'))
  }
})
