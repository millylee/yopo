import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createNativeClient, createWebClient } from '../src/index.ts'

test('incompatible replies block writes until a compatible read confirms a service upgrade', async () => {
  const calls = []
  let version = 99
  const client = createNativeClient(async (request) => {
    calls.push(request.action)
    if (request.action === 'state')
      return { ok: true, revision: 3, protocolVersion: version, spaces: [], nodes: [] }
    return { ok: true, status: 'committed' }
  })
  await assert.rejects(client.state(), /不兼容/)
  const message = { action: 'apply', id: 'offline', clientId: 'client', changes: [], wake: false }
  await assert.rejects(client.request(message), /不兼容/)
  assert.deepEqual(calls, ['state', 'state'])
  version = 1
  assert.equal((await client.request(message)).status, 'committed')
  assert.deepEqual(calls, ['state', 'state', 'state', 'apply'])
})

test('web client declares its protocol and refuses unreadable replies', async () => {
  const client = createWebClient(async (_url, options) => {
    assert.equal(options.headers['X-Yopo-Protocol'], '1')
    return Response.json({ ok: true, protocolVersion: 77 })
  })
  await assert.rejects(client.state(), /不兼容/)
})
