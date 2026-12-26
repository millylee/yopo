import test from 'node:test'
import assert from 'node:assert/strict'
import { buildIndex, parseRoute, visibleGroups } from '../src/library.ts'
import { checkable, cleanupSelection, inspectLibrary, nextOrder } from '../src/organizePlan.ts'
import { createWebClient } from '@yopo/sdk'
import { isLinkReport } from '@yopo/protocol'

const spaces=[{id:'work',name:'Work'},{id:'public',name:'Public'},{id:'old',name:'2025',archived:true},{id:'home',name:'Home'}]
const node = (id,fields={})=>({id,spaceId:'work',type:'bookmark',title:id,url:'https://example.org/',parentId:null,sort:1,deletedAt:null,...fields})
const nodes=[node('alpha'),node('beta',{spaceId:'home'}),node('legacy',{spaceId:'old'}),
  node('other',{url:'https://example.org/#other'}),node('login',{url:'https://guest@example.org/'}),
  node('empty',{type:'folder',url:''}),node('trashed',{deletedAt:2}),node('parent',{type:'folder',url:''}),
  node('child',{parentId:'parent',url:'https://example.com/'})]
const index=buildIndex({spaces,nodes,transferVersion:1,defaultSync:{},sync:[]})

test('archive hides content without dropping IDs, order excludes public but preserves archived slots',()=>{
  assert.deepEqual(index.personal.map(s=>s.id),['work','home'])
  assert.equal(index.count,5)
  assert.equal(index.counts.get('old'),1)
  assert.equal(index.archived[0].name,'2025')
  assert.equal(parseRoute('#space/old',index).page,'all')
  assert.deepEqual(visibleGroups(index,{page:'all'},'legacy')[0].rows,[])
  assert.deepEqual(nextOrder(spaces,'work',1,'public'),['home','old','work'])
  assert.throws(()=>nextOrder(spaces,'work',-1,'public'))
  assert.throws(()=>nextOrder(spaces,'public',1,'public'))
})

test('identical full URL groups exclude trash, archived spaces and different fragments or credentials',()=>{
  const {groups,empty}=inspectLibrary(index)
  assert.deepEqual(groups.map(g=>g.map(n=>n.id)),[['alpha','beta']])
  assert.deepEqual(empty.map(n=>n.id),['empty'])
  assert.throws(()=>cleanupSelection(index,new Set(['alpha','beta']),'duplicate'))
  assert.throws(()=>cleanupSelection(index,new Set(['parent']),'empty'))
  const cmd=cleanupSelection(index,new Set(['alpha']),'duplicate',55)
  assert.equal(cmd.changes.length,1)
  assert.equal(cmd.changes[0].before.deletedAt,null)
  assert.equal(cmd.changes[0].after.deletedAt,55)
})

test('link checks exclude local or credential URLs before asking for consent',()=>{
  for (const url of ['https://guest:pw@example.org/','http://localhost:8080/','https://localhost',
    'http://127.0.0.1','https://example.test','http://[::1]','javascript:alert(1)','https://site.internal','https://example.org:8080']){
    assert.equal(checkable(url),false,url)
  }
  assert.equal(checkable('https://example.org/path?q=something'),true)
})

test('link check requires consent and rejects unrelated or duplicate replies',async()=>{
  const req={action:'checkLinks',revision:9,ids:['alpha','beta'],confirmed:true}
  const report={ok:true,results:[{id:'alpha',status:'unknown'},{id:'beta',status:'ok',code:200}]}
  let sent=0
  const api=createWebClient(async(path,options)=>{
    sent++
    assert.equal(path,'/api/command')
    assert.deepEqual(JSON.parse(options.body),req)
    return Response.json(report)
  })
  await assert.rejects(api.checkLinks({...req,confirmed:false}))
  await assert.rejects(api.checkLinks({...req,ids:Array(21).fill('a')}))
  assert.equal(sent,0)
  assert.equal(isLinkReport(req,{...report,results:[report.results[0],report.results[0]]}),false)
  assert.deepEqual(await api.checkLinks(req),report)
})
