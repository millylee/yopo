import test from 'node:test'
import assert from 'node:assert/strict'
import { iconPlan, siteTarget } from '../src/sitePlan.ts'

test('preview rejects credentials, query strings, local names, IPs and explicit ports', () => {
  for (const url of [
    'http://example.org/', 'https://example.org:443/', 'https://example.org:8080/',
    'https://example.org/path?a=b', 'https://example.org/path?', 'https://login:secret@example.org/',
    'https://private.local/', 'https://127.0.0.1', 'https://[::1]', 'file:///tmp/x',
  ]) assert.ok(siteTarget(url).reason, url)
  assert.equal(siteTarget('https://example.org/notes#section').url.href, 'https://example.org/notes')
})

test('thousand-item icon plan deduplicates hosts, drops paths and separates skip reasons', () => {
  const rows = Array.from({length: 1000}, (_, i) => ({
    node: { id: String(i), url: 'https://site' + (i % 10) + '.org/private/' + i }, item: {}
  }))
  rows[0].item.icon = 'exists'
  rows[1].node.url += '?secret=1'
  rows[2].node.url = 'https://127.0.0.1/'
  const { targets, eligible, skipped } = iconPlan(rows)
  assert.equal(eligible, 997)
  assert.equal(skipped.size, 3)
  assert.equal(targets.length, 10)
  assert.equal(targets[0].count, 100)
  assert(!JSON.stringify(targets).includes('private'))
  assert(!JSON.stringify(targets).includes('secret'))
})
