import test from 'node:test'
import assert from 'node:assert/strict'
import { cleanupCommand, recordPath, recoveryStats, resolutionCommand, retentionDays } from '../src/recoveryPlan.ts'
import { isPreviewResult } from '@yopo/protocol'
import { createWebClient } from '@yopo/sdk'

const item = {id:'entry',title:'Name',spaceId:'work',type:'bookmark',url:'https://test.example/',parentId:null,sort:1,deletedAt:null}
const deleted = {...item,deletedAt:10}
const base = {ok:true,revision:19}
const cleanup = {...base,days:30,token:'t',operations:5,backups:1,snapshots:3}
const conflict = {...base,tag:'token',localName:'A',remoteName:'B',items:[{id:'entry',local:item,remote:null}]}
const cmd = {action:'previewConflict',spaceId:'work'}

test('restore preview reports individual additions, retirements, updates and renamed spaces',()=>{
  const changes=[{before:deleted,after:item},{before:item,after:deleted},{before:null,after:item},{before:item,after:{...item,sort:2}}]
  assert.deepEqual(recoveryStats({changes,spaces:[{}]}),{restored:2,trashed:1,updated:1,renamed:1})
  const preview={...base,changes:[{id:item.id,before:deleted,after:item}],spaces:[]}
  assert(isPreviewResult({action:'previewRestore'},preview))
  assert(!isPreviewResult({action:'previewRestore'},{...preview,changes:[{...preview.changes[0],id:'wrong'}]}))
})

test('conflict choices are bound to every item, space name, revision and remote tag',()=>{
  assert(isPreviewResult(cmd,conflict))
  assert(!isPreviewResult(cmd,{...conflict,items:conflict.items.concat(conflict.items)}))
  const choices=new Map()
  assert.throws(()=>resolutionCommand('work',conflict,choices,'local'))
  choices.set('entry','remote')
  assert.throws(()=>resolutionCommand('work',conflict,choices))
  choices.set('foreign-id','local')
  assert.deepEqual(resolutionCommand('work',conflict,choices,'local'),{
    action:'sync',spaceId:'work',resolve:'items',revision:19,tag:'token',choices:{entry:'remote'},nameChoice:'local'
  })
  assert.deepEqual(recordPath({...item,parentId:'entry'},new Map([[item.id,item]])),['…'])
})

test('retention requires an explicit confirmation tied to the preview period',()=>{
  for(const invalid of ['', '-1', '1.2', '7e2', '3651'])assert.throws(()=>retentionDays(invalid))
  assert.equal(retentionDays('0'),0)
  assert.equal(retentionDays('3650'),3650)
  assert(isPreviewResult({action:'previewCleanup',days:30},cleanup))
  assert(!isPreviewResult({action:'previewCleanup',days:30},{...cleanup,days:31}))
  assert.throws(()=>cleanupCommand(cleanup,'31',true))
  assert.throws(()=>cleanupCommand(cleanup,'30',false))
  assert.deepEqual(cleanupCommand(cleanup,'30',true),{action:'cleanup',days:30,token:'t',revision:19,confirmed:true})
})

test('the Web SDK refuses a mismatched preview even with HTTP 200',async()=>{
  const client=createWebClient(async(path,options)=>{
    assert.equal(path,'/api/command')
    assert.equal(options.mode,'same-origin')
    assert.equal(options.redirect,'error')
    return Response.json(conflict)
  })
  assert.deepEqual(await client.preview(cmd),conflict)
  await assert.rejects(client.preview({action:'previewRestore',snapshotId:'snapshot'}))
})

test('remote cleanup preview validates scope and identity',()=>{
  const remote={...base,token:'abc',exists:true,canRemove:true,reason:'',location:'test',name:'Work',
    lastSync:null,bookmarks:1,folders:0,trashed:0,nodes:[item]}
  const request={action:'previewRemoteCopy',spaceId:'work'}
  assert(isPreviewResult(request,remote))
  assert(!isPreviewResult(request,{...remote,token:''}))
  assert(!isPreviewResult(request,{...remote,nodes:[{...item,spaceId:'other'}]}))
})
