import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bookmarkAdapter, firefoxTree } from '../src/adapters/bookmarks.ts'
import { canManage, roots } from '@yopo/bookmark-core'

test('Firefox maps stable toolbar and unfiled GUIDs, never translated names or the menu',()=>{
  const tree = [{id:'root________',title:'',children:[
    {id:'menu________',title:'Bookmarks Toolbar',children:[]},
    {id:'unfiled_____',title:'Autres marque-pages',children:[]},
    {id:'toolbar_____',title:'Lesezeichen-Symbolleiste',children:[
      {id:'sep',title:'',type:'separator'},
      {id:'b',title:'Example',url:'https://example.org/'},
    ]},
  ]}]
  const nodes = firefoxTree(tree)
  const {bar,other} = roots(nodes,'firefox')
  assert.equal(other.id,'unfiled_____')
  assert.equal(bar.id,'toolbar_____')
  assert.equal(canManage(bar.children[0],'firefox'),false)
  assert.equal(canManage(bar.children[1],'firefox'),true)
  assert.throws(()=>roots(nodes,'local'))
  assert.throws(()=>roots(firefoxTree([{...tree[0],children:tree[0].children.slice(0,2)}]),'firefox'))
})

test('Chromium preserves sync metadata; no deletion methods leave the adapter',async()=>{
  const nodes=[{id:'0',title:'',children:[
    {id:'1',folderType:'bookmarks-bar',syncing:true,children:[]},
    {id:'2',folderType:'other',syncing:true,children:[]}
  ]}]
  const adapter=bookmarkAdapter({getTree:async()=>nodes,remove(){},removeTree(){}},'chromium')
  assert.equal((await adapter.getTree()),nodes)
  assert.equal(roots(nodes,'account').bar.id,'1')
  assert.throws(()=>roots(nodes,'local'))
  assert.equal('remove' in adapter,false)
  assert.equal('removeTree' in adapter,false)
})
