import { test } from 'node:test'
import assert from 'node:assert/strict'
import { collect } from '@yopo/bookmark-core'
import { NativeEvents, InputBusy, quietMs, importRecoveryMs } from '../src/adapters/nativeEvents.ts'
import { ownBookmarkEvents } from '../src/adapters/ownBookmarkEvents.ts'

const binding = {
  clientId: 'test',
  scope: 'local',
  active: 'work',
  bar: 'bar',
  other: 'other',
  archive: 'archive',
  store: 'store',
  fixed: ['private'],
  links: [],
  spaces: [
    { id: 'work', folder: 'work' },
    { id: 'home', folder: 'home' },
  ],
}
const folder = (id, children = []) => ({ id, title: id, children })
const link = (id, title = id) => ({ id, title, url: 'https://example.test/' + id })
const board = (items = []) => [
  folder('bar', [folder('private'), ...items]),
  folder('work'),
  folder('home'),
  folder('archive'),
]
const tick = () => new Promise((resolve) => setImmediate(resolve))
function setup(t, save = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 })
  const state = { scheduled: 0, writes: 0, record: save.nativeInput }
  const boot = () =>
    new NativeEvents({
      read: async () => ({ binding, ...save, nativeInput: state.record }),
      write: async (value) => {
        state.writes++
        state.record = structuredClone(value)
      },
      schedule: () => {
        state.scheduled++
      },
    })
  return { state, boot, advance: (ms) => t.mock.timers.tick(ms) }
}

test('Ctrl+D then edit, move or cancel is coalesced before the first capture', async (t) => {
  const { boot, state, advance } = setup(t)
  const input = boot()
  input.placed('new', 'bar') // wake the extension before its storage read has resolved
  await input.ready
  advance(quietMs - 1)
  await assert.rejects(input.begin('auto'), InputBusy)
  input.change()
  advance(quietMs - 1)
  input.placed('new', 'work', 'bar')
  input.removed('new')
  advance(quietMs - 1)
  assert.equal(state.scheduled, 0)
  advance(1)
  assert.equal(state.scheduled, 1)
  await input.begin('auto')
  await input.beforeCapture(board(), binding)
  assert.deepEqual(collect(board(), binding).changes, [])
  input.complete()
  await tick()
  assert.equal(state.record, null)
  advance(quietMs)
  assert.equal(state.scheduled, 1)
})

test('a watch signal cannot bypass the quiet period even if a sync started earlier', async (t) => {
  const { boot, state, advance } = setup(t)
  const input = boot()
  await input.begin('auto')
  input.placed('x', 'bar')
  await assert.rejects(input.beforeCapture(board([link('x')]), binding), InputBusy)
  await assert.rejects(input.begin('auto'), InputBusy)
  input.change()
  const waiting = input.begin('command') // switch waits, leaving the binding in the original space
  await tick()
  advance(quietMs)
  await waiting
  const finalTree = board([link('x', 'final title')])
  await input.beforeCapture(finalTree, binding)
  assert.equal(collect(finalTree, binding).changes[0].after.title, 'final title')
  input.complete()
  assert.equal(state.scheduled, 1)
})

test('a continued user edit prevents queued switch; explicit sync can accept the current state', async (t) => {
  const { boot, advance } = setup(t)
  const input = boot()
  await input.ready
  input.placed('x', 'bar')
  const switching = input.begin('command')
  await tick()
  advance(quietMs - 1)
  input.change()
  advance(1)
  await assert.rejects(switching, InputBusy)
  await input.begin('sync')
  await input.beforeCapture(board([link('x')]), binding)
  input.complete()
  await input.begin('command')
})

test('imports block all writes until the end, including after worker restart', async (t) => {
  const { boot, state, advance } = setup(t)
  const input = boot()
  await input.ready
  input.importBegan()
  for (let n = 0; n < 1000; n++) input.placed(String(n), 'bar')
  await tick()
  assert.equal(state.record.importing, true)
  assert(state.writes < 4)
  for (const command of ['auto', 'command', 'confirm', 'sync'])
    await assert.rejects(input.begin(command), /导入/)
  const again = boot()
  await again.ready
  advance(quietMs * 2)
  await assert.rejects(again.begin('auto'), /导入/)
  again.importEnded()
  await assert.rejects(again.begin('auto'), InputBusy)
  advance(quietMs)
  await again.begin('auto')
  await again.beforeCapture(board(), binding)
  again.complete()
  await tick()
  assert.equal(state.record, null)
})

test('lost import end never silently publishes a partial tree and can be acknowledged after quiet', async (t) => {
  const { boot, advance } = setup(t)
  const input = boot()
  await input.ready
  input.importBegan()
  advance(importRecoveryMs - 1)
  input.change()
  advance(quietMs)
  await assert.rejects(input.begin('sync'), InputBusy)
  advance(importRecoveryMs)
  assert.match(input.importNotice, /核对/)
  for (const mode of ['auto', 'command', 'confirm']) await assert.rejects(input.begin(mode), InputBusy)
  await input.begin('sync')
  await input.beforeCapture(board(), binding)
  input.complete()
  assert.equal(input.importNotice, undefined)
})

test('a quick move out of a new nested private folder cannot be uploaded on worker restart', async (t) => {
  const { boot, state, advance } = setup(t)
  const input = boot()
  await input.ready
  input.placed('nested', 'private')
  input.placed('just-created', 'nested')
  input.placed('just-created', 'bar', 'nested')
  await tick()
  assert(!JSON.stringify(state.record).includes('https://'))
  assert.deepEqual(new Set(state.record.protectedIds), new Set(['nested', 'just-created']))
  const again = boot()
  await again.ready
  advance(quietMs)
  await again.begin('sync')
  const moved = board([link('just-created')])
  await assert.rejects(again.beforeCapture(moved, binding), /未上传/)
  await again.beforeCapture(moved, { ...binding, links: [{ native: 'just-created' }] })
  again.sourceChanged({ binding: { newValue: { ...binding, links: [{ native: 'just-created' }] } } })
  again.complete()
  await tick()
  assert(!state.record?.protectedIds?.includes('just-created'))
})

test('unconfirmed misfiles may stay put but not become newly managed bookmarks', async (t) => {
  const { boot } = setup(t)
  const input = boot()
  await input.ready
  for (const root of ['work', 'store', 'archive']) {
    const id = 'child-' + root
    input.placed(id, root)
    await input.begin('sync')
    await input.beforeCapture([folder(root, [link(id)])], binding)
    input.placed(id, 'home', root)
    await input.begin('confirm')
    await assert.rejects(input.beforeCapture([folder('home', [link(id)])], binding), /未上传/)
    input.removed(id)
  }
})

test('own writes ignore only a matching event and do not journal 750 native moves', async (t) => {
  const { boot, state, advance } = setup(t)
  const input = boot()
  await input.ready
  const tracked = ownBookmarkEvents(
    {
      async move(id, dest) {
        tracked.moved(id, { ...dest, oldParentId: 'bar' })
      },
      async update(id, fields) {
        tracked.changed(id, fields)
      },
      async create(fields) {
        tracked.created('ours', fields)
        return { id: 'ours' }
      },
    },
    input,
  )
  await input.begin('command')
  for (let n = 0; n < 750; n++) await tracked.api.move(String(n), { parentId: 'work', index: 0 })
  await tracked.api.update('edited', { title: 'changed' })
  await tracked.api.create({ title: 'new', parentId: 'bar' })
  await input.beforeCapture(board(), binding)
  advance(quietMs)
  assert.equal(state.scheduled, 0)
  assert.equal(state.writes, 0)
  tracked.moved('1', { parentId: 'bar', oldParentId: 'private' })
  await assert.rejects(input.beforeCapture(board(), binding), InputBusy)
  await input.begin('sync')
  await assert.rejects(input.beforeCapture(board([link('1')]), binding), /未上传/)
})

test('browser notifications after promise resolution and concurrent creates stay distinct', async (t) => {
  const { boot, state, advance } = setup(t)
  const input = boot()
  await input.ready
  const tracked = ownBookmarkEvents(
    {
      async move() {},
      async update() {},
      async create(fields) {
        if (fields.title === 'race') tracked.created('user', { parentId: 'private' })
        return { id: fields.title }
      },
    },
    input,
  )
  await tracked.api.move('a', { parentId: 'bar' })
  await tracked.api.update('b', { title: 'new' })
  await tracked.api.create({ parentId: 'bar', title: 'other' })
  tracked.created('other', { parentId: 'bar' })
  tracked.moved('a', { parentId: 'bar', oldParentId: 'home', index: 3 })
  tracked.changed('b', { title: 'new' })
  advance(quietMs)
  assert.equal(state.writes, 0)
  await tracked.api.create({ parentId: 'bar', title: 'race' })
  tracked.created('race', { parentId: 'bar' })
  advance(quietMs)
  assert.equal(state.scheduled, 1)
  assert.deepEqual(state.record.protectedIds, ['user'])
})

test('only witnessed, newly created bookmarks may correct a default internal location within one burst', async (t) => {
  const { boot, advance } = setup(t)
  const input = boot()
  await input.ready
  for (const firstParent of ['store', 'work']) {
    const id = 'bookmark-' + firstParent
    input.created(id, firstParent)
    advance(250)
    input.placed(id, 'bar', firstParent)
    advance(quietMs)
    await input.begin('auto')
    await input.beforeCapture(board([link(id)]), binding)
    input.complete()
    input.placed('old', 'bar', firstParent)
    await input.begin('sync')
    await assert.rejects(input.beforeCapture(board([link('old')]), binding), /未上传/)
    input.removed('old')
  }
  input.created('late', 'store')
  advance(quietMs + 1)
  input.placed('late', 'bar', 'store')
  await input.begin('sync')
  await assert.rejects(input.beforeCapture(board([link('late')]), binding), /未上传/)
})

test('private folders and archive take precedence over a recent create event', async (t) => {
  const { boot } = setup(t)
  const input = boot()
  await input.ready
  for (const firstParent of ['private', 'archive']) {
    input.created('fresh-' + firstParent, firstParent)
    input.placed('fresh-' + firstParent, 'bar', firstParent)
    input.created('pass-' + firstParent, 'store')
    input.placed('pass-' + firstParent, firstParent, 'store')
    input.placed('pass-' + firstParent, 'bar', firstParent)
    await input.begin('sync')
    for (const id of ['fresh-' + firstParent, 'pass-' + firstParent]) {
      await assert.rejects(input.beforeCapture(board([link(id)]), binding), /未上传/)
    }
  }
})

test('a lost import completion does not schedule repeated wakeups after the recovery interval', async (t) => {
  const { boot, state, advance } = setup(t)
  const input = boot()
  await input.ready
  input.importBegan()
  advance(importRecoveryMs)
  assert.equal(state.scheduled, 1)
  for (let i = 0; i < 5; i++) {
    await assert.rejects(input.begin('auto'), InputBusy)
    advance(importRecoveryMs)
  }
  const restored = boot()
  await restored.ready
  advance(importRecoveryMs)
  assert.equal(state.scheduled, 1)
  await assert.rejects(restored.begin('command'), /导入/)
  await restored.begin('sync')
  restored.complete()
})
