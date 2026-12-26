import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ProfileRecovery, findNode } from '../src/index.ts'

const copy = (value) => structuredClone(value)
const folder = (id, children = []) => ({ id, title: id, syncing: false, children })
const link = (id) => ({ id, title: id, syncing: false, url: 'https://example.org/' + id })
const pair = (id, parentId = null, sort = 1024) => ({
  native: id,
  node: {
    id: 'logical-' + id,
    spaceId: 'work',
    title: id,
    parentId: parentId ? 'logical-' + parentId : null,
    sort,
    deletedAt: null,
    type: id === 'folder' ? 'folder' : 'bookmark',
    url: id === 'folder' ? '' : link(id).url,
  },
})

function fixture() {
  const bookmarks = [
    folder('pin', [link('private')]),
    folder('folder', [link('child')]),
    link('a'),
    link('b'),
  ]
  const bar = { ...folder('bar', bookmarks), folderType: 'bookmarks-bar' }
  const store = folder('store', [folder('archive'), folder('work'), folder('home')])
  const other = { ...folder('other', [store]), folderType: 'other' }
  const tree = [folder('root', [bar, other])]
  const binding = {
    clientId: 'profile',
    scope: 'local',
    active: 'work',
    bar: 'bar',
    other: 'other',
    store: 'store',
    archive: 'archive',
    fixed: ['pin'],
    spaces: ['work', 'home'].map((id) => ({ id, name: id, folder: id })),
    links: [pair('folder'), pair('child', 'folder'), pair('a', null, 2048), pair('b', null, 3072)],
  }
  const db = {
    transferVersion: 1,
    revision: 7,
    spaces: binding.spaces.map(({ id, name }) => ({ id, name })),
    nodes: binding.links.map((l) => l.node),
  }
  const local = { binding, paused: true }
  function storage(local) {
    return {
      async get(keys) {
        return Object.fromEntries(
          [keys]
            .flat()
            .filter((k) => local[k] !== undefined)
            .map((k) => [k, copy(local[k])]),
        )
      },
      async set(obj) {
        Object.assign(local, copy(obj))
      },
    }
  }
  const controls = { backups: 0, creates: 0, fail: false, crash: false, date: 17 }
  const api = {
    getTree: async () => copy(tree),
    get: async (ids) => ids.map((id) => ({ id, dateAdded: controls.date })),
    create: async ({ parentId, index, title, url }) => {
      const id = 'new' + ++controls.creates
      const dir = findNode(tree, parentId)
      dir.children.splice(index, 0, { ...(url ? { url } : { children: [] }), title, id, syncing: false })
      if (controls.crash) throw Error('crash')
      return { id }
    },
  }
  const client = {
    state: async () => copy(db),
    request: async (msg) => {
      assert.equal(msg.action, 'backup')
      if (controls.fail) throw Error('backup failed')
      controls.backups++
      return { ok: true }
    },
  }
  const boot = (s = local, id = 'old') => new ProfileRecovery(api, storage(s), client, id)
  const run = (message) => boot().run(message)
  return { bar, tree, local, boot, db, controls, run }
}
const save = async (h) => (await h.run({ cmd: 'recoveryExport' })).text
const preview = (service, text) => service.run({ cmd: 'recoveryPreview', text })
const confirm = (service, token, disabled = false) =>
  service.run({ cmd: 'recoveryApply', token, confirmed: true, previousDisabled: disabled })

test('restore preview is read-only; restore fills exact missing indices and remaps native IDs', async () => {
  const h = fixture()
  const original = copy(h.tree)
  const text = await save(h)
  h.bar.children.splice(0, 2)
  h.local.missing = h.local.binding.links.slice(0, 2).map((l) => l.node)
  const before = copy(h.tree)
  const p = await preview(h, text)
  assert.deepEqual(p.counts, { folders: 2, bookmarks: 2, matched: 2, retained: 0 })
  assert.deepEqual(h.tree, before)
  assert.equal(h.controls.backups, 0)
  await assert.rejects(h.run({ cmd: 'recoveryApply', token: p.token, confirmed: false }))
  await confirm(h, p.token)
  assert.equal(h.local.binding.links[0].native, 'new3')
  assert.equal(h.local.binding.links[1].native, 'new4')
  assert.deepEqual(h.local.binding.fixed, ['new1'])
  assert.deepEqual(h.local.missing, [])
  assert.equal(h.controls.backups, 1)
  assert(h.local.paused)
  const shape = (tree) => JSON.parse(JSON.stringify(tree, (key, value) => (key === 'id' ? undefined : value)))
  assert.deepEqual(shape(original), shape(h.tree))
  await assert.rejects(confirm(h, p.token))
  assert.equal(h.controls.creates, 4)
})

test('legacy native switch backup works only in the original binding', async () => {
  const h = fixture()
  const file = JSON.parse(await save(h))
  const legacy = JSON.stringify({ action: 'backup', backup: { binding: file.binding, before: file.before } })
  h.bar.children.splice(2, 1)
  await assert.rejects(preview(h.boot({}, 'new'), legacy))
  const p = await preview(h, legacy)
  await confirm(h, p.token)
  assert.deepEqual(
    h.bar.children.map((n) => n.title),
    ['pin', 'folder', 'a', 'b'],
  )
})

test('stale preview, pending outbox, changed server state and failed backup never write bookmarks', async () => {
  const h = fixture()
  const text = await save(h)
  h.bar.children.splice(2, 1)
  const p = await preview(h, text)
  h.controls.fail = true
  await assert.rejects(confirm(h, p.token), /backup failed/)
  assert(!h.local.restoreJob)
  h.controls.fail = false
  h.db.revision++
  await assert.rejects(confirm(h, p.token), /变化/)
  h.db.revision--
  h.local.outbox = [{}]
  await assert.rejects(confirm(h, p.token), /同步/)
  h.local.outbox = []
  h.bar.children[0].title = 'edited'
  await assert.rejects(confirm(h, p.token), /变化/)
  assert.equal(h.controls.creates, 0)
})

test('a different ID for the same link or moved item is shown as a conflict, never duplicated', async () => {
  const h = fixture()
  const text = await save(h)
  h.bar.children[2].id = 'changed'
  const p = await preview(h, text)
  assert(p.conflicts.length > 0)
  await assert.rejects(confirm(h, p.token))
  assert.equal(h.controls.creates, 0)
  h.bar.children[2].id = 'a'
  h.bar.children[1].children.push(h.bar.children.splice(2, 1)[0])
  assert((await preview(h, text)).conflicts.length)
  h.local.paused = false
  await assert.rejects(save(h), /暂停/)
})

test('an interrupted create is resumed exactly once after explicit confirmation', async () => {
  const h = fixture()
  const text = await save(h)
  h.bar.children.splice(1, 1)
  const p = await preview(h, text)
  h.controls.crash = true
  await assert.rejects(confirm(h, p.token), /crash/)
  assert.equal(h.local.restoreProgress.inFlight, true)
  await assert.rejects(h.boot().run({ cmd: 'recoveryResume', confirmed: false }))
  h.controls.crash = false
  const result = await h.boot().run({ cmd: 'recoveryResume', confirmed: true })
  assert.equal(result.restored, 2)
  assert.equal(h.controls.creates, 2)
  assert.equal(h.local.restoreJob, null)
  assert.equal(h.bar.children[1].children[0].title, 'child')
})

test('same-profile extension migration checks the full board, timestamps, clean state and old ID consent', async () => {
  const h = fixture()
  const text = await save(h)
  const original = copy(h.tree)
  const local = {}
  const service = h.boot(local, 'new')
  h.controls.date = 30
  await assert.rejects(preview(service, text), /身份/)
  h.controls.date = 17
  h.bar.children[0].title = 'mismatch'
  await assert.rejects(preview(service, text), /身份/)
  h.bar.children[0].title = 'pin'
  const p = await preview(service, text)
  assert.equal(p.mode, 'migrate')
  assert.equal(p.additions.length, 0)
  await assert.rejects(confirm(service, p.token, false))
  const result = await confirm(service, p.token, true)
  assert(result.migrated && local.paused)
  assert.deepEqual(local.binding, h.local.binding)
  assert.deepEqual(h.tree, original)
  assert.equal(h.controls.creates, 0)
})

test('unsupported URLs and fabricated nodes cannot add to the managed tree', async () => {
  const h = fixture()
  const file = JSON.parse(await save(h))
  file.before[0].children.push({ id: 'ghost', title: 'ghost', url: 'javascript:alert(1)' })
  const p = await preview(h, JSON.stringify(file))
  assert(p.conflicts.length > 0)
  await assert.rejects(confirm(h, p.token))
  file.before[0].children.at(-1).url = 'https://example.org/ghost'
  await assert.rejects(preview(h, JSON.stringify(file)), /身份/)
  assert.equal(h.controls.creates, 0)
})
