import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hasManagementFolder, ProviderCache, syncPhase, writebackTime } from '../src/adapters/syncHealth.ts'

test('an old management folder is a recovery hint, not a binding', () => {
  const archive = { title: '本机存档', children: [] }
  const tree = (title, folderType, children) => [
    { children: [{ folderType, children: [{ title, children }] }] },
  ]
  assert.equal(hasManagementFolder(tree('Yopo', 'other', [archive])), true)
  assert.equal(hasManagementFolder(tree('Yopo · 1234', 'other', [archive])), true)
  assert.equal(hasManagementFolder(tree('Yopo', 'bookmarks-bar', [archive])), false)
  assert.equal(hasManagementFolder(tree('Yopo', 'other', [])), false)
  assert.equal(hasManagementFolder(tree('Yopo', 'other', [{ title: archive.title, url: 'https://example.org/' } ])), false)
})

test('last acknowledged write belongs to a single browser binding', () => {
  const record = { clientId: 'work-pc', at: 123 }
  assert.equal(writebackTime(record, 'work-pc'), 123)
  assert.equal(writebackTime(record, 'old'), undefined)
  assert.equal(writebackTime({ clientId: 'work-pc', at: NaN }, 'work-pc'), undefined)
  assert.equal(writebackTime(record), undefined)
})

test('remote checkpoints never override a local queue, pause or review', () => {
  const checked = { lastSync: 123, pending: 0, missing: [], health: { provider: { status: 'synced' } } }
  assert.equal(syncPhase(checked), 'checked')
  assert.equal(syncPhase({ ...checked, paused: true, pending: 1 }), 'paused')
  assert.equal(syncPhase({ ...checked, review: {} }), 'review')
  assert.equal(syncPhase({ ...checked, scopeIssue: {} }), 'review')
  assert.equal(syncPhase({ ...checked, pending: 2 }), 'pending')
  assert.equal(syncPhase({ ...checked, pending: 1, problem: 'queued' }), 'pending')
  assert.equal(syncPhase({ ...checked, problem: 'offline' }), 'failed')
  assert.equal(syncPhase({ ...checked, health: { collecting: true } }), 'collecting')
})

test('keep a bounded per-space checkpoint, never assume success for a stale or legacy daemon', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 10_000 })
  const cache = new ProviderCache()
  const sample = [
    { spaceId: 'work', kind: 'webdav', status: 'synced', lastSync: 9999, endpoint: 'PRIVATE' },
    { spaceId: 'home', kind: 's3', status: 'conflict', lastSync: null },
    { spaceId: 'public', kind: 'local', status: 'local', lastSync: null },
  ]
  const fresh = { ok: true, revision: 6, syncHealth: sample }
  cache.observe(fresh)
  assert.deepEqual(cache.active('work', 6), { kind: 'webdav', status: 'synced', lastSync: 9999 })
  assert.equal(cache.active('work', 7), undefined)
  assert.equal(cache.active('home', 6).status, 'conflict')
  assert.equal(cache.active('public', 6).status, 'local')
  t.mock.timers.tick(90_001)
  assert.equal(cache.active('work', 6), undefined)
  for (const fields of [
    { syncHealth: undefined }, { ok: false }, { protocolVersion: 2 },
    { syncHealth: [{ ...sample[0], lastSync: null }] },
    { syncHealth: [{ ...sample[0], kind: 'local' }] },
    { syncHealth: [{ ...sample[0], status: 'unknown' }] },
  ]) {
    cache.observe(fresh)
    cache.observe({ ...fresh, ...fields })
    assert.equal(cache.active('work', 6), undefined)
  }
})
