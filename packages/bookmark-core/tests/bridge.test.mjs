import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Bridge} from '../src/index.ts'
import {findNode,roots} from '../src/index.ts'

const clone=x=>JSON.parse(JSON.stringify(x))
const folder=(id,title,children=[])=>({id,title,syncing:false,children})
const link=(id,title)=>({id,title,url:'https://example.org/'+id,syncing:false})
const node=(id,title,spaceId='home',parentId=null,sort=1)=>({
  id,title,spaceId,parentId,sort,type:'bookmark',url:'https://example.org/'+id,deletedAt:null
})
const branch=(id,...args)=>({...node(id,...args),type:'folder',url:''})

function harness(){
  let index=100
  const fixed={...link('9','固定'),url:'file:///local'}
  const bar={...folder('1','书签栏',[fixed,folder('3','开发',[link('4','GitLab')]),link('5','飞书')]),folderType:'bookmarks-bar'}
  const other={...folder('2','其他',[folder('6','Yopo')]),folderType:'other'}
  const tree=[folder('0','root',[bar,other])]
  const db={status:'committed',applied:[],revision:1,backups:[],wire:[],spaces:[{id:'work',name:'工作'},{id:'home',name:'家庭'}],
    nodes:[node('a','NAS'),branch('b','影音','home',null,2),node('c','音乐','home','b')]}
  const local={}
  const storage={
    get:async keys=>Object.fromEntries([keys].flat().filter(k=>local[k]!==undefined).map(k=>[k,clone(local[k])])),
    set:async update=>Object.assign(local,clone(update))
  }
  const lookup=id=>findNode(tree,id)
  const calls=[]
  const api={
    async getTree(){ return clone(tree) },
    async move(id,{parentId}){
      calls.push('move')
      const target=lookup(parentId)
      const item=lookup(id)
      assert.equal(item.syncing,target.syncing,'cross-store move')
      assert.equal(item.source,target.source,'cross-browser move')
      const parent=lookup(item.parentId)
      parent.children.splice(parent.children.indexOf(item),1)
      target.children.push(item)
      item.parentId=parentId
      return clone(item)
    },
    async update(id,fields){
      calls.push('update')
      return clone(Object.assign(lookup(id),fields))
    },
    async create({parentId,title,url}){
      calls.push('create')
      const id=String(++index)
      const parent=lookup(parentId)
      const item={...(url ? {...link(id,title),url} :folder(id,title)),parentId,syncing:parent.syncing}
      if(parent.source) item.source=parent.source
      if(!Object.hasOwn(parent,'syncing')) delete item.syncing
      lookup(parentId).children.push(item)
      return clone(item)
    }
  }
  function hydrate(n) {
    for(const c of n.children||[]) {
      c.parentId=n.id
      hydrate(c)
    }
  }
  hydrate(tree[0])
  const send=async msg=>{
    switch (msg.action) {
      case 'state': {
        const {offset}=msg
        return clone({ok:true,revision:db.revision,spaces:db.spaces,
          nodes:db.nodes.slice(offset,offset+2),nextOffset:offset+2<db.nodes.length?offset+2:null})
      }
      case 'apply':
        db.wire.push(msg.id)
        if(db.status==='committed'&&!db.applied.includes(msg.id)){
          db.applied.push(msg.id)
          for(const {after,before} of msg.changes){
            if(!before)db.nodes.push(clone(after))
            else {
              const old=db.nodes.find(r=>r.id===after.id)
              for(const k of Object.keys(after)) if(after[k]!==before[k])old[k]=after[k]
            }
          }
          db.revision++
        }
        if(db.failAfterWrite) throw Error('断连')
        return {ok:true,status:db.status}
      case 'backup':
        if(db.backupFailed)return {ok:false,error:'无法备份'}
        db.backups.push(clone(msg))
        return {ok:true}
    }
    throw Error('unexpected action')
  }
  const boot=()=>new Bridge({storage,api,send})
  const bridge=boot()
  const enable=async()=>{
    const {token}=await bridge.preview()
    await bridge.bind({token,active:'work',selected:['3','5']})
  }
  return {api,boot,bridge,db,tree,local,lookup,bar,other,calls,enable}
}

test('explicit opt-in, unsupported fixed item, collision with same title; no write if backup fails',async()=>{
  const h=harness()
  const preview=await h.bridge.preview()
  assert.equal(preview.items[0].allowed,false)
  assert.equal(h.calls.length,0)
  h.db.backupFailed=true
  await assert.rejects(h.enable(),/备份/)
  assert.equal(h.calls.length,0)
  h.db.backupFailed=false
  await h.enable()
  assert.notEqual(h.local.binding.store,'6')
  assert.equal(h.db.backups[0].reason,'initial')
  assert.equal(h.db.nodes.length,6)
  assert(!h.db.nodes.some(n=>n.title==='固定'))
  assert.equal(h.local.binding.links.length,6)
})

test('native round trip preserves IDs, nesting, order and fixed item with zero daemon mutations',async()=>{
  const h=harness()
  await h.enable()
  const before=clone(h.tree)
  const applied=h.db.applied.length
  h.calls.length=0
  await h.bridge.switchTo('home')
  assert.deepEqual(h.bar.children.map(n=>n.title),['固定','NAS','影音'])
  const dev=h.lookup('3')
  assert.equal(dev.children[0].id,'4')
  await h.bridge.switchTo('work')
  await h.bridge.sync()
  assert.deepEqual(h.tree,before)
  assert.deepEqual(h.calls,Array(8).fill('move'))
  assert.equal(h.db.applied.length,applied)
  assert.deepEqual(h.db.backups.map(b=>b.reason),['initial','switch','switch'])
})

for(const timing of ['before','after']){
  for(let stop=1;stop<=4;stop++){
    test('restart '+timing+' move '+stop+' is idempotent',async()=>{
      const h=harness()
      await h.enable()
      const move=h.api.move
      let i=0
      h.api.move=async(...args)=>{
        i++
        if(i===stop && timing==='before')throw Error('掉电')
        await move(...args)
        if(i===stop && timing==='after')throw Error('掉电')
      }
      await assert.rejects(h.bridge.switchTo('home'),/掉电/)
      assert.equal(h.local.binding.active,'work')
      assert.equal(h.local.progress.done,stop-1)
      h.api.move=move
      await h.boot().sync()
      assert.equal(h.local.binding.active,'home')
      assert.equal(h.local.job,null)
      assert.equal(h.calls.filter(s=>s==='move').length,4)
      assert.deepEqual(h.bar.children.map(n=>n.title),['固定','NAS','影音'])
    })
  }
}

test('new user item during a switch stops uncommitted work; never overwritten',async()=>{
  const h=harness()
  await h.enable()
  const move=h.api.move
  h.api.move=async (...args)=>{
    await move(...args)
    h.bar.children.push(link('77','用户刚添加'))
  }
  await assert.rejects(h.bridge.switchTo('home'),/发生变化/)
  await assert.rejects(h.boot().sync(),/发生变化/)
  assert.equal(h.local.binding.active,'work')
  assert.equal(h.lookup('77').title,'用户刚添加')
  assert(h.local.switchBackup)
  assert.equal(h.db.applied.length,1)
})

test('root disappears or starts syncing: pause without deleting any remote node',async()=>{
  const h=harness()
  await h.enable()
  h.bar.syncing=true
  await assert.rejects(h.bridge.sync(),/本地/)
  h.bar.syncing=false
  h.other.children.pop()
  await assert.rejects(h.bridge.sync(),/存放目录/)
  assert.equal(h.db.applied.length,1)
  assert(h.db.nodes.every(n=>n.deletedAt===null))
  delete h.bar.syncing
  assert.throws(()=>roots(h.tree),/本地/)
})

function addAccount(h,only=false){
  const bar={...folder('21','书签栏',[folder('23','账户目录',[link('24','账户网页')]),link('25','账户链接')]),folderType:'bookmarks-bar'}
  const other={...folder('22','其他'),folderType:'other'}
  function setScope(n,parentId){
    n.parentId=parentId
    n.syncing=true
    for(const child of n.children||[])setScope(child,n.id)
  }
  setScope(bar,'0')
  setScope(other,'0')
  if(only) h.tree[0].children=[]
  h.tree[0].children.unshift(bar,other)
  return {bar,other}
}

// The original account and the replacement local roots do not share IDs.
async function loseAccount({restored=false,managed=false,legacy=false}={}){
  const h=harness()
  h.db.nodes=[]
  const account=addAccount(h,true)
  account.bar.children[0].children[0].title="User's link"
  account.bar.children[1].url=account.bar.children[0].children[0].url
  const {token}=await h.bridge.preview('account')
  await h.bridge.bind({token,active:'work',selected:managed?['25']:[],allowAccount:true})
  if(legacy)delete h.local.fixedBackup
  h.bar.children=restored ? [
    folder('31','账户目录',[{...link('32','User&#x27;s link'),url:account.bar.children[0].children[0].url,parentId:'31'}]),
    {...link('33','账户链接'),url:account.bar.children[1].url},
  ]:[]
  for(const n of h.bar.children)n.parentId=h.bar.id
  h.other.children=[]
  h.tree[0].children=[h.bar,h.other]
  h.calls.length=0; h.db.applied.length=0; h.db.wire.length=0
  return {...h,account}
}

test('account loss pauses before processing events, and restored HTML is relinked without uploads',async()=>{
  const h=await loseAccount({restored:true,legacy:true})
  const old=clone(h.local.binding), before=clone(h.bar),backup=clone(h.local.initialBackup)
  await assert.rejects(h.bridge.sync({wake:false}),/账户/)
  assert.equal(h.local.paused,true)
  assert.equal((await h.boot().checkSource()).canMigrate,true)
  const plan=await h.boot().localMigration.preview()
  assert.equal(plan.fixedCount,2)
  assert.equal(plan.restoreCount,0)
  for(const args of [[plan.token,false],['wrong',true],[plan.token,'true']])
    await assert.rejects(h.bridge.localMigration.confirm(...args))
  assert.deepEqual(h.calls,[])
  await h.boot().localMigration.confirm(plan.token,true)
  assert.deepEqual(h.calls,Array(4).fill('create'))
  assert.deepEqual(h.local.initialBackup,backup)
  assert.deepEqual(h.local.migrationBackup.old,old)
  assert.equal(h.local.binding.clientId,old.clientId)
  assert.equal(h.local.binding.scope,'local')
  assert.deepEqual(h.local.binding.fixed,['31','33'])
  assert.equal(h.local.paused,true)
  await assert.rejects(h.bridge.localMigration.confirm(plan.token,true))
  await h.boot().sync()
  await h.bridge.switchTo('home')
  await h.bridge.switchTo('work')
  assert.deepEqual(h.bar,before)
  assert.deepEqual(h.db.wire,[])
  assert.deepEqual(h.local.outbox,[])
})

test('empty local bar only gets fixed subtrees, then managed nodes are projected once on resume',async()=>{
  const h=await loseAccount({managed:true})
  await h.bridge.checkSource()
  const plan=await h.bridge.localMigration.preview()
  assert.equal(plan.restoreCount,1)
  assert.equal(plan.managedCount,1)
  await h.bridge.localMigration.confirm(plan.token,true)
  assert.equal(h.local.paused,true)
  assert.equal(h.bar.children.length,1)
  assert.equal(h.bar.children[0].children[0].title,"User's link")
  assert.equal(h.local.binding.links.length,0)
  await h.boot().sync()
  await h.boot().sync()
  assert.deepEqual(h.bar.children.map(n=>n.title),['账户目录','账户链接'])
  assert.deepEqual(h.db.wire,[])
  assert.equal(h.local.binding.links.length,1)
})

test('a change between preview and confirmation blocks migration and preserves old binding',async()=>{
  for(const mutate of [
    h=>h.bar.children.push(link('1000','new')),
    h=>h.tree[0].children.push(h.account.bar,h.account.other),
    h=>h.db.revision++,
    h=>h.db.backupFailed=true,
    h=>h.local.outbox.push({id:'pending'}),
  ]){
    const h=await loseAccount()
    await h.bridge.checkSource()
    const {token}=await h.bridge.localMigration.preview()
    mutate(h)
    await assert.rejects(h.bridge.localMigration.confirm(token,true))
    assert.deepEqual(h.calls,[])
    assert.equal(h.local.binding.scope,'account')
    assert.equal(h.local.paused,true)
  }
})

test('partial imports, different hierarchy, duplicates and outstanding work are never auto-adopted',async()=>{
  for(const mutate of [
    h=>h.bar.children.pop(),
    h=>h.bar.children.reverse(),
    h=>h.bar.children[0].children[0].url='https://other.test/',
    h=>h.bar.children[1].title='unexpected',
    h=>h.other.children.push(folder('55','Yopo')),
    h=>h.local.outbox.push({id:'pending'}),
    h=>h.local.job={type:'switch'},
    h=>h.local.missing=[node('a','title')],
    h=>h.tree[0].children.push(h.account.other),
  ]){
    const h=await loseAccount({restored:true})
    mutate(h)
    const before=clone(h.local)
    await h.bridge.checkSource()
    await assert.rejects(h.bridge.localMigration.preview())
    assert.deepEqual(h.calls,[])
    assert.deepEqual(h.local,{...before,paused:true})
  }
})

test('each recorded migration prefix can be resumed with a new preview, never duplicate a folder',async()=>{
  for(let stop=1;stop<=7;stop++){
    const h=await loseAccount()
    await h.bridge.checkSource()
    const {token}=await h.bridge.localMigration.preview()
    const create=h.api.create
    let k=0
    h.api.create=async fields=>{
      if(++k===stop)throw Error('interrupted')
      return create(fields)
    }
    await assert.rejects(h.bridge.localMigration.confirm(token,true),/interrupted/)
    assert.equal(h.local.binding.scope,'account')
    assert.equal(h.local.paused,true)
    const migration=h.boot().localMigration
    const preview=await migration.preview()
    await migration.confirm(preview.token,true)
    assert.equal(h.calls.length,7)
    assert.equal(h.other.children.length,1)
    assert.deepEqual(h.bar.children.map(n=>n.title),['账户目录','账户链接'])
    assert.deepEqual(h.db.wire,[])
  }
})

test('lost creation acknowledgement cannot cause a duplicate write',async()=>{
  const h=await loseAccount()
  await h.bridge.checkSource()
  const {token}=await h.bridge.localMigration.preview()
  const create=h.api.create
  h.api.create=async fields=>{await create(fields);throw Error('lost response')}
  await assert.rejects(h.bridge.localMigration.confirm(token,true))
  await assert.rejects(h.boot().localMigration.preview())
  assert.deepEqual(h.calls,['create'])
  assert.equal(h.local.binding.scope,'account')
  assert.equal(h.local.paused,true)
})

test('account-only preview is read-only; account writes require explicit confirmation',async()=>{
  const h=harness()
  addAccount(h,true)
  const view=await h.bridge.preview()
  assert.equal(view.scope,'account')
  assert.deepEqual(view.choices,[{scope:'account',count:2}])
  assert.deepEqual(view.items.map(i=>[i.id,i.allowed]),[['23',true],['25',true]])
  const opts={token:view.token,active:'work',selected:['23','25']}
  for(const args of [opts,{...opts,allowAccount:false},{...opts,allowAccount:'true'}]) {
    await assert.rejects(h.bridge.bind(args))
  }
  assert.equal(h.local.binding,undefined)
  assert.deepEqual(h.calls,[])
  assert.deepEqual(h.db.applied,[])
  assert.deepEqual(h.db.backups,[])
})

test('two stores default to local, explicit account round trip leaves local roots untouched',async()=>{
  const h=harness()
  const {bar}=addAccount(h)
  const localBefore=clone([h.bar,h.other])
  const view=await h.bridge.preview()
  assert.equal(view.scope,'local')
  assert.deepEqual(view.choices,[{scope:'local',count:3},{scope:'account',count:2}])
  assert.deepEqual(view.items.map(n=>n.id),['9','3','5'])
  const account=await h.bridge.preview('account')
  assert.equal(account.scope,'account')
  assert.deepEqual(account.items.map(n=>n.id),['23','25'])
  await h.bridge.bind({token:account.token,active:'work',selected:['23','25'],allowAccount:true})
  assert.equal(h.local.binding.scope,'account')
  assert.equal(h.local.binding.bar,'21')
  assert.equal(h.local.binding.other,'22')
  assert.equal(h.lookup(h.local.binding.store).syncing,true)
  const before=clone(h.tree)
  h.calls.length=0
  await h.bridge.switchTo('home')
  assert.deepEqual(bar.children.map(n=>n.title),['NAS','影音'])
  await h.boot().switchTo('work')
  assert.deepEqual(h.tree,before)
  assert.deepEqual(h.calls,Array(8).fill('move'))
  assert.deepEqual([h.bar,h.other],localBefore)
  assert.equal(h.db.applied.length,1)
})

test('existing binding without a scope stays local even after an account appears',async()=>{
  const h=harness()
  await h.enable()
  assert.equal(h.local.binding.scope,'local')
  delete h.local.binding.scope
  const account=addAccount(h)
  const before=clone(account)
  await h.boot().switchTo('home')
  assert.deepEqual(h.bar.children.map(n=>n.title),['固定','NAS','影音'])
  assert.deepEqual(account,before)
  h.tree[0].children=[account.bar,account.other]
  const writes=h.calls.length
  await assert.rejects(h.boot().sync())
  assert.equal(h.calls.length,writes)
  assert.equal(h.db.applied.length,1)
})

test('scope mismatch between preview and bind blocks all writes',async()=>{
  const h=harness()
  const {bar,other}=addAccount(h,true)
  const {token}=await h.bridge.preview('account')
  bar.syncing=other.syncing=false
  await assert.rejects(h.bridge.bind({token,active:'work',selected:['23'],allowAccount:true}))
  assert.deepEqual(h.calls,[])
  assert.deepEqual(h.db.backups,[])
})

test('account subtree cannot silently migrate to a local writable scope',async()=>{
  const h=harness()
  const {bar}=addAccount(h,true)
  const {token}=await h.bridge.preview('account')
  await h.bridge.bind({token,active:'work',selected:['23','25'],allowAccount:true})
  const writes=h.calls.length
  h.lookup('24').syncing=false
  await assert.rejects(h.boot().switchTo('home'))
  h.lookup('24').syncing=true
  bar.syncing=false
  await assert.rejects(h.boot().sync())
  assert.equal(h.calls.length,writes)
  assert.equal(h.db.applied.length,1)
})

for(const [label,alter] of [
  ['root missing syncing',h=>{delete h.other.syncing}],
  ['root missing folderType',h=>{delete h.bar.folderType}],
  ['managed other folder',h=>{h.other.unmodifiable='managed'}],
  ['duplicate local bars',h=>h.tree[0].children.push({...folder('71','书签栏'),folderType:'bookmarks-bar'})],
  ['mixed local bar and account other',h=>{h.other.syncing=true}],
  ['duplicate account others',h=>{
    addAccount(h,true)
    h.tree[0].children.push({...folder('72','其他'),folderType:'other',syncing:true})
  }]
]){
  test('unsafe store is never selected: '+label,async()=>{
    const h=harness()
    alter(h)
    await assert.rejects(h.bridge.preview())
    assert.deepEqual(h.calls,[])
    assert.equal(h.local.binding,undefined)
  })
}

test('two offline edits get offered in FIFO order and remain until a committed acknowledgement',async()=>{
  const h=harness()
  await h.enable()
  h.db.status='queued'
  const home=h.local.binding.spaces[1].folder
  await h.api.create({parentId:home,title:'家庭新增',url:'https://h.example/'})
  await assert.rejects(h.bridge.sync({wake:false}),/暂存/)
  h.lookup('4').title='新标题'
  await assert.rejects(h.boot().sync({wake:false}),/暂存/)
  const ids=h.local.outbox.map(o=>o.id)
  assert.equal(ids.length,2)
  assert.deepEqual(h.db.wire.slice(-2),ids)
  h.db.status='committed'
  await h.boot().sync()
  assert.deepEqual(h.db.applied.slice(-2),ids)
  assert.equal(h.local.outbox.length,0)
  assert.equal(h.db.nodes.find(n=>n.title==='家庭新增').spaceId,'home')
  assert.equal(h.db.nodes.find(n=>n.title==='新标题').spaceId,'work')
})

test('write acknowledged on retry only, preserving the operation ID',async()=>{
  const h=harness()
  await h.enable()
  h.db.failAfterWrite=true
  h.lookup('5').title='修改飞书'
  await assert.rejects(h.bridge.sync(),/断连/)
  assert.equal(h.local.outbox.length,1)
  h.db.failAfterWrite=false
  await h.boot().sync()
  assert.equal(h.db.applied.length,2)
  assert.equal(h.db.wire[1],h.db.wire[2])
})

test('native removal needs matching confirmation; remote trash archives subtree',async()=>{
  const h=harness()
  await h.enable()
  h.bar.children.splice(1,1)
  await assert.rejects(h.bridge.sync(),/缺失/)
  assert.equal(h.db.applied.length,1)
  await assert.rejects(h.bridge.sync({approved:['wrong']}),/缺失/)
  await h.bridge.sync({approved:h.local.missing.map(n=>n.id)})
  assert.equal(h.db.nodes.filter(n=>n.deletedAt).length,2)
  h.db.nodes.filter(n=>['b','c'].includes(n.id)).forEach(n=>{n.deletedAt=42})
  await h.bridge.sync()
  const archived=h.lookup(h.local.binding.archive)
  assert.equal(archived.children[0].children[0].title,'音乐')
})

test('remote additions, edits, moves and reorder converge without echo',async()=>{
  const h=harness()
  await h.enable()
  h.db.nodes.find(n=>n.id==='a').title='家用 NAS'
  h.db.nodes.find(n=>n.id==='c').parentId=null
  h.db.nodes.find(n=>n.id==='c').sort=0
  h.db.nodes.push(node('d','照片','home','b'))
  await h.bridge.sync()
  const home=h.lookup(h.local.binding.spaces[1].folder)
  assert.deepEqual(home.children.map(n=>n.title),['音乐','家用 NAS','影音'])
  assert.equal(home.children[2].children[0].title,'照片')
  await h.bridge.sync()
  assert.equal(h.db.applied.length,1)
})

function firefox(){
  const h=harness()
  const markFirefox=node=>{
    node.source='firefox'
    delete node.syncing
    for(const child of node.children??[]) markFirefox(child)
  }
  const separator={id:'divider',parentId:'1',title:'',unmodifiable:'separator'}
  h.bar.children.unshift(separator)
  markFirefox(h.tree[0])
  h.enable=async()=>{
    const {token}=await h.bridge.preview('firefox')
    await h.bridge.bind({token,active:'work',selected:['3','5'],allowFirefox:true})
  }
  return h
}

test('Firefox needs explicit confirmation independent of Chromium account consent',async()=>{
  const h=firefox()
  const view=await h.bridge.preview()
  assert.equal(view.scope,'firefox')
  assert.deepEqual(view.choices,[{scope:'firefox',count:4}])
  assert.deepEqual(view.items.map(n=>n.allowed),[false,false,true,true])
  for(const allowFirefox of [undefined,false,'true',1]){
    await assert.rejects(h.bridge.bind({
      token:view.token,active:'work',selected:['3'],allowAccount:true,allowFirefox
    }),/Firefox/)
  }
  await assert.rejects(h.bridge.bind({
    token:view.token,active:'work',selected:['divider'],allowFirefox:true
  }),/已选条目/)
  assert.equal(h.local.binding,undefined)
  assert.deepEqual(h.calls,[])
  assert.deepEqual(h.db.applied,[])
  assert.deepEqual(h.db.backups,[])
})

test('Firefox round trip preserves fixed separators and handles new toolbar separators',async()=>{
  const h=firefox()
  await h.enable()
  assert.equal(h.local.binding.scope,'firefox')
  const after={...h.lookup('divider'),id:'extra'}
  h.bar.children.splice(1,0,after)
  const before=clone(h.tree)
  h.calls.length=0
  await h.bridge.switchTo('home')
  assert.deepEqual(h.bar.children.map(n=>n.title),['','','固定','NAS','影音'])
  await h.boot().switchTo('work')
  assert.deepEqual(h.tree,before)
  assert.deepEqual(h.calls,Array(8).fill('move'))
  assert.equal(h.db.applied.length,1)
  assert(h.local.binding.links.every(l=>!['divider','extra'].includes(l.native)))
})

test('Firefox folder containing a separator is protected as a whole',async()=>{
  const h=firefox()
  h.lookup('3').children.push({...h.lookup('divider'),id:'inside',parentId:'3'})
  const view=await h.bridge.preview('firefox')
  assert.equal(view.items.find(i=>i.id==='3').allowed,false)
  await h.bridge.bind({token:view.token,active:'work',selected:['5'],allowFirefox:true})
  await h.bridge.switchTo('home')
  assert.equal(h.lookup('3').parentId,'1')
  assert.equal(h.lookup('inside').parentId,'3')
  assert(!h.db.nodes.some(n=>n.title==='GitLab'))
})

test('Firefox cannot be inferred from missing Chromium flags or mixed roots',async()=>{
  const h=harness()
  delete h.bar.syncing
  delete h.other.syncing
  await assert.rejects(h.bridge.preview('firefox'))
  h.bar.source='firefox'
  await assert.rejects(h.bridge.preview())
  h.other.source='firefox'
  h.other.syncing=true
  await assert.rejects(h.bridge.preview('firefox'))
  await assert.rejects(h.bridge.preview('account'))
  assert.deepEqual(h.calls,[])
})

test('Firefox rejects a subtree that changes store and never rebinds to Chromium',async()=>{
  const h=firefox()
  await h.enable()
  h.calls.length=0
  h.lookup('4').source='chromium'
  h.lookup('4').syncing=false
  await assert.rejects(h.boot().switchTo('home'),/范围/)
  h.bar.source=h.other.source='chromium'
  h.bar.syncing=h.other.syncing=false
  await assert.rejects(h.boot().sync(),/Firefox/)
  assert.equal(h.db.applied.length,1)
  assert.deepEqual(h.calls,[])
})

test('Firefox recovers after one native move completed before its acknowledgement',async()=>{
  const h=firefox()
  await h.enable()
  const move=h.api.move
  h.api.move=async(...args)=>{
    await move(...args)
    throw new Error('模拟重启')
  }
  await assert.rejects(h.bridge.switchTo('home'),/重启/)
  assert.equal(h.local.progress.done,0)
  h.api.move=move
  await h.boot().sync()
  assert.equal(h.local.binding.scope,'firefox')
  assert.equal(h.local.binding.active,'home')
  assert.deepEqual(h.bar.children.map(n=>n.title),['','固定','NAS','影音'])
  assert.equal(h.calls.filter(s=>s==='move').length,4)
})

test('legacy scope-less journal resumes an interrupted Chromium switch using original IDs',async()=>{
  const h=harness()
  await h.enable()
  const b=h.local.binding
  delete b.scope
  const [work,home]=b.spaces
  const clean=node=>node.children
    ? {title:node.title,id:node.id,children:node.children.map(clean)}
    : {title:node.title,id:node.id,url:node.url}
  const before=[b.bar,work.folder,home.folder,b.archive].map(id=>clean(h.lookup(id)))
  const steps=[
    {kind:'move',id:'3',parent:work.folder},
    {kind:'move',id:'5',parent:work.folder},
    ...h.lookup(home.folder).children.map(n=>({kind:'move',id:n.id,parent:b.bar})),
  ]
  h.local.job={before,steps,binding:clone({...b,active:'home'}),type:'switch',at:1234}
  h.local.progress={done:1,created:{}}
  h.local.switchBackup={before,binding:clone(b),at:1234}
  await h.api.move('3',{parentId:work.folder})
  await h.api.move('5',{parentId:work.folder})
  const untouched=clone(addAccount(h))
  h.calls.length=0
  await h.boot().sync()
  assert.equal(h.local.job,null)
  assert.equal(h.local.progress,null)
  assert.deepEqual(h.local.switchBackup.before,before)
  assert.equal(h.local.binding.active,'home')
  assert.deepEqual(h.calls,['move','move'])
  assert.deepEqual(h.bar.children.map(n=>n.title),['固定','NAS','影音'])
  assert.deepEqual([h.lookup('21'),h.lookup('22')],[untouched.bar,untouched.other])
  assert.equal(h.db.applied.length,1)
})

test('legacy scope-less outbox retries verbatim before any projection',async()=>{
  const h=harness()
  await h.enable()
  const b=h.local.binding
  delete b.scope
  const link=b.links.find(l=>l.native==='5')
  const before=clone(link.node)
  link.node.title=h.lookup('5').title='离线飞书'
  const request={action:'apply',id:'old-op',clientId:b.clientId,changes:[{before,after:clone(link.node)}]}
  h.local.outbox=[request]
  h.db.status='queued'
  await assert.rejects(h.boot().sync({wake:false}),/暂存/)
  assert.deepEqual(h.local.outbox,[request])
  h.db.status='committed'
  await h.boot().sync()
  assert.deepEqual(h.db.wire.slice(-2),['old-op','old-op'])
  assert.deepEqual(h.local.outbox,[])
  assert.equal(h.db.nodes.find(n=>n.id===before.id).title,'离线飞书')
})
