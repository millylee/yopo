import test from 'node:test'
import assert from 'node:assert/strict'
import {apply, bookmarkURL, buildIndex, parseRoute, reorder, safeURL} from '../src/library.ts'

const item=(id,opts={})=>({
  id,type:'bookmark',title:'same title',url:'https://example.org/',parentId:null,
  sort:1,spaceId:'work',deletedAt:null,...opts,
})
const folder=(id,opts={})=>item(id,{type:'folder',url:'',...opts})
const indexOf=nodes=>buildIndex({
  spaces:[{id:'work',name:'工作'},{id:'home',name:'家庭'}],nodes,
  sync:[{spaceId:'home',mode:'local',kind:'local'}],defaultSync:{kind:'webdav'},
})

test('duplicate URLs and titles retain identity, local-only spaces do not inherit',()=>{
  const index=indexOf([item('b'),item('a'),item('c',{spaceId:'home'})])
  assert.equal(index.count,3)
  assert.equal(index.counts.get('work'),2)
  assert.deepEqual(index.branch('work').map(n=>n.id),['a','b'])
  assert.deepEqual(index.inherited.map(s=>s.id),['work'])
  assert.equal(index.config('work').kind,'webdav')
  assert.equal(index.config('home').kind,'local')
})

test('reordering equal sort keys remains deterministic and preserves original before values',()=>{
  const nodes=['a','b','c'].map(id=>item(id))
  const changes=reorder(nodes,0,1)
  const cmd=apply(changes)
  assert.equal(cmd.clientId,'web')
  assert.equal(cmd.action,'apply')
  assert(cmd.id)
  const next=nodes.map(n=>changes.find(c=>c.before===n)?.after ?? n)
  assert.deepEqual(indexOf(next).branch('work').map(n=>n.id),['b','a','c'])
  assert(nodes.every(n=>n.sort===1))
  assert.deepEqual(reorder(nodes,0,-1),[])
})

test('routes and destination choices cannot descend into another space or the current subtree',()=>{
  const index=indexOf([folder('a'),folder('b',{parentId:'a'}),item('c',{parentId:'b'}),folder('d')])
  assert.equal(parseRoute('#space/work/b',index).folder.id,'b')
  assert.equal(parseRoute('#space/home/b',index).folder,undefined)
  assert.equal(parseRoute('#space/work/c',index).folder,undefined)
  assert.equal(parseRoute('#space/unknown',index).page,'all')
  assert.equal(parseRoute('#sync',index).page,'sync')
  assert.deepEqual(index.parents(index.byId.get('c')).map(n=>n.id),['a','b'])
  assert.deepEqual(index.folders('work','a').map(n=>n.id),['d'])
})

test('restoring a directory preserves separately trashed children',()=>{
  const root=folder('a',{deletedAt:200})
  const index=indexOf([root,item('b',{parentId:'a',deletedAt:200}),item('c',{parentId:'a',deletedAt:150})])
  assert.deepEqual(index.trash.map(n=>n.id),['a','c'])
  assert.deepEqual(index.subtree(root).map(n=>n.id),['a','b'])
  assert.equal(index.count,0)
  assert.equal(parseRoute('#space/work/a',index).folder,undefined)
})

test('URLs keep local ports and reject executable schemes or embedded credentials',()=>{
  assert.equal(bookmarkURL('example.org').href,'https://example.org/')
  assert.equal(bookmarkURL('localhost:17321/#all').host,'localhost:17321')
  for (const value of ['javascript:alert(1)','file:///tmp/a','https://user:password@example.org','data:text/html,example']) {
    assert.equal(safeURL(value),null)
    assert.throws(()=>bookmarkURL(value))
  }
})
