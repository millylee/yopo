import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createNativeClient, createWebClient } from '../src/index.ts'

test('only an explicit desktop check can request public update metadata', async () => {
  const calls = []
  const manifest = { ok: true, version: '0.9.1', buildId: 'abcd1234', buildChannel: 'release' }
  const web = createWebClient(async (url, options) => {
    assert.equal(url, '/api/command')
    calls.push(JSON.parse(options.body))
    return Response.json(manifest)
  })
  const native = createNativeClient(async message => {
    calls.push(message)
    return {...manifest}
  })
  assert.deepEqual(calls, [])
  const check = {action:'checkDesktopUpdate',wake:false}
  assert.deepEqual(await web.checkDesktopUpdate(),manifest)
  assert.deepEqual(await native.request(check),manifest)
  assert.deepEqual(calls,[{action:'checkDesktopUpdate'},check])
  manifest.buildChannel = 'local'
  await assert.rejects(web.checkDesktopUpdate(),/更新清单/)
  await assert.rejects(native.request(check),/更新清单/)
})

test('manual version checks use hostInfo alone and accept legacy hosts', async () => {
  const calls = []
  const reply = {ok:true, hostVersion:'0.9.0'}
  const client = createNativeClient(async message => {
    calls.push(message)
    return {...reply}
  })
  const message = {action:'hostInfo', wake:false}
  assert.deepEqual(await client.request(message),reply)
  Object.assign(reply,{buildChannel:'preview',buildId:'abd374bd'})
  assert.deepEqual(await client.request(message),reply)
  reply.buildId = 'unexpected metadata'
  await assert.rejects(client.request(message),/本机程序/)
  assert.deepEqual(calls,[message,message,message])
})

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
