import { test } from 'node:test'
import assert from 'node:assert/strict'
import { desktopStatus } from '../../../packages/ui/src/desktopVersion.ts'

const build = (version, buildChannel = 'release', buildId = 'abcdef01') => ({version, buildChannel, buildId})

test('desktop checks order versions numerically, including preview and development builds', () => {
  assert.equal(desktopStatus(build('0.9.9'), build('0.10.0')), 'available')
  assert.equal(desktopStatus(build('0.9.9', 'local'), build('0.9.1')), 'ahead')
  assert.equal(desktopStatus(build('0.9.1', 'local'), build('0.9.1')), 'local')
  assert.equal(desktopStatus(build('0.9.1', 'preview'), build('0.9.1')), 'available')
  assert.equal(desktopStatus(build('0.9.1'), build('0.9.1', 'preview')), 'stable')
})

test('desktop checks never infer recency from commit order or missing version information', () => {
  for (const channel of ['preview', 'release']) {
    const here = build('1.0.0', channel)
    assert.equal(desktopStatus(here, here), 'current')
    assert.equal(desktopStatus(here, build('1.0.0', channel, 'abcdef02')), 'different')
    assert.equal(desktopStatus({version:'1.0.0'}, here), 'unknown')
    assert.equal(desktopStatus(build('1.0.0.1'), here), 'unknown')
    assert.equal(desktopStatus(here, build('malformed')), 'unknown')
  }
})
