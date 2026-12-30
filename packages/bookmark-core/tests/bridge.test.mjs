import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Bridge} from '../src/index.ts'
import {findNode,roots,safeUrl} from '../src/index.ts'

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
    async move(id,{parentId,index}){
      calls.push('move')
      const target=lookup(parentId)
      const item=lookup(id)
      assert.equal(item.syncing,target.syncing,'cross-store move')
      assert.equal(item.source,target.source,'cross-browser move')
      const parent=lookup(item.parentId)
      parent.children.splice(parent.children.indexOf(item),1)
      target.children.splice(index ?? target.children.length,0,item)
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
        return clone({ok:true,revision:db.revision,spaces:db.spaces,transferVersion:db.transferVersion,publicConflict:db.publicConflict,
          nodes:db.nodes.slice(offset,offset+2),nextOffset:offset+2<db.nodes.length?offset+2:null})
      }
      case 'apply':
        db.wire.push(msg.id)
        if(msg.transfer && db.reject)return {ok:false,rejected:true,error:'存储目标不一致'}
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

test('switch-out removes overflow first, prepends to storage, and keeps the pinned prefix stable',async()=>{
  const h=harness()
  for(let i=0;i<45;i++) h.bar.children.push({...link('item'+i,'Page '+i),parentId:h.bar.id})
  const {token}=await h.bridge.preview()
  const selected=h.bar.children.slice(1).map(n=>n.id)
  await h.bridge.bind({token,active:'work',selected})
  const old=clone(h.tree)
  const folderId=h.local.binding.spaces.find(s=>s.id==='work').folder
  const moved=[], move=h.api.move
  h.api.move=async(id,dest)=>{
    if(dest.parentId===folderId){
      assert.equal(id,h.bar.children.at(-1).id)
      assert.equal(dest.index,0)
      moved.push(id)
    }
    return move(id,dest)
  }
  await h.bridge.switchTo('home')
  assert.deepEqual(moved,[...selected].reverse())
  assert.deepEqual(h.lookup(folderId).children.map(n=>n.id),selected)
  await h.boot().switchTo('work')
  assert.deepEqual(h.tree,old)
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

async function dual(){
  const h=harness()
  const account=addAccount(h)
  const view=await h.bridge.preview()
  const opts={token:view.token,active:'work',selected:['3','5','23','25']}
  await assert.rejects(h.bridge.bind(opts),/账户/)
  assert.equal(h.calls.length,0)
  await h.bridge.bind({...opts,allowAccount:true})
  return {...h,account,hide(){h.tree[0].children=[h.bar,h.other]},
    show(){h.tree[0].children=[account.bar,account.other,h.bar,h.other]}}
}

test('dual capture keeps native origin, maps a new child to its parent and projects a new root once',async()=>{
  const h=await dual()
  const b=h.local.binding
  assert.equal(b.links.length,6)
  assert.equal(b.peer.links.length,3)
  assert.equal(h.db.nodes.length,9)
  assert.equal(h.db.applied.length,1)
  h.db.nodes.push(node('new','remote root','work'),node('sub','account child','work',
    b.peer.links.find(l=>l.native==='23').node.id,5000))
  await h.bridge.sync()
  assert.equal(h.bar.children.filter(n=>n.title==='remote root').length,1)
  assert.equal(h.account.bar.children.filter(n=>n.title==='remote root').length,0)
  assert.equal(h.lookup('23').children.at(-1).title,'account child')
  await h.bridge.sync()
  assert.equal(h.db.applied.length,1)
  await h.api.create({parentId:h.account.bar.id,title:'new account',url:'https://a.test/'})
  await h.api.create({parentId:h.bar.id,title:'new local',url:'https://b.test/'})
  await h.bridge.sync()
  await h.bridge.sync()
  assert.equal(h.db.applied.length,2)
  assert.equal(h.db.nodes.length,13)
  assert.equal(h.local.binding.peer.links.at(-1).node.title,'new account')
  assert.equal(h.local.binding.links.filter(l=>l.node.title==='new account').length,0)
})

test('repeated Google toggles preserve both trees, even when the local active space changed',async()=>{
  const h=await dual()
  const account=clone(h.account),original=clone(h.tree)
  for(let i=0;i<3;i++){
    h.hide()
    await h.boot().switchTo('home')
    assert.equal(h.local.binding.accountOffline,true)
    assert.deepEqual(h.account,account)
    assert.deepEqual(h.bar.children.map(n=>n.title),['固定','NAS','影音'])
    h.show()
    await h.boot().sync()
    assert.equal(h.local.binding.peer.active,'home')
    await h.boot().switchTo('work')
    assert.deepEqual(h.tree,original)
    assert.equal(h.db.applied.length,1)
    assert.equal(h.db.nodes.length,9)
  }
})

test('root loss during a switch or while offline writes are pending pauses both sides until recovery',async()=>{
  const h=await dual()
  const move=h.api.move
  h.api.move=async(...args)=>{await move(...args);h.hide()}
  await assert.rejects(h.bridge.switchTo('home'))
  assert.equal(h.local.binding.active,'work')
  assert.equal(h.local.binding.peer.active,'work')
  const pending=clone(h.local.job)
  await assert.rejects(h.boot().sync(),/队列/)
  assert.equal(h.local.paused,true)
  assert.deepEqual(h.local.job,pending)
  h.api.move=move
  h.show()
  await h.boot().sync()
  assert.equal(h.local.binding.active,'home')
  assert.equal(h.local.binding.peer.active,'home')
  h.local.outbox=[{id:'unsent'}]
  h.hide()
  await assert.rejects(h.boot().sync(),/队列/)
  assert.deepEqual(h.local.outbox,[{id:'unsent'}])
  assert.equal(h.db.wire.length,1)
})

test('returning account with new IDs must match the complete snapshot and receive separate consent',async()=>{
  const h=await dual()
  h.hide()
  await h.bridge.sync()
  const rewrite=(n,p='0')=>{
    n.id='new-'+n.id
    n.parentId=p
    n.children?.forEach(child=>rewrite(child,n.id))
  }
  rewrite(h.account.bar);rewrite(h.account.other)
  h.show()
  const before=clone(h.tree)
  const issue=await h.bridge.checkSource()
  assert.equal(h.local.paused,true)
  assert.ok(issue.reconnectToken)
  await assert.rejects(h.bridge.reconnectAccount(issue.reconnectToken,false))
  h.account.bar.children[0].title='unexpected'
  assert.equal((await h.bridge.checkSource()).reconnectToken,undefined)
  await assert.rejects(h.bridge.reconnectAccount(issue.reconnectToken,true))
  h.account.bar.children[0].title='账户目录'
  await h.bridge.reconnectAccount(issue.reconnectToken,true)
  assert.equal(h.local.paused,true)
  assert.deepEqual(h.tree,before)
  await h.bridge.switchTo('home');await h.bridge.switchTo('work')
  assert.deepEqual(h.tree,before)
  assert.equal(h.db.wire.length,1)
})

test('later consent to add the other source leaves the original binding and offline state intact',async()=>{
  const h=harness()
  await h.enable()
  const old=clone(h.local.binding), backup=clone(h.local.initialBackup)
  const pair=addAccount(h)
  pair.bar.children[1].title='飞书'
  pair.bar.children[1].url=h.lookup('5').url
  assert.equal(await h.bridge.additionalSource(),'account')
  const preview=await h.bridge.previewAdditional()
  assert.equal(preview.joining,true)
  assert.equal(preview.items[1].protected,true)
  const opts={token:preview.token,active:'work',selected:['23']}
  await assert.rejects(h.bridge.bind(opts),/账户/)
  await assert.rejects(h.bridge.bind({...opts,allowAccount:true,selected:['25']}),/受保护/)
  assert.deepEqual(h.local.binding,old)
  await h.bridge.bind({...opts,allowAccount:true})
  assert.equal(h.local.binding.clientId,old.clientId)
  assert.deepEqual(h.local.binding.links,old.links)
  assert.deepEqual(h.local.initialBackup,backup)
  assert.deepEqual(h.local.binding.peer.fixed,['25'])
  assert.equal(h.db.nodes.filter(n=>n.title==='飞书').length,1)
})

test('interrupted dual onboarding resumes verified folder creation without creating duplicates',async()=>{
  const h=harness()
  addAccount(h)
  const {token}=await h.bridge.preview()
  const create=h.api.create
  h.api.create=async(fields)=>{
    if(h.calls.length===5) throw Error('interrupt')
    return create(fields)
  }
  await assert.rejects(h.bridge.bind({token,active:'work',selected:['5','25'],allowAccount:true}),/interrupt/)
  assert.equal(h.local.binding,undefined)
  assert.equal(h.local.joinJob.created.length,5)
  assert.equal(h.db.wire.length,0)
  h.api.create=create
  await h.boot().retryJoin()
  assert.equal(h.local.joinJob,null)
  assert.equal(h.local.binding.peer.active,'work')
  assert.equal(h.db.wire.length,1)
  assert.equal(h.db.nodes.length,5)
})

test('initial exact matches reuse existing daemon rows but same URLs at different paths stay distinct',async()=>{
  const h=harness()
  const {bar}=addAccount(h)
  const root=branch('server-folder','开发','work',null,1024)
  h.db.nodes.push(root,{...node('server-child','GitLab','work',root.id),url:h.lookup('4').url})
  bar.children[1].url=h.lookup('4').url
  const preview=await h.bridge.preview()
  await h.bridge.bind({token:preview.token,active:'work',selected:['3','25'],allowAccount:true})
  assert.equal(h.local.binding.links.find(l=>l.native==='3').node.id,root.id)
  assert.equal(h.local.binding.links.find(l=>l.native==='4').node.id,'server-child')
  assert.equal(h.db.nodes.filter(n=>n.url===h.lookup('4').url).length,2)
  assert.equal(h.db.nodes.filter(n=>n.title==='开发').length,1)
  await h.bridge.sync()
  assert.equal(h.db.wire.length,1)
})

function overlappingFolder(){
  const h=harness()
  const parent=branch('server-folder','开发','work',null,1024)
  const common={...node('common','GitLab','work',parent.id,1024),url:h.lookup('4').url}
  h.db.nodes=[parent,common,node('extra','Server only','work',parent.id,2048)]
  return h
}

test('partial folder needs explicit opt-in and confirmation before any provisioning',async()=>{
  const h=overlappingFolder()
  const before=clone(h.tree)
  const p=await h.bridge.preview()
  assert.deepEqual(p.folderMatches,[{id:'3',spaceId:'work',matched:2,browserOnly:0,spaceOnly:1,
    details:[{kind:'added',source:'space',path:'开发 / Server only',folder:false}],omitted:0}])
  for(const opts of [{selected:[]},{selected:[],confirmFolderMerge:true},{selected:['3']}]){
    await assert.rejects(h.bridge.bind({token:p.token,active:'work',...opts}),/同名目录/)
  }
  assert.deepEqual(h.calls,[])
  assert.deepEqual(h.db.backups,[])
  assert.deepEqual(h.db.wire,[])
  assert.deepEqual(h.tree,before)
  await h.bridge.bind({token:p.token,active:'work',selected:['3'],confirmFolderMerge:true})
  await h.bridge.sync()
  assert.deepEqual(h.db.wire,[])
  assert.deepEqual(h.bar.children.map(n=>n.id),['9','3','5'])
  assert.deepEqual(h.lookup('3').children.map(n=>n.title),['GitLab','Server only'])
  assert.deepEqual(h.local.binding.fixed,['9','5'])
  assert.equal(h.local.binding.links.find(l=>l.native==='4').node.id,'common')
})

test('nested partial join appends only new descendants, preserving existing sort and repeated occurrences',async()=>{
  const h=overlappingFolder()
  const subgroup=branch('nested','社区','work','server-folder',3000)
  const original={...node('old','GitLab','work','nested',50),url:h.lookup('4').url}
  h.db.nodes.push(subgroup,original,node('cloud','Remote','work','nested',68))
  const local=await h.api.create({parentId:'3',title:'社区'})
  const a=await h.api.create({parentId:local.id,title:'Local',url:'https://example.org/local'})
  const b=await h.api.create({parentId:local.id,title:'GitLab',url:original.url})
  const c=await h.api.create({parentId:local.id,title:'GitLab',url:original.url})
  const before=clone(h.db.nodes)
  const p=await h.bridge.preview()
  const {details,...counts}=p.folderMatches[0]
  assert.deepEqual(counts,{id:'3',spaceId:'work',matched:4,browserOnly:2,spaceOnly:2,omitted:0})
  assert.deepEqual(details.map(d=>[d.source,d.path]),[
    ['browser','开发 / 社区 / Local'],['browser','开发 / 社区 / GitLab'],
    ['space','开发 / Server only'],['space','开发 / 社区 / Remote'],
  ])
  await h.bridge.bind({token:p.token,active:'work',selected:['3'],confirmFolderMerge:true})
  assert.deepEqual(h.db.nodes.slice(0,before.length),before)
  assert.deepEqual(h.db.nodes.slice(before.length).map(n=>[n.title,n.parentId]),[['Local','nested'],['GitLab','nested']])
  assert.deepEqual(h.lookup(local.id).children.map(n=>n.title),['GitLab','Remote','Local','GitLab'])
  assert.deepEqual(h.lookup(local.id).children.filter(n=>n.title!=='Remote').map(n=>n.id),[b.id,a.id,c.id])
  assert.equal(h.db.wire.length,1)
  await h.bridge.switchTo('home')
  await h.boot().switchTo('work')
  await h.bridge.sync()
  assert.equal(h.db.wire.length,1)
  assert.equal(h.lookup(local.id).children.length,4)
  assert.equal(h.lookup('3').children.length,3)
  assert.equal(h.lookup('5').parentId,'1')
})

test('a partially overlapping folder never claims a shared, ambiguous or cross-source tree',async()=>{
  for(const [reason,edit] of [
    ['shared',h=>{upgrade(h);h.db.nodes.forEach(n=>n.spaceId='public')}],
    ['ambiguous',h=>h.db.nodes.push(branch('again','开发','work'))],
    ['ambiguous',h=>{addAccount(h).bar.children[0].title='开发'}],
    ['ambiguous',h=>{h.lookup('4').title='Different title, same URL'}],
    ['protected',h=>{h.lookup('4').unmodifiable='managed'}],
  ]){
    const h=overlappingFolder()
    edit(h)
    const p=await h.bridge.preview()
    assert.equal(p.folderMatches[0].conflict,reason)
    assert(p.folderMatches[0].details.some(d=>d.kind==='conflict'&&d.path.startsWith('开发')))
    await assert.rejects(h.bridge.bind({token:p.token,active:'work',selected:[],allowAccount:true,confirmFolderMerge:true}),/同名目录/)
    assert.deepEqual(h.calls,[])
    assert.deepEqual(h.db.backups,[])
    assert.deepEqual(h.db.wire,[])
  }
})

test('folder detail limits preserve counts for both sides and never include login fields from titles',async()=>{
  const h=overlappingFolder()
  const title='Git https://example-user:private-value@internal.invalid/'
  h.lookup('3').title=title
  h.db.nodes[0].title=title
  for(let i=0;i<42;i++){
    await h.api.create({parentId:'3',title:'Local '+i+' '+title,url:'https://local.example/'+i})
    h.db.nodes.push(node('server'+i,'Server '+i+' '+title,'work','server-folder',i+3000))
  }
  const p=await h.bridge.preview()
  const [match]=p.folderMatches
  assert.equal(match.details.length,20)
  assert.equal(match.omitted,65)
  assert.equal(match.details.length+match.omitted,match.browserOnly+match.spaceOnly)
  assert.equal(match.details.filter(d=>d.source==='space').length,10)
  assert(!JSON.stringify(p).includes('example-user'))
  assert(!JSON.stringify(p).includes('private-value'))
  assert(match.details[0].path.includes('https://internal.invalid/'))
  assert.equal(h.lookup('3').title,title)
  assert.equal(h.db.nodes[0].title,title)
})

test('folder preview identifies order-only differences and applies no server mutations',async()=>{
  const h=overlappingFolder()
  const last=h.db.nodes.at(-1)
  await h.api.create({parentId:'3',title:last.title,url:last.url})
  h.lookup('3').children.reverse()
  const p=await h.bridge.preview()
  assert.deepEqual(p.folderMatches[0].details,[{source:'browser',kind:'order',path:'开发',folder:true}])
  await h.bridge.bind({token:p.token,active:'work',selected:['3'],confirmFolderMerge:true})
  assert.deepEqual(h.db.wire,[])
  assert.deepEqual(h.lookup('3').children.map(n=>n.title),['GitLab','Server only'])
})

test('unrelated folders with a common name stay separate after review, never merged by title',async()=>{
  const h=overlappingFolder()
  h.lookup('4').url='https://example.org/different'
  const p=await h.bridge.preview()
  assert.equal(p.folderMatches[0].conflict,'unrelated')
  await assert.rejects(h.bridge.bind({token:p.token,active:'work',selected:[]}),/同名目录/)
  await h.bridge.bind({token:p.token,active:'work',selected:[],confirmFolderMerge:true})
  assert.equal(h.bar.children.filter(n=>n.title==='开发').length,2)
  assert.deepEqual(h.lookup('3').children.map(n=>n.id),['4'])
  assert.deepEqual(h.db.wire,[])
})

test('folder merge cannot proceed with a stale preview or existing Yopo store',async()=>{
  for(const mode of ['server','native','store']){
    const h=overlappingFolder()
    if(mode==='store')h.lookup('6').children.push({...folder('37','本机存档'),parentId:'6'})
    const p=await h.bridge.preview()
    if(mode==='store')assert.equal(p.existingStore,true)
    if(mode==='server')h.db.revision++
    if(mode==='native')h.lookup('4').title='changed'
    await assert.rejects(h.bridge.bind({token:p.token,active:'work',selected:['3'],confirmFolderMerge:true}),/重新预览|已有 Yopo 管理目录/)
    assert.deepEqual(h.calls,[])
    assert.deepEqual(h.db.wire,[])
    assert.deepEqual(h.db.backups,[])
  }
})

test('an interrupted partial join resumes with the original links and retries only the additional rows',async()=>{
  const h=overlappingFolder()
  await h.api.create({parentId:'3',title:'Client only',url:'https://local.example/'})
  const p=await h.bridge.preview()
  const create=h.api.create
  h.api.create=async fields=>{
    if(h.local.joinJob.created.length===2)throw Error('interrupt')
    return create(fields)
  }
  await assert.rejects(h.bridge.bind({token:p.token,active:'work',selected:['3'],confirmFolderMerge:true}),/interrupt/)
  h.api.create=create
  h.db.failAfterWrite=true
  await assert.rejects(h.boot().retryJoin(),/断连/)
  h.db.failAfterWrite=false
  await h.boot().sync()
  await h.boot().sync()
  assert.deepEqual(h.db.wire,[h.db.applied[0],h.db.applied[0]])
  assert.equal(h.db.nodes.length,4)
  assert.deepEqual(h.lookup('3').children.map(n=>n.title),['GitLab','Server only','Client only'])
})

test('a private exact folder that diverges later cannot cause a second full native tree',async()=>{
  const h=overlappingFolder()
  const extra=h.db.nodes.pop()
  const p=await h.bridge.preview()
  await h.bridge.bind({token:p.token,active:'work',selected:[]})
  const before=clone(h.tree)
  h.db.nodes.push(extra);h.db.revision++
  await assert.rejects(h.bridge.sync(),/固定目录/)
  assert.deepEqual(h.tree,before)
  assert.deepEqual(h.db.wire,[])
})

test('an unselected partial folder stays private while other spaces sync and only its destination is blocked',async()=>{
  const h=overlappingFolder()
  h.db.nodes.push({...node('chat','飞书','work',null,2048),url:h.lookup('5').url})
  h.db.spaces.push({id:'study',name:'学习'})
  const {token}=await h.bridge.preview()
  await h.bridge.bind({token,active:'home',selected:[]})
  const parked=h.local.binding.spaces.find(s=>s.id==='work').folder
  await h.boot().sync()
  assert.deepEqual(h.lookup(parked).children,[])
  assert.deepEqual(h.local.binding.links,[])
  await h.api.create({parentId:h.bar.id,title:'Home item',url:'https://home.invalid/'})
  const before=clone(h.tree), operations=h.calls.length, backups=h.db.backups.length
  await assert.rejects(h.boot().switchTo('work'),/固定目录/)
  assert.deepEqual(h.tree,before)
  assert.equal(h.local.binding.active,'home')
  assert.deepEqual(h.db.wire,[])
  assert.equal(h.calls.length,operations)
  assert.equal(h.db.backups.length,backups)
  await h.bridge.sync()
  assert.equal(h.db.nodes.at(-1).spaceId,'home')
  await h.bridge.switchTo('study')
  await h.bridge.switchTo('home')
  assert.deepEqual(h.lookup(parked).children,[])
  assert.equal(h.db.wire.length,1)
  h.lookup('3').title='私人目录'
  await h.boot().switchTo('work')
  assert.equal(h.bar.children.filter(n=>n.title==='开发').length,1)
  assert.deepEqual(h.lookup('3').children.map(n=>n.id),['4'])
  assert(!h.local.binding.links.some(l=>['3','4'].includes(l.native)))
  assert.equal(h.db.wire.length,1)
})

test('an older already-mapped parked tree is never discarded, adopted or exposed beside its partial private copy',async()=>{
  const h=overlappingFolder()
  h.lookup('3').title='私人目录'
  const {token}=await h.bridge.preview()
  await h.bridge.bind({token,active:'home',selected:[]})
  const links=clone(h.local.binding.links)
  assert.equal(links.length,3)
  h.lookup('3').title='开发'
  const before=clone(h.tree)
  await h.boot().sync()
  await assert.rejects(h.boot().switchTo('work'),/固定目录/)
  assert.deepEqual(h.tree,before)
  assert.deepEqual(h.local.binding.links,links)
  assert.deepEqual(h.db.wire,[])
  assert(h.db.nodes.every(n=>n.deletedAt===null))
})

test('an exact fixed tree suppresses a hidden copy without blocking either space or changing ownership',async()=>{
  const h=overlappingFolder()
  h.db.nodes.pop()
  const {token}=await h.bridge.preview()
  await h.bridge.bind({token,active:'home',selected:[]})
  const before=clone(h.tree)
  await h.boot().switchTo('work')
  assert.equal(h.local.binding.active,'work')
  await h.boot().switchTo('home')
  assert.deepEqual(h.tree,before)
  assert.deepEqual(h.local.binding.links,[])
  assert.deepEqual(h.db.wire,[])
})

test('a private account folder blocks an overlapping local destination and a later shared copy before upload',async()=>{
  const h=overlappingFolder()
  const account=addAccount(h)
  h.lookup('3').title='本机目录'
  h.lookup('23').title='开发'
  h.lookup('24').url=h.lookup('4').url
  h.lookup('24').title='GitLab'
  const {token}=await h.bridge.preview()
  await h.bridge.bind({token,active:'home',selected:[],allowAccount:true})
  const parked=h.local.binding.spaces.find(s=>s.id==='work').folder
  assert.deepEqual(h.lookup(parked).children,[])
  const before=clone(account)
  await assert.rejects(h.boot().switchTo('work'),/固定目录/)
  h.db.transferVersion=1
  h.db.spaces.push({id:'public',name:'公共空间'})
  for(const node of h.db.nodes)node.spaceId='public'
  h.db.revision++
  await h.api.create({parentId:h.bar.id,title:'Only here',url:'https://private.invalid/'})
  await assert.rejects(h.boot().switchTo('work'),/固定目录/)
  assert.deepEqual(account,before)
  assert.equal(h.local.binding.active,'home')
  assert.deepEqual(h.db.wire,[])
})

test('an account folder arriving incrementally remains protected while Chrome populates it',async()=>{
  const h=await dual()
  const {id}=await h.api.create({parentId:h.account.bar.id,title:'开发'})
  await h.bridge.sync()
  assert(h.local.binding.peer.fixed.includes(id))
  await h.api.create({parentId:id,title:'GitLab',url:h.lookup('4').url})
  await h.bridge.sync()
  assert.equal(h.db.wire.length,1)
  assert.equal(h.db.nodes.filter(n=>n.title==='GitLab').length,1)
})

test('partial fixed ID replacement or moving a fixed child into a managed tree never uploads it',async()=>{
  for(const mutation of ['replace','move']){
    const h=harness()
    addAccount(h)
    const {token}=await h.bridge.preview()
    await h.bridge.bind({token,active:'work',selected:['5','23'],allowAccount:true})
    const saved=clone(h.local.sourceSnapshot)
    if(mutation==='replace')h.lookup('3').id='new'
    else await h.api.move('4',{parentId:h.bar.id})
    await assert.rejects(h.bridge.sync(),/固定/)
    assert.equal(h.local.paused,true)
    assert.deepEqual(h.local.sourceSnapshot,saved)
    assert.equal(h.db.wire.length,1)
  }
})

test('an interrupted two-sided attach only creates the missing space directory on retry',async()=>{
  const h=await dual()
  h.db.spaces.push({id:'new',name:'学习'})
  const create=h.api.create
  h.api.create=async fields=>{
    if(fields.parentId===h.local.binding.peer.store)throw Error('account disconnected')
    return create(fields)
  }
  await assert.rejects(h.bridge.attach('new'),/disconnected/)
  assert.equal(h.local.attachJob.created.length,1)
  h.api.create=create
  await h.boot().retryJoin()
  assert.equal(h.local.attachJob,null)
  for(const side of [h.local.binding,h.local.binding.peer]){
    assert.equal(h.lookup(side.store).children.filter(n=>n.title==='学习').length,1)
    assert.equal(side.spaces.at(-1).id,'new')
  }
  await h.bridge.switchTo('new')
  assert.equal(h.local.binding.peer.active,'new')
})

for(const rotate of [false,true])test('after fixed-only recovery, reuse returning account directories, changed IDs: '+rotate,async()=>{
  const h=await loseAccount({restored:true})
  await h.bridge.checkSource()
  const preview=await h.bridge.localMigration.preview()
  await h.bridge.localMigration.confirm(preview.token,true)
  h.local.paused=false
  if(rotate) {
    const rewrite=(n,p='0')=>{
      n.id='changed'+n.id
      n.parentId=p
      n.children?.forEach(child=>rewrite(child,n.id))
    }
    rewrite(h.account.bar)
    rewrite(h.account.other)
  }
  h.tree[0].children.push(h.account.bar,h.account.other)
  const before=clone(h.tree)
  const additional=await h.bridge.previewAdditional()
  assert(additional.items.every(item=>item.protected))
  await h.bridge.bind({token:additional.token,active:'work',allowAccount:true,selected:[]})
  assert.deepEqual(h.tree,before)
  assert.deepEqual(h.db.wire,[])
  const original=h.local.migrationBackup.old.store
  assert.equal(h.local.binding.peer.store,rotate?'changed'+original:original)
})

test('reassigned account IDs within unchanged roots require a verified relink, not delete and recreate',async()=>{
  const h=await dual()
  h.lookup('25').id='new25'
  await assert.rejects(h.bridge.sync(),/新 ID/)
  assert.equal(h.local.paused,true)
  assert.equal(h.db.wire.length,1)
  const issue=await h.bridge.checkSource()
  assert.ok(issue.reconnectToken)
  await h.bridge.reconnectAccount(issue.reconnectToken,true)
  await h.bridge.sync()
  assert.equal(h.db.wire.length,1)
  assert.equal(h.local.binding.peer.links.at(-1).native,'new25')
})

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
  assert.deepEqual(view.items.map(n=>n.id),['9','3','5','23','25'])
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

function upgrade(h) {
  h.db.transferVersion=1
  h.db.spaces.push({id:'public',name:'公共空间'})
  return h
}

async function pins(h=upgrade(harness())){
  const {token,spaces}=await h.bridge.preview()
  assert.deepEqual(spaces.map(s=>s.id),['work','home'])
  await h.bridge.bind({token,active:'work',selected:[],allowAccount:true,allowFirefox:true})
  return h
}

async function plan(h,destination,...titles){
  const manager=await h.bridge.manager()
  assert(!manager.blocked,manager.blocked)
  const ids=titles.map(title=>manager.items.find(n=>n.title===title&&n.selectable).id)
  return h.bridge.planMove(ids,destination,manager.stamp)
}

test('upgrade keeps fixed items private; selecting in reverse never reverses the native hierarchy',async()=>{
  const h=await pins()
  const old=clone(h.tree)
  const preview=await plan(h,'public','飞书','开发')
  assert.equal(preview.fromFixed,2)
  assert.equal(preview.folders,1)
  assert.equal(preview.bookmarks,2)
  assert.equal(h.db.applied.length,0)
  assert.deepEqual(h.tree,old)
  await assert.rejects(h.bridge.applyMove(preview.token,false),/确认/)
  const view=await h.bridge.applyMove(preview.token,true)
  assert.deepEqual(view.items.filter(n=>n.spaceId==='public').map(n=>n.title),['开发','GitLab','飞书'])
  assert.deepEqual(h.local.binding.fixed,['9'])
  assert.deepEqual(h.tree,old)
  await assert.rejects(h.bridge.applyMove(preview.token,true),/确认/)
  await h.bridge.switchTo('home')
  assert.deepEqual(h.bar.children.map(n=>n.title),['固定','开发','飞书','NAS','影音'])
  await h.bridge.switchTo('work')
  assert.deepEqual(h.tree,old)
  assert.equal(h.db.applied.length,1)
  assert(!h.db.nodes.some(n=>n.title==='固定'))
  assert.deepEqual(h.local.available.map(s=>s.id),['work','home'])
  await assert.rejects(h.bridge.attach('public'),/无需/)
})

test('bookmark URL validation permits HTTP(S) userinfo, but rejects unsafe schemes and missing hosts',()=>{
  for(const url of ['http://tester@localhost:8000/','https://test:pass@example.test/','https://:pass@example.test/']){
    assert.equal(safeUrl(url),true)
  }
  for(const url of ['javascript:alert(1)','file:///local','data:text/html,test','ftp://test:pass@example.test/','https://user:pass@','not a URL']){
    assert.equal(safeUrl(url),false)
  }
})

for(const [browser,make] of [['Chromium',harness],['Firefox',firefox]]){
  test(browser+' adopts all 78 bookmarks in a legacy folder with HTTP userinfo and switches to an empty space',async()=>{
    const h=upgrade(make())
    h.db.nodes=[]
    h.bar.children=[]
    const dir=await h.api.create({parentId:h.bar.id,title:'Test sites'})
    const urls=Array.from({length:78},(_,i)=>i===3
      ? 'http://demo:p%40ss@localhost:8123/test?x=1#part'
      : 'https://example.test/page/'+i)
    for(const [i,url] of urls.entries())await h.api.create({parentId:dir.id,title:'Site '+i,url})
    await pins(h)
    assert.deepEqual(h.local.binding.fixed,[dir.id])
    const before=clone(h.tree)
    const preview=await plan(h,'work','Test sites')
    assert.deepEqual([preview.fromFixed,preview.folders,preview.bookmarks],[1,1,78])
    assert.deepEqual(h.db.nodes,[])
    h.calls.length=0
    await h.bridge.applyMove(preview.token,true)
    assert.deepEqual(h.local.binding.fixed,[])
    assert.equal(h.db.nodes.length,79)
    const root=h.db.nodes.find(n=>n.parentId===null)
    assert.equal(root.type,'folder')
    assert(h.db.nodes.every(n=>n.spaceId==='work'&&n.deletedAt===null))
    const leaves=h.db.nodes.filter(n=>n.parentId===root.id).sort((a,b)=>a.sort-b.sort)
    assert.deepEqual(leaves.map(n=>n.url),urls)
    await h.bridge.switchTo('home')
    assert.deepEqual(h.bar.children,[])
    await h.boot().switchTo('work')
    await h.bridge.sync()
    assert.deepEqual(h.tree,before)
    assert.deepEqual(h.calls,['move','move'])
    assert.equal(h.db.applied.length,1)
  })
}

test('one batch preserves 750 roots and 1250 links including intentional repeated URLs',async()=>{
  const h=upgrade(harness())
  h.db.nodes=[]
  h.bar.children=Array.from({length:750},(_,i)=>{
    const url='https://example.org/'+(i%15)
    const id='root'+i
    const children=['a','b'].map(key=>({...link(key+i,'相同地址'),url,parentId:id}))
    return {...(i<500?folder(id,'目录'+i,children):{...link(id,'链接'+i),url}),parentId:'1'}
  })
  await pins(h)
  const before=clone(h.tree)
  h.calls.length=0
  const view=await h.bridge.manager()
  const ids=view.items.filter(n=>n.selectable).map(n=>n.id)
  const p=await h.bridge.planMove(ids.reverse(),'public',view.stamp)
  assert.deepEqual([p.folders,p.roots,p.bookmarks],[500,750,1250])
  await h.bridge.applyMove(p.token,true)
  await h.boot().sync()
  assert.deepEqual(h.calls,[])
  assert.deepEqual(h.tree,before)
  assert.equal(h.db.applied.length,1)
  assert.equal(h.db.nodes.length,1750)
  assert.equal(new Set(h.db.nodes.map(n=>n.id)).size,1750)
  assert(h.db.nodes.every(n=>n.spaceId==='public'))
  assert.deepEqual(h.db.nodes.filter(n=>!n.parentId).sort((a,b)=>a.sort-b.sort).map(n=>n.title),h.bar.children.map(n=>n.title))
})

test('manager blocks stale consent, protected pins and failed backups before applying any move',async()=>{
  const h=await pins()
  const view=await h.bridge.manager()
  for(const title of ['固定']){
    await assert.rejects(h.bridge.planMove([view.items.find(n=>n.title===title).id],'home',view.stamp),/可移动/)
  }
  const p=await plan(h,'home','开发')
  h.lookup('4').title='改过'
  await assert.rejects(h.bridge.planMove([view.items.find(n=>n.title==='开发').id],'home',view.stamp),/刷新/)
  await assert.rejects(h.bridge.applyMove(p.token,true),/变化/)
  h.lookup('4').title='GitLab'
  h.db.revision++
  await assert.rejects(h.bridge.applyMove(p.token,true),/变化/)
  const q=await plan(h,'home','开发')
  h.db.backupFailed=true
  await assert.rejects(h.bridge.applyMove(q.token,true),/备份/)
  h.db.backupFailed=false
  h.db.reject=true
  await assert.rejects(h.bridge.applyMove(q.token,true),/存储/)
  assert(!h.local.transferJob)
  assert.equal(h.db.applied.length,0)
  assert.deepEqual(h.bar.children.map(n=>n.id),['9','3','5'])
  h.local.paused=true
  assert.match((await h.bridge.manager()).blocked,/暂停/)
  await assert.rejects(h.bridge.planMove([view.items.find(n=>n.title==='飞书').id],'public',view.stamp),/暂停/)
})

test('selecting a nested pin leaves private siblings and the parent out of the library',async()=>{
  const h=upgrade(harness())
  const privateLink={...link('private','private'),parentId:'3',url:'file:///private'}
  h.lookup('3').children.push(privateLink)
  await pins(h)
  const view=await h.bridge.manager()
  assert(!view.items.find(n=>n.title==='开发').selectable)
  const p=await plan(h,'public','GitLab')
  await h.bridge.applyMove(p.token,true)
  await h.bridge.switchTo('home')
  assert.deepEqual(h.lookup('3').children,[privateLink])
  assert.equal(h.lookup('4').parentId,h.bar.id)
  assert.deepEqual(h.db.nodes.filter(n=>n.spaceId==='public').map(n=>n.title),['GitLab'])
  assert(h.local.binding.fixed.includes('3'))
  assert(!h.db.nodes.some(n=>n.title==='开发'||n.title==='private'))
})

test('lost ACK while adopting an inactive folder replays one operation and moves only the original IDs',async()=>{
  const h=await pins()
  const p=await plan(h,'home','开发')
  h.calls.length=0
  h.db.failAfterWrite=true
  await assert.rejects(h.bridge.applyMove(p.token,true),/断连/)
  assert.equal(h.db.applied.length,1)
  assert.equal(h.calls.length,0)
  assert.equal(h.local.transferJob.request.id,h.db.applied[0])
  h.db.failAfterWrite=false
  await h.boot().sync()
  assert.equal(h.local.transferJob,null)
  assert.deepEqual(h.db.wire,[h.db.applied[0],h.db.applied[0]])
  assert.deepEqual(h.calls,['move'])
  assert.equal(h.lookup('4').parentId,'3')
  await h.bridge.switchTo('home')
  assert.deepEqual(h.bar.children.map(n=>n.title),['固定','飞书','NAS','影音','开发'])
})

test('second browser reuses exact, ordered public trees on adoption or initial selection',async()=>{
  const h=await pins()
  const p=await plan(h,'public','开发')
  await h.bridge.applyMove(p.token,true)
  for(const fixed of [true,false]){
    const peer=upgrade(harness())
    peer.db.nodes=clone(h.db.nodes)
    if(fixed){
      await pins(peer)
      const q=await plan(peer,'public','开发')
      assert.equal(q.reused,1)
      await peer.bridge.applyMove(q.token,true)
    }else {
      const {token}=await peer.bridge.preview()
      await peer.bridge.bind({token,active:'work',selected:['3']})
    }
    await peer.bridge.switchTo('home')
    assert.equal(peer.bar.children.filter(n=>n.title==='开发').length,1)
    assert.equal(peer.local.binding.links.find(l=>l.native==='3').node.id,h.local.binding.links.find(l=>l.native==='3').node.id)
    assert.equal(peer.db.applied.length,0)
  }
})

test('public trees stay in the original Google store; offline transitions block new transfers',async()=>{
  const h=upgrade(harness())
  const account=addAccount(h)
  await pins(h)
  const p=await plan(h,'public','账户目录','开发')
  await h.bridge.applyMove(p.token,true)
  const q=await plan(h,'home','账户网页')
  h.tree[0].children=[h.bar,h.other]
  await assert.rejects(h.bridge.applyMove(q.token,true))
  assert.match((await h.bridge.manager()).blocked,/账户目录/)
  await h.bridge.switchTo('home')
  assert.equal(h.bar.children.filter(n=>n.title==='账户目录').length,0)
  h.tree[0].children=[account.bar,account.other,h.bar,h.other]
  await h.bridge.sync()
  const r=await plan(h,'home','账户网页')
  await h.bridge.applyMove(r.token,true)
  assert.equal(h.lookup('24').parentId,account.bar.id)
  assert.equal(h.lookup('23').parentId,account.bar.id)
  assert.equal(h.lookup('3').parentId,h.bar.id)
  assert(h.db.nodes.every(n=>n.deletedAt===null))
})

test('Web transfer into a newly created space can be attached without reimporting the source',async()=>{
  const h=upgrade(harness())
  await h.enable()
  h.db.spaces.push({id:'new',name:'资料库'})
  h.db.nodes.find(n=>n.title==='飞书').spaceId='new'
  h.db.revision++
  await assert.rejects(h.bridge.sync(),/未接入/)
  assert(h.local.available.some(s=>s.id==='new'))
  await h.bridge.attach('new')
  await h.bridge.switchTo('new')
  assert.deepEqual(h.bar.children.map(n=>n.id),['9','5'])
  assert.equal(h.db.applied.length,1)
})

test('Firefox separators remain private and public bookmarks stay visible on workspace changes',async()=>{
  const h=await pins(upgrade(firefox()))
  const p=await plan(h,'public','开发')
  await h.bridge.applyMove(p.token,true)
  await h.bridge.switchTo('home')
  assert.deepEqual(h.bar.children.map(n=>n.title),['','固定','开发','飞书','NAS','影音'])
  assert(!h.db.nodes.some(n=>n.title===''))
})

test('restored HTML with literal apostrophe entities cannot create an extra public copy',async()=>{
  const h=upgrade(harness())
  h.lookup('5').title='User&#x27;s link'
  h.db.nodes.push({...node('remote',"User's link",'public'),url:h.lookup('5').url})
  await pins(h)
  assert.equal(h.bar.children.filter(n=>n.url===h.lookup('5').url).length,1)
  await assert.rejects(plan(h,'public','User&#x27;s link'),/HTML/)
  assert.equal(h.db.applied.length,0)
})

test('a legacy custom public ID remains a switchable space when there is no builtin marker',async()=>{
  const h=upgrade(harness())
  h.db.publicConflict=true
  h.db.spaces[2].name='自建'
  const view=await h.bridge.preview()
  assert.deepEqual(view.spaces.map(s=>s.id),['work','home','public'])
  await h.bridge.bind({token:view.token,active:'work',selected:['5']})
  await assert.rejects(h.bridge.manager(),/旧库/)
  await h.bridge.switchTo('public')
  assert.deepEqual(h.bar.children.map(n=>n.id),['9','3'])
  await h.bridge.switchTo('work')
  assert.deepEqual(h.bar.children.map(n=>n.id),['9','3','5'])
})

for (const browser of ['chromium', 'firefox']) {
  async function privateFolder() {
    const h=upgrade(browser==='firefox'?firefox():harness())
    const {token}=await h.bridge.preview()
    await h.bridge.bind({token,active:'work',selected:['5'],allowFirefox:true})
    return h
  }

  test(browser+' distinguishes fresh drops from private links dragged to the toolbar or a managed folder',async()=>{
    const h=await privateFolder()
    const target=h.local.binding.spaces.find(s=>s.id==='home').folder
    const managed=h.lookup(target).children.find(n=>n.children).id
    for(const parentId of [h.bar.id,managed]){
      const before=clone(h.db.wire)
      await h.api.move('4',{parentId})
      await assert.rejects(h.boot().sync(),/旧固定项.*移回原目录/)
      assert.deepEqual(h.db.wire,before)
      assert.equal(h.lookup('4').parentId,parentId)
      assert.equal(h.local.outbox.length,0)
      await h.api.move('4',{parentId:'3'})
      await h.boot().sync()
      // Even an identical URL alone cannot establish the identity of a drag.
      const title='网页链接-'+parentId
      await h.api.create({parentId,url:h.lookup('4').url,title})
      await h.boot().sync()
      assert.equal(h.db.nodes.find(n=>n.title===title)?.spaceId,parentId===managed?'home':'work')
    }
    assert(!h.db.nodes.some(n=>n.title==='GitLab'))
    await h.api.move('3',{parentId:managed})
    await assert.rejects(h.boot().sync(),/旧固定项/)
    await h.api.move('3',{parentId:h.bar.id})
    await h.bridge.sync()
    const approval=await plan(h,'public','GitLab')
    await h.bridge.applyMove(approval.token,true)
    await h.boot().switchTo('home')
    assert.equal(h.lookup('4').parentId,h.bar.id)
    assert.equal(h.db.nodes.filter(n=>n.title==='GitLab'&&n.spaceId==='public').length,1)
  })

  test(browser+' protects original pins across upgrades and new private descendants across offline restarts',async()=>{
    const h=await privateFolder()
    delete h.local.privateIndex
    await h.api.move('4',{parentId:h.bar.id})
    await assert.rejects(h.boot().sync(),/未上传/)
    await h.api.move('4',{parentId:'3'})
    const nested=await h.api.create({parentId:'3',title:'更多私有内容'})
    const item=await h.api.create({parentId:nested.id,title:'私人',url:'https://example.org/private'})
    h.db.status='queued'
    h.lookup('5').title='离线改动'
    await assert.rejects(h.boot().sync({wake:false}),/暂存/)
    const saved=clone(h.local.outbox)
    await h.api.move(nested.id,{parentId:h.bar.id})
    h.db.status='committed'
    await assert.rejects(h.boot().sync(),/未上传/)
    assert.deepEqual(h.local.outbox,saved)
    assert.equal(h.lookup(item.id).parentId,nested.id)
    await h.api.move(nested.id,{parentId:'3'})
    await h.boot().sync()
    assert.equal(h.local.outbox.length,0)
    assert(!h.db.nodes.some(n=>n.title==='私人'))
  })

  test(browser+' never offers a still-visible managed item as deleted, even with stale consent',async()=>{
    const h=await privateFolder()
    const id=h.local.binding.links.find(l=>l.native==='5').node.id
    const before=clone(h.db.wire)
    for(const parentId of ['3',h.local.binding.archive,h.local.binding.store,h.other.id]){
      await h.api.move('5',{parentId})
      h.local.missing=[h.db.nodes.find(n=>n.id===id)]
      await assert.rejects(h.boot().sync({approved:[id]}),/未传播删除.*移回/)
      assert.deepEqual(h.local.missing,[])
      assert.deepEqual(h.db.wire,before)
      await h.api.move('5',{parentId:h.bar.id})
      await h.boot().sync()
    }
    assert(!h.db.nodes.some(n=>n.deletedAt))
  })

  test(browser+' blocks native archive reimports after projection, including the contents of a folder',async()=>{
    const h=await privateFolder()
    const home=h.lookup(h.local.binding.spaces.find(s=>s.id==='home').folder)
    const folder=home.children.find(n=>n.children)
    const item=folder.children[0]
    h.db.nodes.filter(n=>['b','c'].includes(n.id)).forEach(n=>{n.deletedAt=1234})
    await h.boot().sync()
    assert.equal(folder.parentId,h.local.binding.archive)
    const before=clone(h.db.wire)
    await h.api.move(item.id,{parentId:h.bar.id})
    await assert.rejects(h.boot().sync(),/本机存档/)
    assert.deepEqual(h.db.wire,before)
    await h.api.move(item.id,{parentId:folder.id})
    await h.boot().switchTo('home')
    assert.equal(folder.parentId,h.local.binding.archive)
    assert.equal(h.db.nodes.filter(n=>n.title==='音乐').length,1)
  })
}

test('a pre-index switch backup protects archive items and a new private baseline needs no historical guesses',async()=>{
  const h=await pins()
  const archive=h.local.binding.archive
  const entry=await h.api.create({parentId:archive,title:'归档',url:'https://example.org/archived'})
  await h.bridge.switchTo('home')
  for(const key of ['privateIndex','initialBackup','fixedBackup','unifiedBackup'])delete h.local[key]
  await h.api.move(entry.id,{parentId:h.bar.id})
  await assert.rejects(h.boot().sync(),/本机存档/)
  assert.equal(h.db.applied.length,0)
  await h.api.move(entry.id,{parentId:archive})
  for(const key of ['privateIndex','switchBackup','projectionBackup'])delete h.local[key]
  await h.boot().sync()
  assert(h.local.privateIndex.ids.includes(entry.id))
  assert(h.local.privateIndex.ids.includes('4'))
  assert(!JSON.stringify(h.local.privateIndex).includes('https://'))
  await h.api.move('4',{parentId:h.bar.id})
  await assert.rejects(h.boot().sync(),/旧固定项/)
  assert.equal(h.db.applied.length,0)
})

test('private IDs released by confirmed adoption survive a worker restart between move and acknowledgment',async()=>{
  const h=await pins()
  const approval=await plan(h,'home','GitLab')
  const move=h.api.move
  h.api.move=async(...args)=>{
    await move(...args)
    throw Error('模拟重启')
  }
  await assert.rejects(h.bridge.applyMove(approval.token,true),/模拟重启/)
  h.api.move=move
  await h.boot().sync()
  await h.boot().switchTo('home')
  assert.equal(h.lookup('4').parentId,h.bar.id)
  assert(!h.local.privateIndex.ids.includes('4'))
  assert.equal(h.db.nodes.filter(n=>n.title==='GitLab').length,1)
})

test('account archive protection survives temporary disappearance and still permits normal rejoin',async()=>{
  const h=await dual()
  const archive=h.local.binding.peer.archive
  const item=await h.api.create({parentId:archive,title:'存档',url:'https://example.org/private'})
  await h.bridge.sync()
  h.hide()
  await h.bridge.switchTo('home')
  h.show()
  await h.boot().sync()
  await h.api.move(item.id,{parentId:h.account.bar.id})
  await assert.rejects(h.boot().sync(),/本机存档/)
  await h.api.move(item.id,{parentId:archive})
  await h.boot().sync()
  assert(!h.db.nodes.some(n=>n.url===item.url))
  assert.equal(h.db.applied.length,1)
})

function measureNativeReads(h) {
  const counts={reads:0,lookups:0}
  const tree=h.api.getTree
  h.api.getTree=async()=>{ counts.reads++; return tree() }
  h.api.get=async ids=>{
    counts.lookups++
    return ids.map(id=>{
      const n=h.lookup(id)
      const {children,...row}=n
      return {...row,index:h.lookup(n.parentId).children.indexOf(n)}
    }).reverse()
  }
  return counts
}

async function largeSwitch() {
  const h = upgrade(harness())
  h.db.nodes = [node('shared','Always','public')]
  const select = ['3','5']
  for(let i=0;i<70;i++){
    const id='top'+i
    h.bar.children.push({...link(id,'Bookmark '+i),parentId:h.bar.id})
    select.push(id)
  }
  const {token}=await h.bridge.preview()
  await h.bridge.bind({token,active:'work',selected:select})
  const counts=measureNativeReads(h)
  h.calls.length=0
  const before=clone(h.tree)
  return {...h,counts,before,select}
}

test('large switches check each item while bounding full reads, preserving pins and public roots',async()=>{
  const h=await largeSwitch()
  const revision=h.db.revision
  await h.bridge.switchTo('home')
  assert.deepEqual(h.bar.children.map(n=>n.title),['固定','Always'])
  assert.equal(h.counts.lookups,h.select.length)
  assert(h.counts.reads<16)
  const storage=h.lookup(h.local.binding.spaces.find(s=>s.id==='work').folder)
  assert.deepEqual(storage.children.map(n=>n.id),h.select)
  await h.boot().switchTo('work')
  assert.equal(h.counts.lookups,h.select.length*2)
  assert(h.counts.reads<32)
  assert.equal(h.db.revision,revision)
  assert.deepEqual(h.bar.children.filter(n=>h.select.includes(n.id)),h.before[0].children[0].children.filter(n=>h.select.includes(n.id)))
  assert.deepEqual(h.bar.children.slice(0,2).map(n=>n.title),['固定','Always'])
})

for(const stop of [1,17,32,33,72]){
  test('batch recovery accepts an exact persisted prefix after move '+stop,async()=>{
    const h=await largeSwitch()
    const move=h.api.move
    h.api.move=async(...args)=>{
      await move(...args)
      if(h.calls.length===stop) throw Error('interrupted')
    }
    await assert.rejects(h.bridge.switchTo('home'),/interrupted/)
    assert.equal(h.local.binding.active,'work')
    assert.equal(h.local.progress.done,Math.floor((stop-1)/32)*32)
    h.api.move=move
    await h.boot().sync()
    assert.equal(h.local.binding.active,'home')
    assert.equal(h.local.job,null)
    assert.deepEqual(h.calls,Array(h.select.length).fill('move'))
    assert.deepEqual(h.bar.children.map(n=>n.title),['固定','Always'])
  })
}

test('a second interruption starts at the recovered checkpoint, even across a batch boundary', async()=>{
  const h=await largeSwitch()
  const move=h.api.move
  h.api.move=async(...args)=>{
    await move(...args)
    if([25,54].includes(h.calls.length))throw Error('interrupted')
  }
  await assert.rejects(h.bridge.switchTo('home'),/interrupted/)
  await assert.rejects(h.boot().sync(),/interrupted/)
  assert.equal(h.local.progress.done,25)
  h.api.move=move
  await h.boot().sync()
  assert.equal(h.calls.length,h.select.length)
  assert.equal(h.local.binding.active,'home')
})

test('a pending toolbar move never reclaims a bookmark the user just dragged elsewhere',async()=>{
  const h=await largeSwitch()
  const move=h.api.move
  h.api.move=async(...args)=>{
    await move(...args)
    if(h.calls.length===1) await move('top68',{parentId:h.other.id})
  }
  await assert.rejects(h.bridge.switchTo('home'),/发生变化/)
  assert.equal(h.lookup('top68').parentId,h.other.id)
  assert.equal(h.local.progress.done,0)
  assert.equal(h.calls.length,2)
  await assert.rejects(h.boot().sync(),/发生变化/)
  assert.equal(h.calls.length,2)
  assert.equal(h.local.binding.active,'work')
})

test('batch checks reject unrelated edits before the next checkpoint or any remote commit',async()=>{
  const h=await largeSwitch()
  const rev=h.db.revision
  const move=h.api.move
  h.api.move=async(...args)=>{
    await move(...args)
    if(h.calls.length===1)h.lookup('4').title='concurrent edit'
  }
  await assert.rejects(h.bridge.switchTo('home'),/发生变化/)
  assert.equal(h.calls.length,32)
  assert.equal(h.local.progress.done,0)
  await assert.rejects(h.boot().sync(),/发生变化/)
  assert.equal(h.lookup('4').title,'concurrent edit')
  assert.equal(h.db.revision,rev)
})

test('native store identity is checked before each move, including changes inside a batch',async()=>{
  const h=await largeSwitch()
  const move=h.api.move
  h.api.move=async(...args)=>{
    await move(...args)
    h.lookup(args[1].parentId).syncing=true
  }
  await assert.rejects(h.bridge.switchTo('home'),/发生变化/)
  assert.equal(h.calls.length,1)
  assert.equal(h.local.binding.active,'work')
})

test('moving the Yopo store during a batch prevents the next native write',async()=>{
  const h=await largeSwitch()
  const move=h.api.move
  h.api.move=async(...args)=>{
    await move(...args)
    if(h.calls.length===1)await move(h.local.binding.store,{parentId:'6'})
  }
  await assert.rejects(h.bridge.switchTo('home'),/发生变化/)
  assert.equal(h.calls.length,2)
  assert.equal(h.lookup(h.local.binding.store).parentId,'6')
  assert.equal(h.local.binding.active,'work')
})

test('dual switching checkpoints before changing direction and before touching the account store',async()=>{
  const h=await dual()
  for (const bar of [h.bar,h.account.bar]) {
    for(let i=0;i<20;i++) await h.api.create({parentId:bar.id,title:bar.id+'-'+i,url:'https://example.test/'+i})
  }
  await h.bridge.sync()
  const counts=measureNativeReads(h)
  const original=clone(h.tree)
  const revision=h.db.revision
  const move=h.api.move
  const checkpoints=[]
  h.api.move=async(id,dest)=>{
    const last=checkpoints.at(-1)
    if(!last||last.parent!==dest.parentId)checkpoints.push({parent:dest.parentId,done:h.local.progress.done})
    return move(id,dest)
  }
  const {binding}=h.local
  await h.bridge.switchTo('home')
  assert.deepEqual(checkpoints,[
    {parent:binding.spaces[0].folder,done:0},
    {parent:h.bar.id,done:22},
    {parent:binding.peer.spaces[0].folder,done:24},
  ])
  assert.equal(counts.lookups,46)
  await h.boot().switchTo('work')
  assert.deepEqual(h.tree,original)
  assert.equal(h.db.revision,revision)
})

test('a recovery never assumes an unrecorded full batch plus another move',async()=>{
  const h=await largeSwitch()
  const move=h.api.move
  h.api.move=async(...args)=>{
    await move(...args)
    if(h.calls.length===32)throw Error('lost ACK')
  }
  await assert.rejects(h.bridge.switchTo('home'),/lost ACK/)
  assert.equal(h.local.progress.done,0)
  const extra=h.local.job.steps[32]
  await move(extra.id,{parentId:extra.parent,index:extra.index})
  await assert.rejects(h.boot().sync(),/发生变化/)
  assert.equal(h.calls.length,33)
  assert.equal(h.local.binding.active,'work')
})

async function reviewFixture(make=harness) {
  const h=upgrade(make())
  await h.enable()
  h.work=h.local.binding.spaces.find(s=>s.id==='work').folder
  h.home=h.local.binding.spaces.find(s=>s.id==='home').folder
  h.add=(parentId,title)=>h.api.create({parentId,title,url:'https://test.example/'+title})
  return h
}

for(const [name,make] of [['Chromium',harness],['Firefox',firefox]]){
  test(name+' active parking, store and archive are reviewed while regular edits continue',async()=>{
    const h=await reviewFixture(make)
    const {archive,store}=h.local.binding
    const misplaced=[await h.add(h.work,'parking'),await h.add(store,'root'),await h.add(archive,'archive')]
    await h.add(h.bar.id,'regular')
    await h.bridge.sync()
    const review=await h.boot().nativeReview()
    assert.equal(review.kind,'misplaced')
    assert.deepEqual(review.items.map(n=>n.title),['root','parking','archive'])
    assert.equal(review.bookmarks,3)
    assert(h.db.nodes.some(n=>n.title==='regular'))
    assert(!h.db.nodes.some(n=>misplaced.some(m=>m.title===n.title)))
    const before=clone(h.tree)
    await assert.rejects(h.bridge.resolveNative(review.token,'apply',false),/失效/)
    assert.deepEqual(h.tree,before)
    await h.boot().resolveNative(review.token,'apply',true)
    assert.equal(await h.bridge.nativeReview(),undefined)
    assert.equal(h.lookup(h.work).children.length,0)
    for(const item of misplaced){
      assert.equal(h.lookup(item.id).parentId,h.bar.id)
      assert.equal(h.db.nodes.filter(n=>n.title===item.title&&n.spaceId==='work').length,1)
    }
    const ids=clone(h.bar.children)
    await h.bridge.switchTo('home')
    await h.bridge.switchTo('work')
    assert.deepEqual(h.bar.children,ids)
  })

  test(name+' native folder transfer changes only logical placement, including lost ACK recovery',async()=>{
    const h=await reviewFixture(make)
    const before=clone(h.db.nodes)
    const treeIds=before.filter(n=>['开发','GitLab'].includes(n.title)).map(n=>n.id)
    await h.api.move('3',{parentId:h.home,index:0})
    const tree=clone(h.tree)
    h.calls.length=0
    await assert.rejects(h.bridge.sync(),/跨空间/)
    const review=await h.bridge.nativeReview()
    assert.equal(review.kind,'drag')
    assert.equal(review.folders,1)
    assert.equal(review.bookmarks,1)
    assert.equal(review.canKeep,false)
    assert.deepEqual(h.db.nodes,before)
    await assert.rejects(h.bridge.resolveNative(review.token,'keep',true))
    h.db.failAfterWrite=true
    await assert.rejects(h.bridge.resolveNative(review.token,'apply',true),/断连/)
    assert(h.local.transferJob)
    h.db.failAfterWrite=false
    await h.boot().sync()
    assert.equal(h.local.transferJob,null)
    assert.equal(await h.bridge.nativeReview(),undefined)
    assert.deepEqual(h.tree,tree)
    assert.deepEqual(h.calls,[])
    assert.deepEqual(h.db.wire.slice(-2),[h.db.applied.at(-1),h.db.applied.at(-1)])
    assert.equal(h.db.nodes.length,before.length)
    for(const id of treeIds)assert(h.db.nodes.some(n=>n.id===id&&n.spaceId==='home'&&!n.deletedAt))
    await h.boot().switchTo('home')
    assert.equal(h.bar.children.find(n=>n.id==='3').children[0].id,'4')
  })
}

test('only manually added archive items are surfaced, never previous remote retirements',async()=>{
  const h=await reviewFixture()
  const home=h.lookup(h.home)
  const archived=home.children.find(n=>n.children)
  for(const row of h.db.nodes.filter(n=>['b','c'].includes(n.id)))row.deletedAt=123
  await h.bridge.sync()
  assert.equal(await h.bridge.nativeReview(),undefined)
  const id=(await h.add(archived.id,'nested')).id
  await h.boot().sync()
  const review=await h.bridge.nativeReview()
  assert.deepEqual(review.items.map(n=>n.title),['nested'])
  await h.bridge.resolveNative(review.token,'keep',true)
  assert.equal(h.lookup(id).parentId,archived.id)
  assert.equal(await h.boot().nativeReview(),undefined)
  assert(!h.db.nodes.some(n=>n.title==='nested'))
  delete h.local.misplacedIndex
  assert.equal(await h.boot().nativeReview(),undefined)
})

test('one interrupted repair moves the original IDs once, stays recoverable and never duplicates',async()=>{
  const h=await reviewFixture()
  const ids=[(await h.add(h.local.binding.store,'one')).id,(await h.add(h.work,'two')).id]
  const p=await h.bridge.nativeReview()
  const original=h.api.move
  h.api.move=async(...args)=>{await original(...args);throw Error('power loss')}
  await assert.rejects(h.bridge.resolveNative(p.token,'apply',true),/power loss/)
  assert.equal(h.local.job.type,'repair')
  assert.equal(h.local.progress.done,0)
  h.api.move=original
  const rev=h.db.revision
  await h.boot().sync()
  await h.boot().sync()
  assert.equal(h.db.revision,rev)
  assert.deepEqual(h.bar.children.slice(-2).map(n=>n.id),ids)
  assert.equal(h.local.job,null)
  assert.equal(await h.bridge.nativeReview(),undefined)
})

test('stale review, changed server and failed backup never authorize later moves',async()=>{
  const h=await reviewFixture()
  const candidate=await h.add(h.work,'private')
  const p=await h.bridge.nativeReview()
  const before=clone(h.db.nodes)
  h.lookup(candidate.id).title='changed'
  await assert.rejects(h.bridge.resolveNative(p.token,'apply',true),/失效/)
  const newer=await h.bridge.nativeReview()
  h.db.backupFailed=true
  await assert.rejects(h.bridge.resolveNative(newer.token,'apply',true),/备份/)
  h.db.backupFailed=false
  h.db.revision++
  await assert.rejects(h.bridge.resolveNative(newer.token,'apply',true),/同步/)
  assert.deepEqual(h.db.nodes,before)
  assert.equal(h.lookup(candidate.id).parentId,h.work)
  h.local.paused=true
  await assert.rejects(h.bridge.resolveNative(newer.token,'keep',true))
  assert.equal(h.lookup(candidate.id).parentId,h.work)
})

test('a mixed batch kept in the archive never becomes part of the normal upload queue',async()=>{
  const h=await reviewFixture()
  const {archive,store}=h.local.binding
  const ids=[(await h.add(store,'private1')).id,(await h.add(h.work,'private2')).id]
  await h.bridge.sync()
  const p=await h.bridge.nativeReview()
  const wire=clone(h.db.wire)
  await h.bridge.resolveNative(p.token,'keep',true)
  assert.deepEqual(h.lookup(archive).children.map(n=>n.id),ids)
  await h.bridge.switchTo('home')
  await h.boot().switchTo('work')
  assert.deepEqual(h.db.wire,wire)
  assert.equal(await h.boot().nativeReview(),undefined)
  await h.api.move(ids[0],{parentId:h.bar.id})
  await assert.rejects(h.boot().sync(),/未上传/)
})

test('dual-source review retains native owner, blocks account disappearance and never moves between roots',async()=>{
  const h=upgrade(await dual())
  await h.bridge.sync()
  const {store}=h.local.binding.peer
  const item=await h.api.create({parentId:store,title:'Account',url:'https://account.test/'})
  const p=await h.bridge.nativeReview()
  h.hide()
  await assert.rejects(h.bridge.resolveNative(p.token,'apply',true))
  assert(!h.db.nodes.some(n=>n.title==='Account'))
  h.show()
  await h.bridge.sync()
  const q=await h.bridge.nativeReview()
  await h.bridge.resolveNative(q.token,'apply',true)
  assert.equal(h.lookup(item.id).parentId,h.account.bar.id)
  assert.equal(h.db.nodes.filter(n=>n.title==='Account').length,1)
})

test('offline queue drains before a later drag and never takes the drag with it',async()=>{
  const h=await reviewFixture()
  h.db.status='queued'
  h.lookup('5').title='edited'
  await assert.rejects(h.bridge.sync(),/暂存/)
  await h.api.move('5',{parentId:h.home})
  h.db.status='committed'
  await assert.rejects(h.boot().sync(),/跨空间/)
  assert.deepEqual(h.local.outbox,[])
  assert.equal(h.db.nodes.find(n=>n.title==='edited').spaceId,'work')
  const review=await h.boot().nativeReview()
  assert(review.canApply)
  await h.bridge.resolveNative(review.token,'apply',true)
  assert.equal(h.db.nodes.find(n=>n.title==='edited').spaceId,'home')
})

for(const target of ['home','public']){
  test('misplaced folder can be assigned directly to '+target+' without passing through active space',async()=>{
    const h=await reviewFixture()
    const folder=await h.api.create({parentId:h.work,title:'misplaced'})
    const link=await h.add(folder.id,'nested')
    await h.bridge.sync()
    const review=await h.bridge.nativeReview()
    assert(review.destinations.some(s=>s.id===target))
    const before=h.db.applied.length
    await assert.rejects(h.bridge.resolveNative(review.token,'apply',true,'other-id'),/变化/)
    await h.boot().resolveNative(review.token,'apply',true,target)
    assert.equal(h.lookup(folder.id).parentId,target==='public'?h.bar.id:h.home)
    assert.equal(h.lookup(link.id).parentId,folder.id)
    assert.equal(await h.boot().nativeReview(),undefined)
    const row=h.db.nodes.find(n=>n.title==='misplaced')
    assert.equal(row.spaceId,target)
    assert.equal(h.db.nodes.find(n=>n.title==='nested').parentId,row.id)
    await h.bridge.switchTo('home')
    assert.equal(h.lookup(folder.id).parentId,h.bar.id)
    await h.bridge.switchTo('work')
    assert.equal(h.lookup(folder.id).parentId,target==='public'?h.bar.id:h.home)
    assert.equal(h.db.applied.length,before+1)
  })
}

test('review of a native drag cannot be retargeted, replayed or used after undo',async()=>{
  const h=await reviewFixture()
  const rev=h.db.revision
  await h.api.move('5',{parentId:h.home})
  const p=await h.bridge.nativeReview()
  await assert.rejects(h.bridge.resolveNative(p.token,'apply',true,'public'))
  await h.api.move('5',{parentId:h.bar.id})
  await assert.rejects(h.bridge.resolveNative(p.token,'apply',true))
  await h.bridge.sync()
  assert.equal(h.db.revision,rev)
  assert.equal(await h.bridge.nativeReview(),undefined)
})

test('quick save to a nested inactive folder and public root is versioned, idempotent and preserves placement',async()=>{
  const h=await reviewFixture()
  const before=clone(h.bar)
  const options=await h.bridge.quickPreview()
  const target=options.folders.find(n=>n.path==='影音')
  assert.equal(target.spaceId,'home')
  const request={cmd:'quickSave',stamp:options.stamp,title:'',spaceId:'home',parentId:target.id,url:'https://example.test/quick'}
  for(const override of [{spaceId:'work'},{parentId:'unknown'},{url:'javascript:alert(1)'},{stamp:'stale'}]){
    await assert.rejects(h.bridge.quickSave({...request,...override}))
  }
  h.db.failAfterWrite=true
  await assert.rejects(h.bridge.quickSave(request),/断连/)
  assert(h.local.transferJob)
  h.db.failAfterWrite=false
  await h.boot().sync()
  assert.deepEqual(h.bar,before)
  const [saved]=h.db.nodes.filter(n=>n.url===request.url)
  assert.equal(saved.title,'example.test')
  assert.equal(saved.parentId,target.id)
  assert.equal(h.db.nodes.filter(n=>n.url===request.url).length,1)
  const current=await h.bridge.quickPreview()
  await assert.rejects(h.bridge.quickSave({...request,stamp:current.stamp}),/重复/)
  await h.bridge.quickSave({...request,stamp:current.stamp,spaceId:'public',parentId:null,title:'Shared'})
  await h.bridge.switchTo('home')
  assert.equal(h.bar.children.filter(n=>n.title==='Shared').length,1)
  assert.equal(h.bar.children.find(n=>n.title==='影音').children.at(-1).url,request.url)
  await h.bridge.switchTo('work')
  assert.equal(h.bar.children.filter(n=>n.title==='Shared').length,1)
})

test('archived spaces stay mapped in their original directories while labels and display order are refreshed',async()=>{
  const h=await reviewFixture()
  const before=clone(h.tree)
  h.db.spaces=[{id:'home',name:'我的家庭',icon:'H',color:'#ac40ef'}, {id:'work',name:'旧工作',archived:true}, {id:'public',name:'公共空间'}]
  h.db.revision++
  await h.bridge.sync()
  assert.deepEqual(h.tree,before)
  assert.deepEqual(h.local.available.map(s=>s.id),['home','work'])
  assert.deepEqual(h.local.binding.spaces.map(s=>s.folder),[h.work,h.home])
  assert.equal(h.local.binding.spaces[1].name,'我的家庭')
  assert.equal(h.local.binding.spaces[1].icon,'H')
  assert.equal(h.local.binding.spaces[1].color,'#ac40ef')
  assert.deepEqual((await h.bridge.quickPreview()).spaces.map(s=>s.id),['public','home'])
  await h.bridge.switchTo('home')
  await assert.rejects(h.bridge.switchTo('work'),/归档/)
  assert.equal(h.lookup('3').parentId,h.work)
  h.db.spaces[1].archived=false
  await h.bridge.switchTo('work')
  assert.deepEqual(h.tree,before)
})

test('new connection skips archived spaces, including attempted direct attach',async()=>{
  const h=upgrade(harness())
  h.db.spaces[1].archived=true
  const preview=await h.bridge.preview()
  assert.deepEqual(preview.spaces.map(s=>s.id),['work'])
  await h.bridge.bind({token:preview.token,active:'work',selected:['5']})
  await assert.rejects(h.bridge.attach('home'))
  assert.equal(h.local.binding.spaces.length,1)
  h.db.spaces[1].archived=false
  await h.bridge.attach('home')
  assert.deepEqual(h.local.binding.spaces.map(s=>s.id),['work','home'])
})
