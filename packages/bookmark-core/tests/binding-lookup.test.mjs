import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createNativeClient } from '@yopo/sdk'
import { Bridge, findNode, ProfileRecovery } from '../src/index.ts'

const clone = structuredClone
const hash = values => createHash('sha256').update(JSON.stringify(values)).digest('hex')
function fixture() {
  const folder = (id, title, children = []) => ({id, title, children, syncing:false, dateAdded: 10})
  const link = (id, dateAdded=10) => ({id, title:id, url:'https://example.org/'+id, syncing:false, dateAdded})
  const old = link('old')
  const pin = folder('pin','Personal',[link('private')])
  const newItem = link('added', 30)
  const bar = {...folder('bar', 'Bookmarks bar', [pin, old, newItem]), folderType:'bookmarks-bar'}
  const archive = folder('archive','本机存档',[link('archived')])
  const work = folder('w','工作')
  const home = folder('h','家庭')
  const store = folder('store','Yopo',[archive,work,home])
  const other = {...folder('other', 'Other', [store]), folderType:'other'}
  const tree = [folder('root','',[bar,other])]
  const row = {
    id:'logical',spaceId:'work',parentId:null,type:'bookmark',title:'old',
    url:old.url,sort:1024,deletedAt:null,
  }
  const db = {
    ok:true,revision:7,transferVersion:1,
    spaces:[{id:'work',name:'工作'},{id:'home',name:'家庭'},{id:'public',name:'公共空间'}],
    nodes:[row, {...row, id:'fromYopo',title:'New',url:'https://example.org/new',sort:8096}],
  }
  // The latest checkpoint was taken when Home was active and Work was
  // parked in w. The live browser has since switched to Work and added a URL.
  const proof = {
    ok:true, at:20, clientId:'profile',active:'home',archive:'archive',fixed:['pin'],
    spaces:[['work','w'],['home','h']],links:[['old','logical']],
    recordsDigest:hash([['old','logical','work',null,'bookmark','old',old.url,'4090000000000000']]),
    beforeDigest:hash([
      ['bar','Bookmarks bar',null,1],['pin','Personal',null,1],['private','private',link('private').url,null],
      ['w','工作',null,1],['old','old',old.url,null],['h','家庭',null,0],
      ['archive','本机存档',null,1],['archived','archived',link('archived').url,null],
    ]),
  }
  const local={}
  const writes=[]
  const api={
    getTree:async()=>clone(tree),
    get:async ids=>ids.map(id=>({id,dateAdded:store.dateAdded})),
    create:async()=>{throw Error('no creates')},move:async()=>{throw Error('no moves')},
  }
  const send=async request=>{
    if(request.action==='lookupBinding'){
      assert.deepEqual(request,{action:'lookupBinding',bar:'bar',other:'other',store:'store',folders:['archive','w','h']})
      return clone(proof)
    }
    if(request.action==='state')return clone(db)
    writes.push(request)
    throw Error('no daemon writes')
  }
  const client=createNativeClient(send)
  const storage={
    async get(keys){return Object.fromEntries([keys].flat().filter(k=>local[k]!==undefined).map(k=>[k,clone(local[k])]))},
    async set(update){Object.assign(local,clone(update))},
  }
  const service = new ProfileRecovery(api,storage,client,'new')
  return {
    tree, local, writes, proof, db, bar, archive, store, old, newItem, work, home, other,
    storage,api,send,service,
    preview:()=>service.run({cmd:'recoveryPreview',discover:true}),
    apply:(token,disabled=true)=>service.run({cmd:'recoveryApply',token,confirmed:true,previousDisabled:disabled}),
  }
}

test('find an old local binding after a switch and independent additions without touching either tree', async()=>{
  const h=fixture()
  const initial=clone(h.tree)
  const p=await h.preview()
  assert.equal(p.active,'工作')
  assert.equal(p.mode,'relink')
  assert.deepEqual(p.relink,{at:20,uploads:[{path:'工作',title:'added'}],downloads:1,privateNodes:3})
  assert.equal(p.counts.matched,1)
  assert.equal(h.local.binding,undefined)
  assert.ok(!JSON.stringify(p).includes('archived'))
  assert.ok(!JSON.stringify(p).includes('private/'))
  await assert.rejects(h.apply(p.token,false))
  await assert.rejects(h.apply('incorrect'))
  const result=await h.apply(p.token)
  assert.ok(result.bound && result.paused && result.migrated)
  assert.deepEqual(h.local.binding.links,[{native:'old',node:h.db.nodes[0]}])
  assert.equal(h.local.binding.active,'work')
  assert.deepEqual(h.local.privateIndex.ids.sort(),['archived','pin','private'])
  assert.deepEqual(h.local.misplacedIndex.archives[0].ids,['archived'])
  assert.deepEqual(h.local.binding.fixed,['pin'])
  assert.equal(h.local.outbox,undefined)
  assert.deepEqual(h.tree,initial)
  assert.deepEqual(h.writes,[])
  await assert.rejects(h.apply(p.token))
})

test('a user folder named Yopo and a single alternate management folder use the proven ID', async()=>{
  const h=fixture()
  h.store.title='Yopo · ab1234'
  h.other.children.unshift({title:'Yopo',id:'personal',syncing:false,children:[]})
  const p=await h.preview()
  await h.apply(p.token)
  assert.equal(h.local.binding.store,'store')
})

test('scope, creation time, copied directory, duplicate import, unavailable evidence and mapping changes block finding a binding',async()=>{
  for(const change of [
    h=>{h.tree[0].children.push({id:'foreign',syncing:true,title:'other',children:[]})},
    h=>{h.other.children.push({...h.store,id:'otherStore',title:'Yopo · 123456',children:[{...h.archive,id:'archive2',children:[]}]})},
    h=>{h.store.title='Yopo · invalid'},
    h=>{h.store.dateAdded=99},
    h=>{h.newItem.dateAdded=11},
    h=>{h.old.id='new-id'},
    h=>{h.old.dateAdded=24},
    h=>{h.old.title='edited'},
    h=>{h.archive.children.pop()},
    h=>{h.bar.children[0].children[0].url='https://changed.invalid/'},
    h=>{h.archive.children.push(h.bar.children.pop())},
    h=>{h.db.nodes[1].url=h.newItem.url},
    h=>{h.db.nodes[0].sort=12},
    h=>{h.db.nodes[0].deletedAt=4},
    h=>{h.proof.links=[]},
    h=>{h.proof.recordsDigest='bad'},
    h=>{h.proof.beforeDigest='0'.repeat(64)},
    h=>{h.local.binding={}},
    h=>{h.local.outbox=[{}]},
    h=>{h.local.joinJob={}},
    h=>{h.local.initialBackup={}},
  ]){
    const h=fixture()
    change(h)
    const before=clone(h.tree)
    await assert.rejects(h.preview(),undefined,String(change))
    assert.deepEqual(h.tree,before)
    assert.deepEqual(h.writes,[])
    assert.ok(!h.local.restorePreview)
  }
})

test('revalidation catches stale profile, tree, journal, checkpoint or daemon after preview', async()=>{
  for(const change of [
    h=>h.db.revision++,
    h=>h.store.dateAdded++,
    h=>h.proof.at++,
    h=>{h.local.outbox=[{}]},
    h=>{h.newItem.title='changed'},
    h=>{h.db.nodes[0].title='changed'},
    h=>{h.proof.beforeDigest='2'.repeat(64)},
  ]){
    const h=fixture()
    const p=await h.preview()
    change(h)
    const before=clone(h.tree)
    await assert.rejects(h.apply(p.token),undefined,String(change))
    assert.equal(h.local.binding,undefined)
    assert.deepEqual(h.tree,before)
    assert.deepEqual(h.writes,[])
  }
})

// Exercise the real resume entry point with a revision-checked, idempotent store.
async function paused() {
  const h=fixture()
  await h.apply((await h.preview()).token)
  const receipts=new Map()
  let next=0
  const api={
    ...h.api,
    async create({parentId,title,url}){
      const id='created'+ ++next
      findNode(h.tree,parentId).children.push({id,title,url,syncing:false,dateAdded:50})
      return {id}
    },
    async move(id,{parentId,index}){
      const parent=findNode(h.tree,parentId)
      const i=parent.children.findIndex(n=>n.id===id)
      assert(i>=0)
      const [item]=parent.children.splice(i,1)
      parent.children.splice(index??parent.children.length,0,item)
    },
  }
  h.boot=(beforeApply,afterApply)=>new Bridge({
    api,storage:h.storage,send:async msg=>{
      if(msg.action==='backup')return {ok:true}
      if(msg.action!=='apply')return h.send(msg)
      assert.equal(msg.transfer,true)
      assert(msg.changes.every(c=>c.before===null && c.after.deletedAt===null && c.after.spaceId==='work'))
      h.writes.push(clone(msg))
      if(receipts.has(msg.id)){
        assert.deepEqual(receipts.get(msg.id),msg)
        return {ok:true,status:'committed'}
      }
      beforeApply?.()
      if(msg.revision!==h.db.revision)return {ok:false,rejected:true,error:'stale'}
      h.db.nodes.push(...msg.changes.map(c=>clone(c.after)))
      receipts.set(msg.id,clone(msg))
      h.db.revision++
      afterApply?.()
      return {ok:true,status:'committed'}
    },
  })
  return h
}

test('first resume accepts independent server additions and posts only the approved browser item once',async()=>{
  const h=await paused()
  h.db.nodes.push({...h.db.nodes[1],id:'more',title:'Another',url:'https://example.org/more',sort:9096})
  h.db.revision++
  await h.boot().sync()
  assert.equal(h.writes.length,1)
  assert.deepEqual(h.writes[0].changes.map(c=>c.after.title),['added'])
  assert.equal(h.writes[0].revision,8)
  assert.equal(h.local.relinkPending,null)
  assert.deepEqual(h.bar.children.map(n=>n.title),['Personal','old','added','New','Another'])
  await h.boot().sync()
  assert.equal(h.writes.length,1)
  assert.equal(h.db.nodes.length,4)
  assert.deepEqual(h.local.privateIndex.ids.sort(),['archived','pin','private'])
})

test('identical additions on either side during pause require explicit preview and reuse one ID',async()=>{
  for(const browserSide of [true,false]){
    const h=await paused()
    if(browserSide) {
      const incoming=h.db.nodes[1]
      h.bar.children.push({...h.newItem,id:'late',title:incoming.title,url:incoming.url,dateAdded:35})
    }else{
      h.db.nodes.push({...h.db.nodes[0],id:'fromElsewhere',title:h.newItem.title,url:h.newItem.url,sort:2030})
      h.db.revision++
    }
    const before=clone(h.tree)
    await assert.rejects(h.boot().sync(),/重新核对/)
    await assert.rejects(h.boot().switchTo('home'))
    await assert.rejects(h.boot().sync({wake:false}))
    assert.deepEqual(h.writes,[])
    assert.deepEqual(h.tree,before)
    assert.equal((await h.service.status()).relinkPending,true)
    const next=await h.preview()
    assert.deepEqual(next.relink.reused,[{title:browserSide?'New':'added',path:'工作'}])
    await assert.rejects(h.apply(next.token,false))
    await h.apply(next.token)
    await h.boot().sync()
    await h.boot().sync()
    assert.equal(h.writes.length,Number(browserSide))
    assert.equal(h.db.nodes.length,3)
    assert.equal(new Set(h.db.nodes.map(n=>n.url)).size,3)
    assert.deepEqual(h.bar.children.map(n=>n.title),['Personal','old','added','New'])
    const pair=h.local.binding.links.find(l=>l.native===(browserSide?'late':'added'))
    assert.equal(pair.node.id,browserSide?'fromYopo':'fromElsewhere')
  }
})

test('additional browser bookmarks wait for a new approval and survive worker restart',async()=>{
  const h=await paused()
  h.bar.children.push({...h.newItem,title:'Fresh',url:'https://fresh.example/',id:'fresh'})
  await assert.rejects(h.boot().sync(),/重新核对/)
  assert.equal(h.writes.length,0)
  const plan=await h.preview()
  assert.deepEqual(plan.relink.uploads.map(u=>u.title),['added','Fresh'])
  await h.apply(plan.token)
  await h.boot().sync()
  assert.deepEqual(h.writes[0].changes.map(c=>c.after.title),['added','Fresh'])
})

test('old records, profile, private moves and changed storage roots never pass the first sync guard',async()=>{
  for(const change of [
    h=>{h.db.nodes[0].title='Changed'},
    h=>{h.db.nodes[0].deletedAt=42},
    h=>{h.archive.children[0].url='https://private-change.invalid/'},
    h=>{h.bar.children.push(h.archive.children.pop())},
    h=>{h.bar.children.pop()},
    h=>{h.bar.children.push(h.bar.children[0].children.pop())},
    h=>{h.store.dateAdded=11},
    h=>{h.old.id='lost'},
    h=>{h.other.syncing=true},
    h=>{h.db.transferVersion=undefined},
  ]){
    const h=await paused()
    change(h)
    const before=clone(h.tree)
    await assert.rejects(h.boot().sync())
    assert.deepEqual(h.tree,before)
    assert.deepEqual(h.writes,[])
    assert(h.local.paused && h.local.relinkPending)
  }
})

test('a concurrent server write invalidates the first operation atomically and permits a clean re-preview',async()=>{
  const h=await paused()
  await assert.rejects(h.boot(()=>{
    h.db.nodes.push({...h.db.nodes[0],id:'concurrent',title:h.newItem.title,url:h.newItem.url,sort:2048})
    h.db.revision++
  }).sync(),/重新核对/)
  assert.equal(h.local.relinkPending.attempt,undefined)
  assert.equal(h.db.nodes.length,3)
  assert.equal(h.local.binding.links.length,1)
  const plan=await h.preview()
  assert.equal(plan.relink.reused.length,1)
  await h.apply(plan.token)
  await h.boot().sync()
  assert.equal(h.writes.length,1)
  assert.equal(h.local.binding.links.find(l=>l.native==='added').node.id,'concurrent')
})

test('lost response on either side of SQLite commit replays the same operation after restart',async()=>{
  for(const after of [true,false]){
    const h=await paused()
    const fail=()=>{throw Error('disconnected')}
    await assert.rejects(h.boot(after?null:fail,after?fail:null).sync(),/disconnected/)
    assert.equal(h.local.relinkPending.attempt.request.id,h.writes[0].id)
    await h.boot().sync()
    assert.deepEqual(h.writes[0],h.writes[1])
    assert.equal(h.db.nodes.filter(n=>n.title==='added').length,1)
    assert.equal(h.bar.children.filter(n=>n.title==='added').length,1)
    assert.equal(h.local.relinkPending,null)
  }
})

test('after an uncertain nested insert, a fresh preview accounts for new browser edits and replaces the old journal',async()=>{
  for (const committed of [false,true]) {
    const h=await paused()
    const parent={id:'new-folder',title:'Added folder',children:[h.bar.children.pop()],syncing:false,dateAdded:31}
    h.bar.children.push(parent)
    await h.apply((await h.preview()).token)
    const fail=()=>{throw Error('uncertain')}
    await assert.rejects(h.boot(committed?null:fail,committed?fail:null).sync(),/uncertain/)
    assert(h.local.relinkPending.attempt)
    parent.children.push({...h.newItem,id:'late',title:'Late',url:'https://example.org/late',dateAdded:40})
    await assert.rejects(h.boot().sync(),/重新核对/)
    const plan=await h.preview()
    assert.equal(plan.relink.reused?.length??0,committed?2:0)
    assert.equal(plan.relink.uploads.length,committed?1:3)
    await h.apply(plan.token)
    assert.equal(h.local.relinkPending.attempt,undefined)
    await h.boot().sync()
    assert.equal(h.writes.length,2)
    assert.notEqual(h.writes[0].id,h.writes[1].id)
    const folders=h.db.nodes.filter(n=>n.title==='Added folder')
    assert.equal(folders.length,1)
    assert.deepEqual(h.db.nodes.filter(n=>n.parentId===folders[0].id).map(n=>n.title),['added','Late'])
  }
})

test('private-only pause additions can be reviewed and remain protected after resume',async()=>{
  const h=await paused()
  h.archive.children.push({...h.newItem,id:'local-only',title:'Local only',url:'https://private.invalid/one'})
  h.bar.children[0].children.push({...h.newItem,id:'another',title:'Private',url:'https://private.invalid/two'})
  await assert.rejects(h.boot().sync(),/重新核对/)
  const plan=await h.preview()
  assert.equal(plan.relink.privateNodes,5)
  assert.equal(plan.relink.uploads.length,1)
  await h.apply(plan.token)
  await h.boot().sync()
  assert(h.local.privateIndex.ids.includes('local-only'))
  assert(h.local.privateIndex.ids.includes('another'))
  assert.equal(h.db.nodes.some(n=>n.url.includes('private.invalid')),false)
})
