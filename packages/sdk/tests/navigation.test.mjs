import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createNativeClient, createWebClient } from '../src/index.ts'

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

test('site access requires its own confirmation, and returned thumbnails must be local', async () => {
  const cmd = {action:'navigationSite',kind:'page',id:'a',revision:7,confirmed:true}
  let calls = 0
  const client = createWebClient(async(_,options)=>{
    assert.deepEqual(JSON.parse(options.body),cmd)
    return Response.json({ok:true,navigationRevision:2,status:'ok',description:'Docs',
      cover:++calls === 1 ? 'data:image/jpeg;base64,AAAA' : 'https://example.test/private'})
  })
  await assert.rejects(client.navigationSite({...cmd,confirmed:false}))
  assert.equal(calls,0)
  assert.equal((await client.navigationSite(cmd)).description,'Docs')
  await assert.rejects(client.navigationSite(cmd))
})

test('native navigation requests never wake the service or accept queued screenshots', async () => {
  const item = {id:'a',spaceId:'work',url:'https://example.test'}
  const offline = {action:'navigationOffline',ids:['a'],revision:1,wake:false}
  const capture = {action:'navigationCapture',...item,revision:1,navigationRevision:2,
    cover:'data:image/jpeg;base64,AAAA',wake:false}
  const sent = []
  const client = createNativeClient(async cmd => {
    sent.push(cmd)
    return {ok:true,navigationRevision:2,...(cmd.action === 'navigationCapture' ? {status:'queued'} : {items:[item]})}
  })
  await assert.rejects(client.request({...offline,wake:true}))
  await assert.rejects(client.request({...offline,ids:['a','a']}))
  await assert.rejects(client.request({...capture,url:'https://user@example.test/'}))
  await assert.rejects(client.request({...capture,wake:true}))
  assert.deepEqual((await client.request(offline)).items,[item])
  await assert.rejects(client.request({...offline,ids:['b']}))
  await assert.rejects(client.request(capture))
  assert.deepEqual(sent,[offline,{...offline,ids:['b']},capture])
})

test('separate archive export and token-bound previews, no silent screenshot inclusion', async () => {
  const cmd = {action:'navigationTransfer',spaceId:'work',mode:'export',revision:1,navigationRevision:2,screenshots:false}
  const result = {ok:true,navigationRevision:2,cards:1,pins:0,images:1,conflicts:0,skipped:0,removed:0}
  const token = 'd'.repeat(64)
  const archive = {format:'example',rows:[]}
  const replies = [{...result,archive},{...result,token},{...result,navigationRevision:3},result,{...result,token,skipped:-1}]
  const client = createWebClient(async (_,options) => {
    assert.equal(JSON.parse(options.body).screenshots,false)
    return Response.json(replies.shift())
  })
  assert.deepEqual((await client.navigationTransfer(cmd)).archive,archive)
  const restore = {...cmd,mode:'import',archive}
  await assert.rejects(client.navigationTransfer({...restore,confirmed:true}))
  await assert.rejects(client.navigationTransfer({...restore,archive:[]}))
  await assert.rejects(client.navigationTransfer({...cmd,mode:'upload',screenshots:undefined}))
  assert.equal((await client.navigationTransfer(restore)).token,token)
  assert.equal((await client.navigationTransfer({...restore,confirmed:true,token})).navigationRevision,3)
  await assert.rejects(client.navigationTransfer({...cmd,mode:'upload'}))
  await assert.rejects(client.navigationTransfer({...cmd,mode:'download'}))
  assert.equal(replies.length,0)
})
