import { test } from 'node:test'
import assert from 'node:assert/strict'
import { planNativeDrag } from '../src/drag.ts'
import { collect, projection } from '../src/reconcile.ts'
import { childrenOf, findNode, simulate, switchPlan } from '../src/tree.ts'
import { orderedForest } from '@yopo/sdk'

const spaces = [
  { id: 'work', name: '工作' },
  { id: 'home', name: '家庭' },
]
const folder = (id, children = []) => ({ id, title: id, children })
const link = (id, title = id) => ({ id, title, url: 'https://example.test/' + title })

function side(prefix = '', scope = 'local') {
  const native = (name) => prefix + name
  const bar = folder(native('bar'), [
    folder(native('pin'), [link(native('private'))]),
    link(native('first')),
    folder(native('public'), [link(native('shared'))]),
    folder(native('tools'), [link(native('docs')), folder(native('deep'), [link(native('leaf'))])]),
    link(native('last')),
  ])
  const home = folder(native('home'), [
    link(native('start')),
    folder(native('target'), [link(native('one')), link(native('two'))]),
    link(native('end')),
  ])
  const links = []
  function bind(n, spaceId, i, parentId = null) {
    const id = 'logical-' + n.id
    links.push({
      native: n.id,
      node: {
        id,
        spaceId,
        parentId,
        title: n.title,
        sort: (i + 1) * 1024 + (prefix ? 512 : 0),
        type: n.children ? 'folder' : 'bookmark',
        url: n.url ?? '',
        deletedAt: null,
      },
    })
    n.children?.forEach((child, j) => bind(child, spaceId, j, id))
  }
  bar.children.slice(1).forEach((item, i) => bind(item, item.id === native('public') ? 'public' : 'work', i))
  home.children.forEach((item, i) => bind(item, 'home', i))
  const binding = {
    bar: bar.id,
    active: 'work',
    scope,
    links,
    clientId: 'browser',
    fixed: [native('pin')],
    spaces: spaces.map((s) => ({ ...s, folder: native(s.id) })),
    archive: native('archive'),
  }
  return { binding, board: [bar, folder(native('work')), home, folder(native('archive'))] }
}

function fixture(dual = false) {
  const { binding, board } = side()
  if (dual) {
    const other = side('peer-', 'account')
    binding.peer = other.binding
    board.push(...other.board)
  }
  function move(id, from, to, at) {
    const origin = childrenOf(board, from)
    const i = origin.findIndex((n) => n.id === id)
    assert.notEqual(i, -1)
    const [item] = origin.splice(i, 1)
    const destination = childrenOf(board, to)
    destination.splice(at ?? destination.length, 0, item)
  }
  const before = (native) =>
    [...binding.links, ...(binding.peer?.links ?? [])].find((l) => l.native === native).node
  function preview() {
    const old = structuredClone({ board, binding })
    const plan = planNativeDrag(board, binding)
    assert.deepEqual({ board, binding }, old, 'preview must not mutate the caller')
    assert(plan)
    const nodes = new Map([...binding.links, ...(binding.peer?.links ?? [])].map((l) => [l.node.id, l.node]))
    const seen = new Set()
    for (const { before: a, after: b } of plan.changes) {
      assert(!seen.has(a.id))
      seen.add(a.id)
      assert.deepEqual(nodes.get(a.id), a)
      for (const key of ['id', 'type', 'title', 'url', 'deletedAt']) assert.equal(b[key], a[key])
      assert(Number.isSafeInteger(b.sort))
      nodes.set(b.id, b)
    }
    const remote = {
      nodes: [...nodes.values()],
      transferVersion: 1,
      spaces: [...spaces, { id: 'public', name: '公共空间' }],
    }
    assert.deepEqual(collect(board, plan.binding), { binding: plan.binding, changes: [] })
    const projectionPlan = projection(board, plan.binding, remote)
    assert.deepEqual(projectionPlan.steps, [])
    assert.deepEqual(projectionPlan.binding, plan.binding)
    assert.equal(planNativeDrag(board, plan.binding), undefined)
    return plan
  }
  return { binding, board, move, before, preview }
}

test('folder dropped into an inactive nested folder at an exact index preserves its ordered descendants', () => {
  const h = fixture()
  h.move('tools', 'bar', 'target', 1)
  const plan = h.preview()
  assert.deepEqual(plan.from, ['work'])
  assert.deepEqual(plan.to, ['home'])
  assert.deepEqual(plan.roots, ['logical-tools'])
  assert.deepEqual([plan.folders, plan.bookmarks], [2, 2])
  assert.deepEqual(plan.paths, [{ title: 'tools', from: '工作', to: '家庭 / target' }])
  assert.deepEqual(
    plan.changes.map((c) => c.after.title),
    ['tools', 'docs', 'deep', 'leaf'],
  )
  assert(plan.changes.every((c) => c.after.spaceId === 'home'))
  assert.equal(plan.changes[0].after.parentId, 'logical-target')
  for (const { before, after } of plan.changes.slice(1)) {
    assert.equal(after.parentId, before.parentId)
    assert.equal(after.sort, before.sort)
  }
})

test('multiple dragged roots follow final sibling order and keep logical and native identities', () => {
  const h = fixture()
  h.move('last', 'bar', 'home', 1)
  h.move('first', 'bar', 'home', 1)
  h.move('leaf', 'deep', 'home', 4)
  const plan = h.preview()
  assert.deepEqual(plan.roots, ['logical-first', 'logical-last', 'logical-leaf'])
  assert.equal(plan.paths[2].from, '工作 / tools / deep')
  assert.equal(plan.bookmarks, 3)
  assert.equal(plan.changes.length, 3)
  const tree = orderedForest(plan.binding.links.map((l) => l.node))
  assert.deepEqual(
    tree.spaces.get('home').map((n) => n.title),
    ['start', 'first', 'last', 'target', 'leaf', 'end'],
  )
})

test('an inactive item dragged to the toolbar goes to the active space and an existing public root stays public', () => {
  const h = fixture()
  h.move('one', 'target', 'bar', 2)
  const plan = h.preview()
  assert.equal(plan.changes[0].after.spaceId, 'work')
  assert.equal(plan.changes[0].after.parentId, null)
  assert.deepEqual(plan.paths, [{ title: 'one', from: '家庭 / target', to: '工作' }])
  assert.equal(plan.binding.links.find((l) => l.native === 'public').node.spaceId, 'public')
})

test('public folders accept children; dragging them out to the toolbar makes them active again', () => {
  const h = fixture()
  h.move('tools', 'bar', 'public', 0)
  const plan = h.preview()
  assert.equal(plan.changes[0].after.spaceId, 'public')
  assert.equal(plan.changes[0].after.parentId, 'logical-public')
  assert.equal(plan.paths[0].to, '公共空间 / public')
  h.move('tools', 'public', 'bar', 3)
  const back = planNativeDrag(h.board, plan.binding)
  assert.deepEqual(back.from, ['public'])
  assert.deepEqual(back.to, ['work'])
  assert.deepEqual(back.roots, ['logical-tools'])
  assert.equal(back.changes[0].after.parentId, null)
})

test('public top-level folder moved into a personal root leaves the always-visible set', () => {
  const h = fixture()
  h.move('public', 'bar', 'home', 0)
  const plan = h.preview()
  assert.equal(plan.bookmarks, 1)
  assert.equal(plan.folders, 1)
  assert.deepEqual(plan.from, ['public'])
  assert.deepEqual(plan.to, ['home'])
})

test('equal sort keys can be rebalanced atomically without losing position', () => {
  const h = fixture()
  h.before('two').sort = h.before('one').sort
  h.move('first', 'bar', 'target', 1)
  const plan = h.preview()
  assert.equal(plan.bookmarks, 1)
  assert.equal(plan.changes.length, 2)
  const tree = orderedForest(plan.binding.links.map((l) => l.node))
  assert.deepEqual(
    tree.children.get('logical-target').map((n) => n.title),
    ['one', 'first', 'two'],
  )
})

test('dual binding keeps account placement and preserves the order of untouched roots in both stores', () => {
  const h = fixture(true)
  h.move('peer-last', 'peer-bar', 'peer-home', 1)
  h.move('first', 'bar', 'home', 1)
  const plan = h.preview()
  assert.deepEqual(plan.roots, ['logical-first', 'logical-peer-last'])
  assert.equal(plan.changes.length, 2)
  const tree = orderedForest([...plan.binding.links, ...plan.binding.peer.links].map((l) => l.node))
  assert.deepEqual(
    tree.spaces.get('home').map((n) => n.title),
    ['start', 'peer-start', 'first', 'target', 'peer-last', 'peer-target', 'end', 'peer-end'],
  )
})

test('Firefox separators and private pins stay outside a drag plan', () => {
  const h = fixture()
  h.binding.scope = 'firefox'
  childrenOf(h.board, 'bar').unshift({ id: 'separator', title: '' })
  h.move('leaf', 'deep', 'target')
  const plan = h.preview()
  assert.deepEqual(plan.roots, ['logical-leaf'])
  assert.deepEqual(plan.binding.fixed, ['pin'])
})

test('normal reorder, edit, new entry, missing item, active storage and completed switch are not transfers', () => {
  for (const change of [
    (h) => h.move('first', 'bar', 'bar'),
    (h) => {
      findNode(h.board, 'first').title = 'changed'
    },
    (h) => h.move('shared', 'public', 'public', 0),
    (h) => h.move('last', 'bar', 'tools'),
    (h) => childrenOf(h.board, 'bar').push(link('new')),
    (h) => childrenOf(h.board, 'bar').pop(),
    (h) => childrenOf(h.board, 'work').push(link('misplaced')),
    (h) => {
      h.move('first', 'bar', 'home')
      h.move('first', 'home', 'bar', 1)
    },
    (h) => {
      const plan = switchPlan(h.board, h.binding, 'home')
      plan.steps.forEach((step) => simulate(h.board, step))
      h.binding = plan.binding
    },
  ]) {
    const h = fixture()
    change(h)
    assert.equal(planNativeDrag(h.board, h.binding), undefined)
  }
})

for (const at of [0, 2])
  test('rejects exact target duplicates regardless of insertion order ' + at, () => {
    const h = fixture()
    const source = h.before('first')
    Object.assign(h.before('one'), { title: source.title, url: source.url })
    Object.assign(findNode(h.board, 'one'), { title: source.title, url: source.url })
    h.move('first', 'bar', 'target', at)
    assert.throws(() => planNativeDrag(h.board, h.binding), /相同/)
  })

test('same link at a different path is valid; a second complete tree at the same path is blocked', () => {
  const h = fixture()
  const match = (a, b) => {
    const { title, url } = h.before(a)
    Object.assign(h.before(b), { title, url })
    Object.assign(findNode(h.board, b), url ? { title, url } : { title })
  }
  match('first', 'two')
  h.move('first', 'bar', 'home')
  h.preview()
  match('deep', 'target')
  match('leaf', 'one')
  h.move('two', 'target', 'home')
  h.before('two').parentId = null
  h.before('two').sort = 9999
  h.move('first', 'home', 'bar', 1)
  h.move('deep', 'tools', 'home')
  assert.throws(() => planNativeDrag(h.board, h.binding), /相同/)
})

test('abort when crossing native stores, the account is offline or the public ID is ambiguous', () => {
  const cross = fixture(true)
  cross.move('first', 'bar', 'peer-home')
  assert.throws(() => planNativeDrag(cross.board, cross.binding), /跨来源/)
  const offline = fixture(true)
  offline.binding.accountOffline = true
  assert.equal(planNativeDrag(offline.board.slice(0, 4), offline.binding), undefined)
  offline.move('first', 'bar', 'home')
  assert.throws(() => planNativeDrag(offline.board.slice(0, 4), offline.binding), /账户/)
  const old = fixture()
  old.binding.spaces.push({ id: 'public', folder: 'custom', name: '自定义' })
  old.board.push(folder('custom'))
  old.move('last', 'bar', 'home')
  assert.throws(() => planNativeDrag(old.board, old.binding), /冲突/)
})

test('a cross-space drag must not sweep up unrelated edits, missing nodes, private items, or split a folder', () => {
  for (const change of [
    (h) => {
      findNode(h.board, 'tools').title = 'changed'
    },
    (h) => {
      findNode(h.board, 'one').url = 'https://changed.example/'
    },
    (h) => h.move('private', 'pin', 'target'),
    (h) => h.move('first', 'bar', 'pin'),
    (h) => h.move('first', 'bar', 'archive'),
    (h) => h.move('pin', 'bar', 'home'),
    (h) => h.move('docs', 'tools', 'bar'),
    (h) => h.move('docs', 'tools', 'target'),
    (h) => h.move('one', 'target', 'tools'),
    (h) => h.move('first', 'bar', 'bar'),
    (h) => h.move('one', 'target', 'target'),
    (h) => h.move('deep', 'tools', 'tools', 0),
    (h) => childrenOf(h.board, 'target').push(link('new')),
    (h) => childrenOf(h.board, 'bar').pop(),
    (h) => childrenOf(h.board, 'work').push(link('misplaced')),
  ]) {
    const h = fixture()
    h.move('tools', 'bar', 'home')
    change(h)
    assert.throws(() => planNativeDrag(h.board, h.binding), /变化|移回/, String(change))
  }
})
