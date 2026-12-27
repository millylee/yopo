import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createWebClient } from '../src/index.ts'

const image = {id:'a',kind:'cover',key:'d'.repeat(64)}
const save = {action:'navigationSave',id:'a',revision:4,navigationRevision:3,cover:null}
const clear = {action:'navigationClearCache',revision:4,navigationRevision:4}

test('fetch metadata, then only requested thumbnails, and serialize navigation writes separately',async()=>{
  const actions = []
  const meta = {ok:true,revision:4,navigationRevision:3,items:[{id:'a',cover:image.key}],pins:[]}
  const batch = {ok:true,images:[{...image,data:'data:image/jpeg;base64,AAAA'}]}
  const replies = [meta,batch,{ok:true,navigationRevision:4},{ok:true,navigationRevision:5}]
  const client = createWebClient(async(path,opts)=>{
    assert.equal(path,'/api/command')
    assert.equal(opts.method,'POST')
    assert.equal(opts.headers['X-Yopo-Protocol'],'1')
    assert.equal(opts.mode,'same-origin')
    assert.equal(opts.redirect,'error')
    actions.push(JSON.parse(opts.body))
    return Response.json(replies.shift())
  })
  assert.deepEqual(await client.navigationMeta(),meta)
  assert.deepEqual(await client.navigationImages([image]),batch)
  assert.equal((await client.navigationSave(save)).navigationRevision,4)
  assert.equal((await client.navigationClearCache(clear)).navigationRevision,5)
  assert.deepEqual(actions,[{action:'navigationMeta'},{action:'navigationImages',images:[image]},save,clear])
})

test('reject invalid requests locally, never infer a successful navigation change from a bookmark receipt',async()=>{
  let calls = 0
  const client = createWebClient(async()=>{
    calls++
    return Response.json({ok:true,status:'committed',revision:5})
  })
  await assert.rejects(client.navigationImages(Array(9).fill(image)))
  await assert.rejects(client.navigationSave({...save,pin:{spaceId:'work',rank:NaN}}))
  assert.equal(calls,0)
  await assert.rejects(client.navigationSave(save))
  await assert.rejects(client.navigationImages([image]))
  await assert.rejects(client.navigationMeta())
  assert.equal(calls,3)
})
