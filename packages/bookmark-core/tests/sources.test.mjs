import { test } from 'node:test'
import assert from 'node:assert/strict'
import { collect, projection, resume, switchPlan, simulate } from '../src/index.ts'
import { overlap, partition, inspectUnified, snapshotSources } from '../src/sources.ts'

const folder=(id,children=[])=>({id,title:id,children})
const link=(id,title=id)=>({id,title,url:'https://example.org/'})
const row=(id,parentId=null)=>({...link(id),parentId,type:'bookmark',spaceId:'work',sort:1,deletedAt:null})
function side(scope,prefix){
  return {scope,clientId:'same',active:'work',bar:prefix+'bar',other:prefix+'other',
    fixed:[prefix+'fixed'],archive:prefix+'archive',store:prefix+'yopo',
    spaces:['work','home'].map(id=>({id,name:id,folder:prefix+id})),
    links:[{native:prefix+'item',node:row(prefix+'item')}]}
}
function fixture(){
  const peer=side('account','a')
  const b={...side('local','l'),peer}
  const board=['l','a'].flatMap(p=>[
    folder(p+'bar',[link(p+'fixed'),link(p+'item')]),folder(p+'work'),folder(p+'home'),folder(p+'archive'),
  ])
  const remote={spaces:b.spaces,nodes:[row('aitem'),row('litem')],revision:1}
  return {board,b,remote}
}

test('identical copies match one-to-one, without collapsing same URL with different tree paths',()=>{
  const original=fold=>({...folder('1',[link('2','first')]),title:fold})
  const copy={...folder('3',[link('4','first')]),title:'docs'}
  assert.deepEqual([...overlap([original('docs')],[copy,{...copy,id:'5'}])],['3'])
  assert.equal(overlap([original('work')],[copy]).size,0)
  assert.equal(overlap([link('6','A')],[link('7','B')]).size,0)
})

test('two boards share a single switch journal and never move between native scopes',async()=>{
  const {board,b}=fixture()
  const plan=switchPlan(board,b,'home')
  assert.deepEqual(plan.steps.map(s=>[s.id,s.parent]),[['litem','lwork'],['aitem','awork']])
  const before=structuredClone(board)
  simulate(board,plan.steps[0])
  const calls=[]
  let result
  await resume({...plan,before,type:'switch',done:0,created:{}},{
    api:{move:async(id,{parentId})=>{calls.push(id);simulate(board,{kind:'move',id,parent:parentId})}},
    read:async()=>structuredClone(board),persist:async()=>{},commit:async next=>{result=next},
  })
  assert.deepEqual(calls,['aitem'])
  assert.equal(result.active,'home')
  assert.equal(result.peer.active,'home')
  plan.steps[0].parent='awork'
  await assert.rejects(resume({...plan,before,type:'switch',done:0,created:{}},{}),/跨本机/)
})

test('each unmapped root goes to local exactly once; mapped children follow their source',()=>{
  const {board,b,remote}=fixture()
  const addition=row('new')
  const planned=projection(board,b,{...remote,nodes:[...remote.nodes,addition]})
  assert.deepEqual(planned.steps.filter(s=>s.kind==='create').map(s=>s.parent),['lbar'])
  assert.equal(planned.binding.peer.links.length,1)
  const parent={...row('aitem'),type:'folder',url:''}
  const child=row('child','aitem')
  assert.deepEqual(partition(b,[child,parent]).account,[child,parent])
  assert.throws(()=>partition(b,[row('litem','aitem'),parent]),/跨来源/)
})

test('Google disappearing leaves account mappings dormant and does not project them locally',()=>{
  const {board,b,remote}=fixture()
  const offline={...b,accountOffline:true}
  const local=board.slice(0,4)
  const captured=collect(local,offline)
  assert.deepEqual(captured.changes,[])
  assert.deepEqual(projection(local,offline,remote).steps,[])
  const switched=switchPlan(local,offline,'home')
  assert.equal(switched.binding.peer.active,'work')
  assert.deepEqual(switched.steps.map(s=>s.id),['litem'])
  const old=snapshotSources(b,board)
  assert.deepEqual(snapshotSources(offline,local,old).account,old.account)
  assert.ok(inspectUnified([{children:[]}],b,{sourceSnapshot:old}).issue)
})

test('a late duplicate in the opposite bar is neither uploaded nor deleted',()=>{
  const {board,b}=fixture()
  board[4].children.push(link('new','litem'))
  const captured=collect(board,b)
  assert.deepEqual(captured.changes,[])
  assert(captured.binding.peer.fixed.includes('new'))
  assert.deepEqual(collect(board,captured.binding).changes,[])
})

test('an unowned remote copy of a fixed bookmark is never projected a second time',()=>{
  const {board,b,remote}=fixture()
  remote.nodes.push({...row('copy'),title:'lfixed'})
  const plan=projection(board,b,remote)
  assert.deepEqual(plan.steps,[])
  assert(!plan.binding.links.some(l=>l.node.id==='copy'))
  assert.deepEqual(projection(board,plan.binding,remote).steps,[])
})
