import assert from 'node:assert/strict'
import {test} from 'node:test'
import {planTransfer} from '../src/index.ts'

const item=(id,sort,parentId=null,spaceId='work')=>({id,sort,parentId,spaceId,type:'bookmark',title:id,url:'https://test.example/',deletedAt:null})
const folder=(...args)=>({...item(...args),type:'folder',url:''})

test('bulk moves use native order, include descendants once and append after destination items',()=>{
  const tree=[item('child',22,'sub'),folder('sub',12,'folder'),item('last',47),folder('folder',2),
    item('first',1),item('existing',101,null,'public'),{...item('deleted',91,'folder'),deletedAt:42}]
  const before=structuredClone(tree)
  const plan=planTransfer(tree,['child','last','folder','first','folder'],'public')
  assert.deepEqual(tree,before)
  assert.deepEqual(plan.changes.map(c=>c.after.id),['first','folder','sub','child','last'])
  assert.deepEqual(plan.changes.map(c=>c.after.parentId),[null,null,'folder','sub',null])
  assert.deepEqual(plan.changes.map(c=>c.after.sort),[1125,2149,12,22,3173])
  assert.equal(plan.roots,3)
  assert.equal(plan.folders,2)
  assert.equal(plan.bookmarks,3)
  assert(plan.changes.every(({before,after})=>before.spaceId==='work'&&after.spaceId==='public'&&before.id===after.id))
})

test('moving a nested folder retains its internal structure and leaves its former siblings alone',()=>{
  const tree=[folder('parent',0),folder('sub',1,'parent'),item('child',2,'sub'),item('other',3,'parent')]
  const {changes}=planTransfer(tree,['sub'],'home')
  assert.deepEqual(changes.map(c=>c.after.parentId),[null,'sub'])
  assert.deepEqual(changes.map(c=>c.after.id),['sub','child'])
})

test('reject full subtree collisions, preserve distinct items with the same URL',()=>{
  const a=item('a',1), b={...a,id:'b',spaceId:'home'}
  assert.throws(()=>planTransfer([a,b],['a'],'home'),/相同/)
  assert.throws(()=>planTransfer([a,b],['a','b'],'public'),/相同/)
  const root=folder('r',1)
  const dest={...root,id:'q',spaceId:'public'}
  const same={...a,id:'copy',spaceId:'public',parentId:'q'}
  assert.throws(()=>planTransfer([root,{...a,parentId:'r'},dest,same],['r'],'public'),/相同/)
  assert.equal(planTransfer([a,{...b,title:'another'}],['a'],'home').roots,1)
})

test('stale selections and malformed trees reject the entire batch',()=>{
  const n=item('a',1)
  for(const ids of [[],['a','missing']])assert.throws(()=>planTransfer([n],ids,'public'))
  assert.throws(()=>planTransfer([n],['a'],'work'))
  assert.throws(()=>planTransfer([folder('one',1,'one')],['one'],'public'))
  assert.throws(()=>planTransfer([{...n,deletedAt:10}],['a'],'public'))
})
