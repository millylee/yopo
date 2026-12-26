// Node >=22. Integration tests always use fresh directories and ephemeral loopback ports.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'

const exe = process.env.YOPO_EXE || resolve('target/debug', process.platform === 'win32' ? 'yopo.exe' : 'yopo')
function profile(t) {
  const dir = mkdtempSync(join(tmpdir(),'yopo-test-'))
  const env = {...process.env,YOPO_DATA_DIR:dir,YOPO_PORT:'0'}
  let child, base
  function cli(name, input){
    const proc = spawnSync(exe,[name],{env,input,timeout:15000,windowsHide:true,maxBuffer:2**21})
    assert.equal(proc.status,0,String(proc.stderr))
    return proc.stdout
  }
  async function stop(){
    if (!child) return
    if (child.exitCode===null) {
      const done = once(child,'exit')
      cli('stop')
      await done
    }
    child=null
  }
  t.after(async()=>{try {await stop()}finally{rmSync(dir,{recursive:true,force:true,maxRetries:4})}})
  async function request(msg){
    const response=await fetch(base+(msg?'/api/command':'/api/state'),{
      method:msg?'POST':'GET',headers:{'X-Yopo':'1','Content-Type':'application/json'},
      body:msg?JSON.stringify(msg):undefined
    })
    return await response.json()
  }
  return {
    get base(){return base},dir,stop,request,
    async start(){
      child=spawn(exe,['serve'],{env,windowsHide:true})
      const ready=await new Promise((ok,no)=>{
        child.stdout.once('data',d=>ok(String(d)))
        child.stderr.once('data',d=>no(Error(String(d))))
        child.on('error',no)
        child.once('exit',()=>no(Error('service exited')))
      })
      base=ready.match(/http:\S+/)[0]
    },
    native(msg){
      const data=Buffer.from(JSON.stringify(msg)), head=Buffer.alloc(4)
      head.writeUInt32LE(data.length)
      const bytes=cli('native',Buffer.concat([head,data]))
      assert.equal(bytes.readUInt32LE(),bytes.length-4)
      return JSON.parse(bytes.subarray(4))
    },
    async send(msg){
      const r=await request(msg)
      assert.equal(r.ok,true,r.error)
      return r
    }
  }
}
function bookmark(id,spaceId='work'){
  return {id,spaceId,title:id,url:'https://example.com/',parentId:null,sort:10,type:'bookmark',deletedAt:null}
}
const change=(after,before=null)=>({before,after})
const batch=(...changes)=>({action:'apply',clientId:'first',id:crypto.randomUUID(),changes})

test('local API, atomic tree edits, recovery, optimistic merge and replay',async t=>{
  const a=profile(t)
  await a.start()
  assert.equal((await fetch(a.base+'/api/state')).status,403)
  assert.equal((await fetch(a.base+'/api/state',{headers:{'X-Yopo':1,Origin:'https://unrelated.example'}})).ok,false)
  assert.match(await(await fetch(a.base)).text(),/Yopo/)
  const parent={...bookmark('folder'),type:'folder',url:''}
  const child={...bookmark('child'),parentId:parent.id}
  const cmd=batch(change(child),change(parent))
  const init=await a.send(cmd)
  assert.equal((await a.send(cmd)).revision,init.revision)
  assert.equal((await a.request({...cmd,clientId:'other'})).ok,false)
  await a.send({action:'snapshot'})
  const snap=(await a.send()).snapshots[0]
  const bad=async cmd=>assert.equal((await a.request(cmd)).ok,false)
  await bad(batch(change({...parent,parentId:'folder'},parent)))
  await bad(batch(change({...child,spaceId:'home'},child)))
  await bad(batch(change({...parent,deletedAt:42},parent)))
  await bad(batch(change(bookmark('good')),change({...bookmark('bad'),url:'javascript:alert(1)'})))
  assert.equal((await a.send()).nodes.length,2)
  await a.send(batch(change({...child,title:'A'},child)))
  await a.send(batch(change({...child,url:'https://updated.test/'},child)))
  await bad(batch(change({...child,title:'B'},child)))
  await bad(batch(change({...child,deletedAt:10},child)))
  const current=await a.send()
  assert.deepEqual(current.nodes.find(n=>n.id==='child'),{...child,title:'A',url:'https://updated.test/'})
  await bad({action:'restore',snapshotId:snap.id,revision:0})
  await a.send({action:'restore',snapshotId:snap.id,revision:current.revision})
  assert.deepEqual((await a.send()).nodes.find(n=>n.id==='child'),child)
  const archived=batch(...[parent,child].map(n=>change({...n,deletedAt:500},n)))
  await a.send(archived)
  assert.ok((await a.send()).nodes.every(n=>n.deletedAt===500))
  await a.send(batch(...archived.changes.map(c=>change(c.before,c.after))))
  assert.ok((await a.send()).nodes.every(n=>n.deletedAt===null))
})

test('stopped daemon accepts offline inbox from two profiles and deduplicates retries',async t=>{
  const a=profile(t)
  await a.start()
  await a.stop()
  const first=batch(change(bookmark('chrome')))
  const second={...batch(change(bookmark('edge','home'))),clientId:'second'}
  for (const op of [first,first,second])assert.equal(a.native({...op,wake:false}).status,'queued')
  await a.start()
  assert.equal(a.native({...first,wake:true}).status,'committed')
  assert.equal(a.native({action:'state'}).nodes.length,2)
  assert.equal(a.native({action:'backup',id:'s1',reason:'initial',backup:{before:[]}}).ok,true)
  assert(existsSync(join(a.dir,'native-backups')))
  const state=await a.send()
  assert.equal(state.revision,2)
  assert.equal(state.nodes.find(n=>n.id==='edge').spaceId,'home')
})

test('cold native launch, watch signal and controlled stop',async t=>{
  const a=profile(t)
  const env={...process.env,YOPO_PORT:'0',YOPO_DATA_DIR:a.dir}
  try{
    const opened=a.native({action:'open'})
    assert.equal(opened.ok,true,opened.error)
    const session=JSON.parse(readFileSync(join(a.dir,'session.json')))
    const watch=fetch(opened.url+'/native',{method:'POST',headers:{'X-Yopo-Host':session.key,'Content-Type':'application/json'},
      body:JSON.stringify({action:'watch',revision:0}),signal:AbortSignal.timeout(5000)})
    await new Promise(resolve=>setTimeout(resolve,120))
    a.native(batch(change(bookmark('browser'))))
    assert.equal((await (await watch).json()).revision,1)
  }finally{
    spawnSync(exe,['stop'],{env,windowsHide:true,timeout:5000})
    for(let i=0;i<80 && existsSync(join(a.dir,'session.json'));i++)await new Promise(resolve=>setTimeout(resolve,50))
  }
})

test('native messaging paginates without exceeding the 1 MiB reply limit',async t=>{
  const a=profile(t)
  await a.start()
  await a.send(batch(...Array.from({length:1050},(_,i)=>change({...bookmark('n'+i),title:'x'.repeat(1000)}))))
  const one=a.native({action:'state'})
  assert(one.nextOffset>0)
  const two=a.native({action:'state',offset:one.nextOffset})
  assert.equal(two.nextOffset,null)
  assert.equal(new Set([...one.nodes,...two.nodes].map(n=>n.id)).size,1050)
})

async function mockStorage(t){
  const files=new Map()
  let version=0
  const srv=createServer(async(req,res)=>{
    const key=req.url,prev=files.get(key)
    let value=''
    for await (const chunk of req)value+=chunk
    const finish=(code,data='')=>{res.writeHead(code);res.end(data)}
    if(req.method==='GET'){
      if(!prev)return finish(404)
      res.setHeader('ETag',prev.tag)
      return finish(200,prev.value)
    }
    if(req.headers['if-match'] && req.headers['if-match']!==prev?.tag)return finish(412)
    if(req.headers['if-none-match']==='*' && prev)return finish(412)
    if(req.method==='DELETE'){files.delete(key);return finish(204)}
    files.set(key,{tag:'"'+(++version)+'"',value})
    finish(201)
  })
  srv.listen(0,'127.0.0.1')
  await once(srv,'listening')
  t.after(()=>{srv.closeAllConnections();srv.close()})
  return {url:'http://127.0.0.1:'+srv.address().port,files}
}

for(const kind of ['webdav','s3']){
  test(kind+' two local daemons, conditional sync, conflicts and protected credentials',{skip:process.platform!=='win32'},async t=>{
    const {url,files}=await mockStorage(t)
    const a=profile(t), b=profile(t)
    const password='local-fixture-secret'
    for (const device of [a,b]){
      await device.start()
      await device.send({action:'configure',kind,spaceId:'work',endpoint:kind==='webdav'?url+'/work.json':url,username:'access',password,bucket:'bookmarks',region:'us-east-1'})
      assert(!JSON.stringify(await device.send()).includes(password))
      assert(!readFileSync(join(device.dir,'yopo.db')).includes(password))
    }
    const sync={action:'sync',spaceId:'work'}
    const n=bookmark('project')
    await a.send(batch(change(n)))
    await a.send(sync)
    assert.equal(files.size,1)
    await b.send(sync)
    assert.deepEqual((await b.send()).nodes,[n])
    await a.send(batch(change({...n,title:'office'},n)))
    await b.send(batch(change({...n,url:'https://new.example/'},n)))
    await a.send(sync);await b.send(sync);await a.send(sync)
    const merged={...n,title:'office',url:'https://new.example/'}
    assert.deepEqual((await a.send()).nodes,[merged])
    await a.send(batch(change({...merged,title:'first'},merged)))
    await b.send(batch(change({...merged,title:'second'},merged)))
    await a.send(sync)
    assert.equal((await b.request(sync)).ok,false)
    const conflict=await b.send()
    assert(conflict.sync.find(s=>s.spaceId==='work').conflict)
    await b.send({...sync,resolve:'remote',revision:conflict.revision})
    assert.equal((await b.send()).nodes[0].title,'first')
    const previous=(await a.send()).nodes[0]
    await a.send(batch(change({...previous,deletedAt:Date.now()},previous)))
    await a.send(sync)
    assert.equal((await b.request(sync)).ok,false)
    assert.equal((await b.send()).nodes[0].deletedAt,null,'an entire space must not disappear automatically')
    files.clear()
    assert.equal((await b.request(sync)).ok,false)
    assert.equal(files.size,0)
  })
}

test('first-contact conflict cannot overwrite a vanished object',{skip:process.platform!=='win32'},async t=>{
  const {url,files}=await mockStorage(t)
  const a=profile(t)
  await a.start()
  await a.send({action:'configure',kind:'webdav',spaceId:'work',endpoint:url+'/s.json',username:'user',password:'test'})
  const other={schema:1,space:{id:'work',name:'Work'},nodes:{a:bookmark('a')}}
  files.set('/s.json',{value:JSON.stringify(other),tag:'"v1"'})
  await a.send(batch(change(bookmark('b'))))
  const sync={action:'sync',spaceId:'work'}
  assert.equal((await a.request(sync)).ok,false)
  const state=await a.send()
  assert(state.sync.find(s=>s.spaceId==='work').conflict)
  files.clear()
  assert.equal((await a.request({...sync,resolve:'remote',revision:state.revision})).ok,false)
  assert.equal(files.size,0)
  assert.deepEqual((await a.send()).nodes,[bookmark('b')])
})

const syncDefault={action:'syncDefault'}
const defaultConfig=(kind,url)=>({
  action:'configureDefault',kind,endpoint:kind==='webdav'?url+'/dav/library':url,
  username:'access',password:'default-fixture-password',bucket:'bookmarks',region:'us-east-1'
})
const syncRow=(state,id)=>state.sync.find(row=>row.spaceId===id)
const libraryPath=kind=>kind==='webdav'?'/dav/library/yopo-library.json':'/bookmarks/yopo/v1/yopo.library.json'
function readLibrary(files,kind='webdav'){
  const file=files.get(libraryPath(kind))
  assert.ok(file,'expected a shared library object at '+libraryPath(kind))
  const library=JSON.parse(file.value)
  assert.equal(library.schema,1)
  return library.spaces
}

test('a conflicting workspace does not block the rest of the library', {skip:process.platform!=='win32'},async t=>{
  const {url,files}=await mockStorage(t)
  const a=profile(t), b=profile(t), config=defaultConfig('webdav',url)
  const base=bookmark('shared')
  await a.start()
  await a.send(batch(change(base)))
  await a.send(config)
  await a.send(syncDefault)
  await b.start()
  await b.send(config)
  await b.send(syncDefault)
  await a.send(batch(change({...base,title:'device A'},base)))
  await a.send(syncDefault)
  const second=bookmark('added-at-home','home')
  await b.send(batch(change({...base,title:'device B'},base),change(second)))
  await b.send(syncDefault)
  const state=await b.send()
  assert(syncRow(state,'work').conflict)
  assert(!syncRow(state,'home').conflict)
  const remote=readLibrary(files)
  assert.deepEqual(remote.home.nodes[second.id],second)
  assert.equal(remote.work.nodes.shared.title,'device A')
  await b.send({action:'sync',spaceId:'work',resolve:'remote',revision:state.revision})
  const fixed=await b.send()
  assert(!syncRow(fixed,'work').conflict)
  assert.equal(fixed.nodes.find(n=>n.id==='shared').title,'device A')
  assert.deepEqual(fixed.nodes.find(n=>n.id===second.id),second)
})

for(const kind of ['webdav','s3']){
  test(kind+' default store shares one library, discovers new spaces and keeps local changes private',
    {skip:process.platform!=='win32'},async t=>{
      const {url,files}=await mockStorage(t)
      const a=profile(t), b=profile(t), config=defaultConfig(kind,url)
      const space={id:'research',name:'资料库'}
      const project=bookmark('project'), article=bookmark('article',space.id)
      await a.start()
      await a.send(batch(change(project)))
      await a.send(config)
      await a.send(syncDefault)
      await b.start()
      // A WebDAV directory with or without a trailing slash identifies the same library.
      await b.send(kind==='webdav'?{...config,endpoint:config.endpoint+'/'}:config)
      await b.send(syncDefault)
      assert.deepEqual((await b.send()).nodes,[project])
      await a.send({action:'space',space})
      await a.send(batch(change(article)))
      await a.send({action:'sync',spaceId:space.id})
      assert.deepEqual([...files.keys()],[libraryPath(kind)])
      const remote=readLibrary(files,kind)
      assert.deepEqual(remote[space.id].nodes[article.id],article)
      assert.deepEqual(remote.work.nodes[project.id],project)
      await b.send(syncDefault)
      const state=await b.send()
      assert.deepEqual(state.spaces.find(s=>s.id===space.id),space)
      assert.deepEqual(state.nodes.find(n=>n.id===article.id),article)
      assert.equal(state.defaultSync.kind,kind)
      assert.equal(state.defaultSync.username,config.username)
      assert.equal(typeof state.defaultSync.lastSync,'number')
      assert.equal(state.defaultSync.error,null)
      assert.equal(state.defaultSync.dirty,false)
      for(const id of ['work','home',space.id]){
        const row=syncRow(state,id)
        assert.equal(row.mode,'inherit')
        assert.equal(row.kind,kind)
      }
      for(const payload of [state,b.native({action:'state'}),[...files.values()]]){
        assert(!JSON.stringify(payload).includes(config.password))
      }
      for(const name of ['yopo.db','yopo.db-wal']){
        const file=join(b.dir,name)
        if(existsSync(file))assert(!readFileSync(file).includes(config.password))
      }
      // Opting out must neither delete the last cloud copy nor publish later edits.
      await b.send({action:'configure',spaceId:space.id,kind:'local'})
      const privateTitle='draft-on-device-b'
      const renamed={...project,title:'更新的项目'}
      await b.send(batch(change({...article,title:privateTitle},article),change(renamed,project)))
      await b.send(syncDefault)
      const updated=readLibrary(files,kind)
      assert.deepEqual(updated[space.id].nodes[article.id],article)
      assert.deepEqual(updated.work.nodes[project.id],renamed)
      assert(!JSON.stringify(updated).includes(privateTitle))
      await a.send(syncDefault)
      assert.deepEqual((await a.send()).nodes.find(n=>n.id===article.id),article)
    })
}

test('default settings preserve custom file and local-only overrides across restart, disable and revert',
  {skip:process.platform!=='win32'},async t=>{
    const {url,files}=await mockStorage(t)
    const a=profile(t), config=defaultConfig('webdav',url)
    await a.start()
    assert.equal((await a.send()).defaultSync.kind,'local')
    const custom={action:'configure',spaceId:'work',kind:'webdav',endpoint:url+'/office.json',
      username:'office',password:'office-fixture-password'}
    await a.send(custom)
    await a.send({action:'configure',spaceId:'home',kind:'local'})
    await a.send({action:'space',space:{id:'reading',name:'阅读'}})
    await a.send(config)
    await a.send({action:'space',space:{id:'private',name:'仅本地'},localOnly:true})
    const work=bookmark('office-only')
    await a.send(batch(change(work),change(bookmark('hidden','home')),
      change(bookmark('secret-link','private')),change(bookmark('book','reading'))))
    await a.send(syncDefault)
    assert.deepEqual(Object.keys(readLibrary(files)),['reading'])
    assert(!files.has('/office.json'),'custom endpoints require a first manual sync')
    await a.send({action:'sync',spaceId:'work'})
    assert.deepEqual(JSON.parse(files.get('/office.json').value).nodes[work.id],work)
    await a.stop()
    await a.start()
    const checkOverrides=state=>{
      const office=syncRow(state,'work')
      assert.equal(office.mode,'custom')
      assert.equal(office.endpoint,custom.endpoint)
      assert.equal(office.username,custom.username)
      assert.equal(syncRow(state,'home').mode,'local')
      assert.equal(syncRow(state,'private').mode,'local')
      assert.equal(syncRow(state,'reading').mode,'inherit')
      assert(!JSON.stringify(state).includes(custom.password))
    }
    checkOverrides(await a.send())
    await a.send({action:'configureDefault',kind:'local'})
    const disabled=await a.send()
    checkOverrides(disabled)
    assert.equal(disabled.defaultSync.kind,'local')
    assert.equal(syncRow(disabled,'reading').kind,'local')
    assert.deepEqual(Object.keys(readLibrary(files)),['reading'])
    await a.send(config)
    await a.send(syncDefault)
    checkOverrides(await a.send())
    await a.send({action:'configure',spaceId:'work',kind:'inherit'})
    await a.send({action:'configure',spaceId:'home',kind:'inherit'})
    await a.send(syncDefault)
    const published=readLibrary(files)
    assert.deepEqual(Object.keys(published).sort(),['home','reading','work'])
    assert.deepEqual(published.work.nodes[work.id],work)
    assert.deepEqual(JSON.parse(files.get('/office.json').value).nodes[work.id],work)
    assert.equal(syncRow(await a.send(),'work').mode,'inherit')
  })

test('saving a default directory automatically syncs a new inherited space without a manual command',
  {skip:process.platform!=='win32'},async t=>{
    const {url,files}=await mockStorage(t)
    const a=profile(t)
    await a.start()
    await a.send(defaultConfig('webdav',url))
    const space={id:'afterSetup',name:'新空间'}
    const node=bookmark('autopublish',space.id)
    await a.send({action:'space',space})
    await a.send(batch(change(node)))
    const until=Date.now()+10000
    while(Date.now()<until){
      const state=await a.send()
      if(state.defaultSync.lastSync && !state.defaultSync.dirty &&
        files.get(libraryPath('webdav'))?.value.includes(node.id))break
      await new Promise(resolve=>setTimeout(resolve,100))
    }
    const state=await a.send()
    assert.equal(state.defaultSync.error,null)
    assert.equal(typeof state.defaultSync.lastSync,'number')
    assert.equal(state.defaultSync.dirty,false)
    assert.deepEqual(readLibrary(files)[space.id].nodes[node.id],node)
  })

test('Firefox native messaging accepts only the Yopo manifest path and exact Gecko ID',async t=>{
  const a=profile(t)
  await a.start()
  const manifest=join(a.dir,'app.yopo.native.json')
  const id='yopo@local.yopo.app'
  const body=Buffer.from(JSON.stringify({action:'state'}))
  const head=Buffer.alloc(4)
  head.writeUInt32LE(body.length)
  const launch=args=>spawnSync(exe,args,{
    env:{...process.env,YOPO_DATA_DIR:a.dir,YOPO_PORT:'0'},
    input:Buffer.concat([head,body]),timeout:10000,windowsHide:true
  })
  const reply=launch([manifest,id])
  assert.equal(reply.status,0,String(reply.stderr))
  assert.equal(reply.stdout.readUInt32LE(),reply.stdout.length-4)
  const state=JSON.parse(reply.stdout.subarray(4))
  assert.equal(state.ok,true,state.error)
  assert.equal(state.url,a.base)
  for(const args of [
    [manifest], [manifest,'other@local.yopo.app'], [manifest,id,'extra'],
    ['app.yopo.native.json',id], [join(a.dir,'other.json'),id]
  ]){
    const rejected=launch(args)
    assert.equal(rejected.status,1)
    assert.equal(rejected.stdout.length,0)
  }
})
