// Node >=22. Integration tests always use fresh directories and ephemeral loopback ports.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, readFileSync, existsSync, mkdirSync, writeFileSync, copyFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'

// Unix integration runs opt in only with an isolated test keychain or Secret Service.
const testCredentials = process.platform === 'win32' || process.env.YOPO_TEST_KEYRING === '1'
const exe = process.env.YOPO_EXE || resolve('target/debug', process.platform === 'win32' ? 'yopo.exe' : 'yopo')
function profile(t, executable=exe) {
  const dir = mkdtempSync(join(tmpdir(),'yopo-test-'))
  const env = {...process.env,YOPO_DATA_DIR:dir,YOPO_PORT:'0'}
  let child, base
  function cli(name, input){
    const proc = spawnSync(executable,[name],{env,input,timeout:15000,windowsHide:true,maxBuffer:2**21})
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
    async start(overrides={}){
      child=spawn(executable,['serve'],{env:{...env,...overrides},windowsHide:true})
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
test('installer handshake proves host registration without starting a daemon or creating a library', t=>{
  const a=profile(t)
  const result=a.native({action:'hostInfo'})
  assert.equal(result.ok,true)
  assert.match(result.hostVersion,/^\d+\.\d+\.\d+/)
  assert.equal(result.desktopUpdateVersion,1)
  assert(['local','preview','release'].includes(result.buildChannel))
  if (result.buildId || result.buildChannel !== 'local') assert.match(result.buildId,/^[a-f0-9]{8}$/i)
  for(const file of ['session.json','yopo.db','inbox.db']) assert(!existsSync(join(a.dir,file)))
})

test('desktop update rejects caller-controlled URLs before any request or service wake',async t=>{
  const a=profile(t)
  const invalid={action:'checkDesktopUpdate',endpoint:'https://example.invalid/private'}
  assert.equal(a.native({...invalid,wake:false}).ok,false)
  assert.equal(a.native({action:'checkDesktopUpdate',wake:true}).ok,false)
  for(const file of ['session.json','yopo.db','inbox.db']) assert(!existsSync(join(a.dir,file)))
  await a.start()
  assert.equal((await a.send()).desktopUpdateVersion,1)
  assert.equal((await a.request(invalid)).ok,false)
})

function bookmark(id,spaceId='work'){
  return {id,spaceId,title:id,url:'https://example.com/',parentId:null,sort:10,type:'bookmark',deletedAt:null}
}
const change=(after,before=null)=>({before,after})
const batch=(...changes)=>({action:'apply',clientId:'first',id:crypto.randomUUID(),changes})
const transfer=(revision,...changes)=>({...batch(...changes),transfer:true,revision})
const move=(node,spaceId,fields={})=>change({...node,spaceId,...fields},node)

test('transactional Web/native transfer validates the full tree, deduplicates and restores a snapshot',async t=>{
  const a=profile(t)
  await a.start()
  const first=await a.send()
  assert.equal(first.transferVersion,1)
  assert.equal(a.native({action:'state'}).transferVersion,1)
  assert.deepEqual(first.spaces.find(s=>s.id==='public'),{id:'public',name:'公共空间'})
  assert.equal(syncRow(first,'public').mode,'inherit')
  assert.equal((await a.request({action:'space',space:{id:'public',name:'私用'}})).ok,false)
  await a.send({action:'space',space:{id:'ordinary',name:'公共空间'},localOnly:true})
  const root={...bookmark('folder'),type:'folder',url:''}
  const sub={...root,id:'sub',parentId:root.id}
  const leaf={...bookmark('leaf'),parentId:sub.id}
  const duplicateUrl=bookmark('same-url')
  const trashed={...bookmark('retired'),deletedAt:1234,parentId:root.id}
  const imported=bookmark('previously-fixed','public')
  const nodes=[root,sub,leaf,duplicateUrl,trashed]
  await a.send(batch(...nodes.map(n=>change(n))))
  const before=await a.send(), rev=before.revision
  const steps=[move(leaf,'public'),move(sub,'public'),move(root,'public')]
  const reject=async cmd=>assert.equal((await a.request(cmd)).ok,false)
  await reject(batch(...steps))
  await reject(transfer(undefined,...steps))
  await reject(transfer(rev-1,...steps))
  const refused=a.native(transfer(rev-1,...steps))
  assert.equal(refused.ok,false)
  assert.equal(refused.rejected,true,'a daemon response distinguishes a refusal from an uncertain write')
  await reject(transfer(rev,...steps.slice(1))) // missing grandchild
  await reject(transfer(rev,...steps,steps[0]))
  await reject(transfer(rev,change(leaf)))
  await reject(transfer(rev,move(root,'work',{parentId:sub.id})))
  await reject(transfer(rev,move(duplicateUrl,'home',{parentId:'absent'})))
  await reject(transfer(rev,move(duplicateUrl,'home',{deletedAt:11})))
  await reject(transfer(rev,move({...duplicateUrl,title:'stale'},'public')))
  assert.deepEqual(await a.send(),before)
  const op=transfer(rev,...steps,move(duplicateUrl,'home'),change(imported))
  const applied=a.native(op)
  assert.equal(applied.status,'committed',applied.error)
  assert.equal((await a.send(op)).revision,applied.revision)
  await reject({...op,changes:steps})
  const after=await a.send()
  assert.equal(after.revision,rev+1)
  assert.equal(after.snapshots.length,before.snapshots.length+1)
  assert.equal(after.nodes.length,nodes.length+1)
  for(const {after:node} of op.changes) assert.deepEqual(after.nodes.find(n=>n.id===node.id),node)
  assert.deepEqual(after.nodes.find(n=>n.id===trashed.id),{...trashed,parentId:null})
  await a.send({action:'restore',snapshotId:after.snapshots[0].id,revision:after.revision})
  const restored=await a.send()
  for(const n of nodes)assert.deepEqual(restored.nodes.find(item=>item.id===n.id),n)
  assert(restored.nodes.find(n=>n.id===imported.id).deletedAt)
  await a.stop()
  const offline=a.native({...transfer(restored.revision,...steps),wake:false})
  assert.equal(offline.ok,false)
  assert.equal(offline.rejected,undefined,'transport failures are not definitive rejections')
  await a.start()
  assert.deepEqual((await a.send()).nodes,restored.nodes,'offline native transfer must not replay via inbox')
})

test('local API, atomic tree edits, recovery, optimistic merge and replay',async t=>{
  const a=profile(t)
  await a.start()
  assert.equal((await fetch(a.base+'/api/state')).status,403)
  assert.equal((await fetch(a.base+'/api/state',{headers:{'X-Yopo':1,Origin:'https://unrelated.example'}})).ok,false)
  assert.equal((await fetch(a.base+'/api/command',{method:'POST',
    headers:{'X-Yopo':'1','Content-Type':'application/json',Origin:'null'},
    body:JSON.stringify({action:'snapshot'})})).ok,false)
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
  const dropReply=new Set()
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
    if(dropReply.delete(key)) return req.socket.destroy()
    finish(201)
  })
  srv.listen(0,'127.0.0.1')
  await once(srv,'listening')
  t.after(()=>{srv.closeAllConnections();srv.close()})
  return {url:'http://127.0.0.1:'+srv.address().port,files,dropReply}
}

for(const kind of ['webdav','s3']){
  test(kind+' two local daemons, conditional sync, conflicts and protected credentials',{skip:!testCredentials},async t=>{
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

test('first-contact conflict cannot overwrite a vanished object',{skip:!testCredentials},async t=>{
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
  assert.equal(library.schema,library.spaces.public ? 2 : 1)
  for(const snapshot of Object.values(library.spaces))assert.equal(snapshot.schema,1)
  return library.spaces
}

test('missing Linux D-Bus preserves protected credentials and offline edits until sync resumes',
  {skip:process.platform!=='linux'||!testCredentials},async t=>{
    const {DatabaseSync}=await import('node:sqlite')
    const {url,files}=await mockStorage(t)
    const a=profile(t), config=defaultConfig('webdav',url)
    const update={...config,username:'other',password:crypto.randomUUID()}
    function stored(){
      const path=join(a.dir,'yopo.db')
      for(const name of [path,path+'-wal']){
        const bytes=readFileSync(name)
        for(const password of [config.password,update.password])assert(!bytes.includes(password))
      }
      const db=new DatabaseSync(path,{readOnly:true})
      try{return db.prepare('SELECT username,secret FROM default_sync').get()}
      finally{db.close()}
    }
    await a.start()
    await a.send(config)
    await a.send(syncDefault)
    const before=stored()
    await a.stop()
    await a.start({DBUS_SESSION_BUS_ADDRESS:'unix:path='+join(a.dir,'missing-bus')})
    for(const command of [syncDefault,update]){
      const result=await a.request(command)
      assert.equal(result.ok,false)
      assert.match(result.error,/Secret Service/)
    }
    const local=bookmark('offline')
    await a.send(batch(change(local)))
    assert.deepEqual((await a.send()).nodes,[local])
    assert.deepEqual(stored(),before)
    await a.stop()
    await a.start()
    await a.send(syncDefault)
    assert.deepEqual(readLibrary(files).work.nodes.offline,local)
  })

test('bookmark userinfo survives native transfer, restart and WebDAV sync, without relaxing endpoint rules',
  {skip:!testCredentials},async t=>{
    const {url,files}=await mockStorage(t)
    const a=profile(t), b=profile(t)
    const config=defaultConfig('webdav',url)
    await a.start()
    await b.start()
    const invalid=await a.request({...config,endpoint:url.replace('://','://fixture:fake@')+'/dav'})
    assert.equal(invalid.ok,false)
    assert.equal(files.size,0)
    const folder={...bookmark('tests'),type:'folder',url:''}
    const link={...bookmark('local-test'),parentId:folder.id,url:'http://qa:p%40ss%3Aword@localhost:8080/tools?a=1#test'}
    const msg=transfer((await a.send()).revision,change(folder),change(link))
    assert.equal(a.native(msg).status,'committed')
    await a.stop()
    await a.start()
    await a.send(config)
    await a.send(syncDefault)
    assert.deepEqual(readLibrary(files).work.nodes[link.id],link)
    await b.send(config)
    await b.send(syncDefault)
    assert.deepEqual(b.native({action:'state'}).nodes.find(n=>n.id===link.id),link)
    for(const value of ['https://test:dummy@','ftp://test:dummy@example.org/','javascript:alert(1)']){
      assert.equal((await b.request(batch(change({...bookmark('bad-url'),url:value})))).ok,false)
    }
    assert.equal((await b.send()).nodes.length,2)
  })

test('only a shared library with public upgrades to v2 and fences out v1 writers',
  {skip:!testCredentials},async t=>{
    const {url,files}=await mockStorage(t)
    const a=profile(t),config=defaultConfig('webdav',url)
    await a.start()
    await a.send({action:'configure',kind:'local',spaceId:'public'})
    await a.send(batch(change(bookmark('kept'))))
    await a.send(config)
    await a.send(syncDefault)
    assert.equal(readLibrary(files).public,undefined)
    await a.send({action:'configure',kind:'inherit',spaceId:'public'})
    await a.send(syncDefault)
    const shared=readLibrary(files)
    assert.equal(shared.public.builtin,true)
    assert.deepEqual(shared.work.nodes.kept,bookmark('kept'))
    const original=files.get(libraryPath('webdav'))
    // Exercise a real pre-upgrade binary when one is supplied by a release check.
    if(process.env.YOPO_LEGACY_EXE){
      const legacy=profile(t,process.env.YOPO_LEGACY_EXE)
      await legacy.start()
      await legacy.send(batch(change(bookmark('legacy-write','home'))))
      await legacy.send(config)
      const reply=await legacy.request(syncDefault)
      assert.equal(reply.ok,false)
      assert.match(reply.error,/格式|版本/)
      assert.deepEqual(files.get(libraryPath('webdav')),original)
      assert.deepEqual((await legacy.send()).nodes,[bookmark('legacy-write','home')])
    }
    await a.send(syncDefault)
    assert.deepEqual(files.get(libraryPath('webdav')),original)
  })

test('move followed by deletion cannot bypass offline bulk removal limits',
  {skip:!testCredentials},async t=>{
    const {url,files}=await mockStorage(t)
    const a=profile(t), b=profile(t), config=defaultConfig('webdav',url)
    const all=Array.from({length:10},(_,i)=>bookmark('keep'+i))
    await a.start()
    await a.send(batch(...all.map(n=>change(n))))
    await a.send(config)
    await a.send(syncDefault)
    await b.start()
    await b.send(config)
    await b.send(syncDefault)
    const before=await b.send()
    await b.stop()
    // Two regular deletions and two transferred tombstones are 40% together.
    const moves=all.slice(0,2).map(n=>move(n,'public'))
    await a.send(transfer((await a.send()).revision,...moves))
    const remove=[...moves.map(c=>c.after),...all.slice(2,4)]
    await a.send(batch(...remove.map(n=>change({...n,deletedAt:1234},n))))
    await a.send(syncDefault)
    const file=files.get(libraryPath('webdav'))
    await b.start()
    const response=await b.request(syncDefault)
    assert.equal(response.ok,false)
    assert.match(response.error,/移除 4 个条目/)
    const unchanged=await b.send()
    assert.deepEqual(unchanged.nodes,before.nodes)
    assert.equal(unchanged.revision,before.revision)
    assert.deepEqual(files.get(libraryPath('webdav')),file)
  })

for(const kind of ['webdav','s3']){
  test(kind+' shared library moves a full tree in both directions by stable ID',
    {skip:!testCredentials},async t=>{
      const {url,files}=await mockStorage(t)
      const a=profile(t), b=profile(t), config=defaultConfig(kind,url)
      // A pre-upgrade library with no public space should be adopted intact.
      const parent={...bookmark('parent'),type:'folder',url:''}
      const child={...bookmark('child'),parentId:parent.id}
      const work={schema:1,space:{id:'work',name:'工作'},nodes:{parent,child}}
      files.set(libraryPath(kind),{value:JSON.stringify({schema:1,spaces:{work}}),tag:'"old"'})
      for (const device of [a,b]){
        await device.start()
        await device.send(config)
        await device.send(syncDefault)
        assert.equal((await device.send()).nodes.length,2)
      }
      const intoPublic=transfer((await a.send()).revision,move(parent,'public'),move(child,'public'))
      await a.send(intoPublic)
      const pending=await a.send()
      assert(syncRow(pending,'work').dirty && syncRow(pending,'public').dirty)
      await a.send(syncDefault)
      await b.send(syncDefault)
      const other=await b.send()
      assert.deepEqual(other.nodes,(await a.send()).nodes)
      assert.equal(other.nodes.length,2)
      assert(other.nodes.every(n=>n.spaceId==='public' && n.deletedAt===null))
      const published=readLibrary(files,kind)
      assert.deepEqual(published.work.nodes,{})
      assert.equal(published.public.nodes.child.parentId,parent.id)
      assert.equal(published.public.builtin,true)
      await b.send(transfer(other.revision,...other.nodes.map(n=>move(n,'home'))))
      await b.send(syncDefault)
      await a.send(syncDefault)
      const recovered=await a.send()
      assert.deepEqual(recovered.nodes,[{...child,spaceId:'home'},{...parent,spaceId:'home'}])
      assert.deepEqual(recovered.nodes,(await b.send()).nodes)
      assert(!recovered.defaultSync.dirty)
      assert.deepEqual(readLibrary(files,kind).public.nodes,{})
      const tag=files.get(libraryPath(kind)).tag
      await a.send(syncDefault)
      assert.equal(files.get(libraryPath(kind)).tag,tag,'unchanged library must not be rewritten')
    })
}

test('a concurrent transfer and edit cannot overwrite either version or split the tree',
  {skip:!testCredentials},async t=>{
    const {url,files}=await mockStorage(t)
    const a=profile(t), b=profile(t), config=defaultConfig('webdav',url)
    const original=bookmark('book')
    await a.start()
    await a.send(batch(change(original)))
    await a.send(config)
    await a.send(syncDefault)
    await b.start()
    await b.send(config)
    await b.send(syncDefault)
    await a.send(transfer((await a.send()).revision,move(original,'public')))
    await a.send(syncDefault)
    const tag=files.get(libraryPath('webdav')).tag
    const edit={...original,title:'B offline'}
    await b.send(batch(change(edit,original)))
    const result=await b.request(syncDefault)
    assert.equal(result.ok,false)
    assert.match(result.error,/冲突/)
    assert.deepEqual((await b.send()).nodes,[edit])
    assert.equal(files.get(libraryPath('webdav')).tag,tag)
    assert.deepEqual(readLibrary(files).public.nodes.book,{...original,spaceId:'public'})
  })

function newPublicTree(prefix,parentId=null,reverse=false){
  const root={...bookmark(prefix+'-root','public'),type:'folder',title:'资料',parentId,url:''}
  const folder={...root,id:prefix+'-inner',title:'参考',parentId:root.id}
  const left={...bookmark(prefix+'-item1','public'),title:'A',parentId:folder.id,sort:reverse?20:10}
  const right={...left,id:prefix+'-item2',title:'B',sort:reverse?10:20}
  return [root,folder,left,right]
}

test('independent public imports with different IDs and the same ordered subtree require review',
  {skip:!testCredentials},async t=>{
    const {url,files}=await mockStorage(t)
    const a=profile(t),b=profile(t),config=defaultConfig('webdav',url)
    const parent={...bookmark('same-parent','public'),type:'folder',url:''}
    await a.start()
    await a.send(batch(change(parent)))
    await a.send(config)
    await a.send(syncDefault)
    await b.start()
    await b.send(config)
    await b.send(syncDefault)
    const left=newPublicTree('left',parent.id)
    const right=newPublicTree('right',parent.id).map(n=>({...n,sort:n.sort*100}))
    await a.send(transfer((await a.send()).revision,...left.map(n=>change(n))))
    await b.send(transfer((await b.send()).revision,...right.map(n=>change(n))))
    const bBefore=await b.send()
    await a.send(syncDefault)
    const file=files.get(libraryPath('webdav'))
    const attempt=await b.send(syncDefault)
    assert.equal(attempt.conflicts,1)
    const conflict=await b.send()
    assert.equal(syncRow(conflict,'public').conflict,true)
    assert.match(syncRow(conflict,'public').error,/独立添加/)
    assert.deepEqual(conflict.nodes,bBefore.nodes)
    assert.deepEqual(files.get(libraryPath('webdav')),file)
    // Resolve explicitly. No ID rewrites, automatic discard, or duplicate live copy.
    await b.send({action:'sync',spaceId:'public',resolve:'remote',revision:conflict.revision})
    const resolved=await b.send()
    assert.equal(syncRow(resolved,'public').conflict,false)
    assert.deepEqual(resolved.nodes.filter(n=>n.deletedAt===null).map(n=>n.id).sort(),[parent,...left].map(n=>n.id).sort())
    assert.deepEqual(resolved.nodes.filter(n=>n.deletedAt!==null).map(n=>n.id).sort(),right.map(n=>n.id).sort())
  })

test('one-sided repeats, identical subtrees in different folders, and different orders remain distinct',
  {skip:!testCredentials},async t=>{
    const {url}=await mockStorage(t)
    const a=profile(t),b=profile(t),config=defaultConfig('webdav',url)
    const folder={...bookmark('first','public'),type:'folder',url:''}
    const other={...folder,id:'second'}
    await a.start()
    await a.send(batch(change(folder),change(other)))
    await a.send(config)
    await a.send(syncDefault)
    await b.start()
    await b.send(config)
    await b.send(syncDefault)
    const left=[...newPublicTree('a',folder.id),...newPublicTree('intentional',folder.id),...newPublicTree('normal')]
    const right=[...newPublicTree('b',other.id),...newPublicTree('reversed',null,true)]
    await a.send(batch(...left.map(n=>change(n))))
    await b.send(batch(...right.map(n=>change(n))))
    await a.send(syncDefault)
    assert.equal((await b.send(syncDefault)).conflicts,0)
    await a.send(syncDefault)
    const state=await a.send()
    assert.equal(state.nodes.length,2+left.length+right.length)
    assert.deepEqual(state.nodes,(await b.send()).nodes)
  })

for(const interveningEdit of [false,true]){
  test('lost WebDAV PUT response after transfer: '+(interveningEdit?'different remote bytes stay protected':'a verified receipt survives restart'),
    {skip:!testCredentials},async t=>{
      const {url,files,dropReply}=await mockStorage(t)
      const a=profile(t), config=defaultConfig('webdav',url)
      const original=bookmark('stable')
      await a.start()
      await a.send(batch(change(original)))
      await a.send(config)
      await a.send(syncDefault)
      const step=move(original,'public'), path=libraryPath('webdav')
      await a.send(transfer((await a.send()).revision,step))
      dropReply.add(path)
      const lost=await a.request(syncDefault)
      assert.equal(lost.ok,false)
      assert(!dropReply.has(path))
      assert.deepEqual(readLibrary(files).public.nodes.stable,step.after)
      await a.stop()
      if(interveningEdit){
        const bundle=JSON.parse(files.get(path).value)
        bundle.spaces.public.nodes.stable.title='other-device'
        files.set(path,{value:JSON.stringify(bundle),tag:'"intervening"'})
      }
      const remote=files.get(path)
      await a.start()
      const edited={...step.after,title:'post-transfer edit'}
      await a.send(batch(change(edited,step.after)))
      const result=await a.request(syncDefault)
      assert.deepEqual((await a.send()).nodes,[edited])
      if(interveningEdit){
        assert.equal(result.ok,false)
        assert.match(result.error,/冲突/)
        assert.deepEqual(files.get(path),remote)
      }else{
        assert.equal(result.ok,true,result.error)
        assert.deepEqual(readLibrary(files).work.nodes,{})
        assert.deepEqual(readLibrary(files).public.nodes,{stable:edited})
        assert.equal((await a.send()).defaultSync.dirty,false)
        const accepted=files.get(path)
        await a.send(syncDefault)
        assert.deepEqual(files.get(path),accepted)
      }
    })
}

test('a newly imported parent, retained trash and independent simultaneous moves converge',
  {skip:!testCredentials},async t=>{
    const {url,files}=await mockStorage(t)
    const a=profile(t), b=profile(t), config=defaultConfig('webdav',url)
    const old={...bookmark('old'),type:'folder',url:''}
    const archived={...bookmark('archived'),deletedAt:123,parentId:old.id}
    const second=bookmark('second','home')
    const target={...old,id:'target',spaceId:'public'}
    await a.start()
    await a.send(batch(change(old),change(archived),change(second)))
    await a.send(config)
    await a.send(syncDefault)
    await b.start()
    await b.send(config)
    await b.send(syncDefault)
    await a.send(transfer((await a.send()).revision,move(old,'public',{parentId:target.id}),change(target)))
    await b.send(transfer((await b.send()).revision,move(second,'work')))
    await a.send(syncDefault)
    await b.send(syncDefault)
    await a.send(syncDefault)
    assert.deepEqual((await a.send()).nodes,(await b.send()).nodes)
    const published=readLibrary(files)
    assert.deepEqual(published.public.nodes.old,{...old,spaceId:'public',parentId:target.id})
    assert.deepEqual(published.work.nodes.archived,{...archived,parentId:null})
    assert.deepEqual(published.work.nodes.second,{...second,spaceId:'work'})
    assert.deepEqual(published.home.nodes,{})
  })

test('transfers respect local-only and independent storage boundaries',
  {skip:!testCredentials},async t=>{
    const {url,files}=await mockStorage(t)
    const a=profile(t)
    await a.start()
    await a.send({action:'space',space:{id:'private',name:'保密'},localOnly:true})
    await a.send({action:'configure',spaceId:'home',kind:'local'})
    await a.send({action:'configure',spaceId:'work',kind:'webdav',endpoint:url+'/custom.json',username:'office',password:'fixture'})
    const first=bookmark('private-note','home')
    await a.send(batch(change(first)))
    await a.send(defaultConfig('webdav',url))
    await a.send(syncDefault)
    const before=await a.send()
    for(const destination of ['public','work']){
      assert.equal((await a.request(transfer(before.revision,move(first,destination)))).ok,false)
    }
    await a.send(transfer(before.revision,move(first,'private')))
    await a.send(syncDefault)
    assert.deepEqual((await a.send()).nodes,[{...first,spaceId:'private'}])
    assert(!JSON.stringify(readLibrary(files)).includes('private-note'))
    assert(!files.has('/custom.json'))
  })

test('a legacy remote public ID cannot opt an existing private collection into public bookmarks',
  {skip:!testCredentials},async t=>{
    const {url,files}=await mockStorage(t)
    const a=profile(t)
    const previous={schema:1,space:{id:'public',name:'公共空间'},nodes:{old:bookmark('old','public')}}
    const file={tag:'"legacy"',value:JSON.stringify({schema:1,spaces:{public:previous}})}
    files.set(libraryPath('webdav'),file)
    await a.start()
    await a.send(defaultConfig('webdav',url))
    assert.equal((await a.request(syncDefault)).ok,false)
    assert.deepEqual((await a.send()).nodes,[])
    assert.deepEqual(files.get(libraryPath('webdav')),file)
  })

test('a conflicting workspace does not block the rest of the library', {skip:!testCredentials},async t=>{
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
    {skip:!testCredentials},async t=>{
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
  {skip:!testCredentials},async t=>{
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
    assert.deepEqual(Object.keys(readLibrary(files)).sort(),['public','reading'])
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
    assert.deepEqual(Object.keys(readLibrary(files)).sort(),['public','reading'])
    await a.send(config)
    await a.send(syncDefault)
    checkOverrides(await a.send())
    await a.send({action:'configure',spaceId:'work',kind:'inherit'})
    await a.send({action:'configure',spaceId:'home',kind:'inherit'})
    await a.send(syncDefault)
    const published=readLibrary(files)
    assert.deepEqual(Object.keys(published).sort(),['home','public','reading','work'])
    assert.deepEqual(published.work.nodes[work.id],work)
    assert.deepEqual(JSON.parse(files.get('/office.json').value).nodes[work.id],work)
    assert.equal(syncRow(await a.send(),'work').mode,'inherit')
  })

test('saving a default directory automatically syncs a new inherited space without a manual command',
  {skip:!testCredentials},async t=>{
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

test('restore preview describes exactly the reversible changes and never writes',async t=>{
  const a=profile(t)
  await a.start()
  const n=bookmark('before')
  await a.send(batch(change(n)))
  await a.send({action:'snapshot'})
  const snapshotId=(await a.send()).snapshots[0].id
  const edited={...n,title:'After',url:'https://after.test/'}
  await a.send(batch(change(edited,n),change(bookmark('new'))))
  await a.send({action:'space',space:{id:'work',name:'Office'}})
  const first=await a.send()
  const preview=await a.send({action:'previewRestore',snapshotId})
  assert.deepEqual(await a.send(),first)
  assert.equal(preview.revision,first.revision)
  assert.deepEqual(preview.spaces,[{id:'work',before:'Office',after:'工作'}])
  assert.deepEqual(preview.changes.find(x=>x.id===n.id),{id:n.id,before:edited,after:n})
  assert(preview.changes.find(x=>x.id==='new').after.deletedAt>0)
  assert.equal(a.native({action:'previewRestore',snapshotId}).ok,false)
  await a.send({action:'snapshot'})
  assert.equal((await a.request({action:'restore',snapshotId,revision:preview.revision})).ok,false)
  const next=await a.send({action:'previewRestore',snapshotId})
  await a.send({action:'restore',snapshotId,revision:next.revision})
  const after=await a.send()
  assert.deepEqual(after.nodes.find(x=>x.id===n.id),n)
  assert(after.nodes.find(x=>x.id==='new').deletedAt>0)
  assert.equal(after.spaces.find(s=>s.id==='work').name,'工作')
})

test('retention prunes only recognized switch backups, retains receipts and forbids stale or implicit cleanup',async t=>{
  const a=profile(t)
  await a.start()
  const first=batch(change(bookmark('older')))
  await a.send(first)
  await a.send({action:'snapshot'})
  const manual=(await a.send()).snapshots[0]
  await a.send(batch(change({...bookmark('older'),deletedAt:123},bookmark('older'))))
  await a.send({action:'restore',snapshotId:manual.id,revision:(await a.send()).revision})
  const revision=(await a.send()).revision
  await a.stop()
  const { DatabaseSync }=await import('node:sqlite')
  const db=new DatabaseSync(join(a.dir,'yopo.db'))
  db.exec('UPDATE snapshots SET created_at=123; UPDATE operations SET created_at=123')
  db.close()
  const dir=join(a.dir,'native-backups')
  mkdirSync(dir,{recursive:true})
  const addBackup=(timestamp,reason='switch',clientId='profile1',mismatch=false)=>{
    const id=crypto.randomUUID()
    const path=join(dir,timestamp+'-'+reason+'-'+id+'.json')
    writeFileSync(path,JSON.stringify({action:'backup',clientId,id:mismatch?'other':id,reason,
      backup:{before:[],binding:{clientId}}}))
    return path
  }
  const oldest=addBackup(123)
  const newest=addBackup(321)
  const initial=addBackup(100,'initial')
  const other=addBackup(111,'switch','profile2')
  const unrelated=addBackup(99,'switch','profile1',true)
  await a.start()
  const noop=await a.send({action:'previewCleanup',days:0})
  assert.equal(noop.operations+noop.snapshots+noop.backups,0)
  const preview=await a.send({action:'previewCleanup',days:30})
  assert.equal(preview.revision,revision)
  assert.equal(preview.operations,4)
  assert.equal(preview.snapshots,1)
  assert.equal(preview.backups,1)
  const cmd={action:'cleanup',revision,token:preview.token,days:30}
  assert.equal((await a.request(cmd)).ok,false)
  assert.equal((await a.request({...cmd,confirmed:true,days:7})).ok,false)
  assert.equal((await a.request({...cmd,confirmed:true,revision:revision-1})).ok,false)
  assert(existsSync(oldest))
  await a.send({...cmd,confirmed:true})
  for(const path of [initial,newest,unrelated,other]) assert(existsSync(path))
  assert(!existsSync(oldest))
  const final=await a.send()
  assert.equal(final.revision,revision)
  assert.equal(final.retention.days,30)
  assert.equal(final.snapshots.length,2)
  assert(final.snapshots.find(s=>s.id===manual.id))
  assert.equal((await a.send(first)).revision,1)
  assert.equal((await a.request({...first,clientId:'hijacked'})).ok,false)
  assert.equal((await a.send()).revision,revision)
  await a.stop()
  await a.start()
  assert.equal((await a.send()).retention.days,30)
  assert.equal((await a.send(first)).revision,1)
  assert.equal((await a.send(batch(change(bookmark('later'))))).revision,revision+1)
})

test('item-level review preserves both backups, rejects partial, stale and inconsistent selections',
  {skip:!testCredentials},async t=>{
    const {url,files}=await mockStorage(t)
    const a=profile(t),b=profile(t),config=defaultConfig('webdav',url)
    await a.start()
    await b.start()
    const initial=[bookmark('x'),bookmark('y')]
    await a.send(batch(...initial.map(n=>change(n))))
    for(const p of [a,b]){await p.send(config);await p.send(syncDefault)}
    const folder={...bookmark('folder'),type:'folder',url:''}
    const child={...bookmark('child'),parentId:folder.id}
    await a.send(batch(...initial.map(n=>change({...n,title:'Remote '+n.id},n)),change(folder),change(child)))
    await b.send(batch(...initial.map(n=>change({...n,title:'Local '+n.id},n))))
    await a.send(syncDefault)
    await b.send(syncDefault)
    const local=await b.send()
    const before=files.get(libraryPath('webdav')).value
    const preview=await b.send({action:'previewConflict',spaceId:'work'})
    assert.equal(preview.items.length,4)
    assert.equal(preview.items.find(n=>n.id==='child').local,null)
    assert.equal(preview.items.find(n=>n.id==='x').remote.title,'Remote x')
    const choices={folder:'remote',child:'remote',x:'local',y:'remote'}
    const command={action:'sync',spaceId:'work',resolve:'items',nameChoice:'local',choices,
      revision:preview.revision,tag:preview.tag}
    for(const update of [{tag:'stale'},{revision:preview.revision-1},{choices:{}},
      {choices:{...choices,folder:'local'}},{choices:{...choices,x:'bad'}}]){
      assert.equal((await b.request({...command,...update})).ok,false)
      assert.equal(files.get(libraryPath('webdav')).value,before)
      assert.deepEqual((await b.send()).nodes,local.nodes)
    }
    await b.send(command)
    const result=await b.send()
    assert.equal(result.nodes.find(n=>n.id==='x').title,'Local x')
    assert.equal(result.nodes.find(n=>n.id==='y').title,'Remote y')
    assert.equal(result.nodes.find(n=>n.id==='child').parentId,'folder')
    assert(result.snapshots.some(s=>s.reason==='解决冲突前 · 本机'))
    assert(result.snapshots.some(s=>s.reason==='解决冲突前 · 远端'))
    assert(!syncRow(result,'work').conflict)
    assert.equal((await b.request(command)).ok,false)
    await a.send(syncDefault)
    assert.deepEqual((await a.send()).nodes,result.nodes)
  })

for(const kind of ['webdav','s3']){
  test(kind+' detaching is non-destructive; cleanup requires matching cloud copy, token and opt-in',
    {skip:!testCredentials},async t=>{
      const {url,files}=await mockStorage(t)
      const a=profile(t),config=defaultConfig(kind,url)
      await a.start()
      const local=bookmark('personal','home'),other=bookmark('business')
      await a.send(batch(change(local),change(other)))
      await a.send(config)
      await a.send(syncDefault)
      const query={action:'previewRemoteCopy',spaceId:'home'}
      assert.equal((await a.request(query)).ok,false)
      await a.send({action:'configure',kind:'local',spaceId:'home'})
      await a.send(syncDefault)
      const before=readLibrary(files,kind)
      assert.deepEqual(before.home.nodes.personal,local)
      const preview=await a.send(query)
      assert(preview.exists&&preview.canRemove&&preview.lastSync)
      assert.deepEqual(preview.nodes,[local])
      assert(!JSON.stringify(preview).includes(config.password))
      const cmd={action:'removeRemoteCopy',spaceId:'home',revision:preview.revision,token:preview.token}
      assert.equal((await a.request(cmd)).ok,false)
      assert.equal((await a.request({...cmd,confirmed:true,spaceId:'public'})).ok,false)
      const file=files.get(libraryPath(kind))
      file.tag='"new-tag"'
      assert.equal((await a.request({...cmd,confirmed:true})).ok,false)
      const original=file.value
      const changed=JSON.parse(file.value)
      changed.spaces.home.nodes.personal.title='updated elsewhere'
      file.value=JSON.stringify(changed)
      assert(!(await a.send(query)).canRemove)
      assert.equal((await a.request({...cmd,confirmed:true})).ok,false)
      file.value=original
      const fresh=await a.send(query)
      await a.send({...cmd,token:fresh.token,confirmed:true})
      assert.equal((await a.send(query)).exists,false)
      await a.send(syncDefault)
      const after=readLibrary(files,kind)
      assert(!after.home)
      assert.deepEqual(after.work,before.work)
      assert.deepEqual(after.public,before.public)
      const state=await a.send()
      assert.deepEqual(state.nodes.find(n=>n.id==='personal'),local)
      assert(state.snapshots.some(s=>s.reason==='清理远端副本前'))
    })
}

test('workspace appearance, precise ordering and reversible archiving preserve mappings and reject stale decisions',async t=>{
  const a=profile(t)
  await a.start()
  const first=await a.send()
  assert.equal(first.spacePrefsVersion,1)
  const prefs=(spaceId,data,revision)=>({action:'spacePrefs',spaceId,revision,...data})
  const update=async(spaceId,data)=>a.send(prefs(spaceId,data,(await a.send()).revision))
  const invalid=async(spaceId,data)=>{
    const before=await a.send()
    const cmd=prefs(spaceId,data,before.revision)
    assert.equal((await a.request(cmd)).ok,false)
    const after=await a.send()
    assert.equal(after.revision,before.revision)
    assert.deepEqual(after.spaces,before.spaces)
  }
  await invalid('public',{archived:true,confirmed:true})
  await invalid('public',{name:'renamed'})
  await invalid('home',{archived:true})
  await invalid('work',{order:['home','home']})
  await invalid('home',{order:['home','work','public']})
  await invalid('work',{order:['home']})
  await invalid('work',{name:'should roll back',icon:'12345678901234567'})
  await invalid('work',{color:'#fff'})
  await invalid('missing',{name:'new'})
  assert.equal(a.native(prefs('work',{name:'bad'},first.revision)).ok,false)
  await update('home',{archived:true,confirmed:true})
  await invalid('work',{archived:true,confirmed:true})
  await update('home',{archived:false})
  assert.equal((await a.request(prefs('work',{name:'stale'},first.revision))).ok,false)
  const personal={id:'team',name:'Team',icon:'🌿',color:'#05dfa1'}
  await a.send({action:'space',space:personal,localOnly:true})
  const n=bookmark('url','team')
  await a.send(batch(change(n)))
  const order=['team','home','work']
  await update('team',{order})
  await update('home',{name:'共享测试',icon:'🏡',color:'#a0a0a0'})
  await update('team',{archived:true,confirmed:true})
  const archived=await a.send()
  assert.deepEqual(archived.spaces.filter(s=>s.id!=='public').map(s=>s.id),order)
  assert.deepEqual(archived.spaces.find(s=>s.id==='team'),{...personal,archived:true})
  assert.deepEqual(archived.spaces.find(s=>s.id==='home'),{id:'home',name:'共享测试',icon:'🏡',color:'#a0a0a0'})
  assert.deepEqual(a.native({action:'state'}).spaces,archived.spaces)
  assert.deepEqual(archived.nodes,[n])
  assert.equal(syncRow(archived,'team').mode,'local')
  await a.stop()
  if (process.env.YOPO_LEGACY_PREFS_EXE){
    // Reopen a disposable copy in a real 0.4/0.5 executable. Keep the
    // two-column spaces table readable and never let older clients remove
    // metadata that they don't yet understand.
    const legacy=profile(t,process.env.YOPO_LEGACY_PREFS_EXE)
    const { DatabaseSync }=await import('node:sqlite')
    const copy=(from,to)=>{
      const path=join(from.dir,'yopo.db'),db=new DatabaseSync(path)
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
      db.close()
      copyFileSync(path,join(to.dir,'yopo.db'))
    }
    copy(a,legacy)
    await legacy.start()
    const old=await legacy.send()
    assert.deepEqual(old.spaces.find(s=>s.id==='team'),{id:'team',name:'Team'})
    assert.deepEqual(old.nodes,[n])
    await legacy.send({action:'space',space:{id:'team',name:'Legacy'}})
    await legacy.stop()
    const checked=profile(t)
    copy(legacy,checked)
    await checked.start()
    const reopened=await checked.send()
    assert.deepEqual(reopened.spaces.find(s=>s.id==='team'),{...personal,name:'Legacy',archived:true})
    assert.deepEqual(reopened.nodes,[n])
  }
  await a.start()
  assert.deepEqual((await a.send()).spaces,archived.spaces)
  // A legacy browser command can still rename a space without dropping its preferences.
  await a.send({action:'space',space:{id:'team',name:'Renamed'}})
  assert.deepEqual((await a.send()).spaces.find(s=>s.id==='team'),{...personal,name:'Renamed',archived:true})
  await update('team',{archived:false,icon:'',color:''})
  const restored=await a.send()
  assert.deepEqual(restored.spaces.find(s=>s.id==='team'),{id:'team',name:'Renamed'})
  assert.deepEqual(restored.nodes,[n])
  assert.deepEqual(restored.spaces.filter(s=>s.id!=='public').map(s=>s.id),order)
})

test('appearance stays local, archived content keeps syncing and simultaneous renames can be reviewed separately',
  {skip:!testCredentials},async t=>{
    const {url,files}=await mockStorage(t)
    const a=profile(t),b=profile(t),config=defaultConfig('webdav',url)
    const before=bookmark('team-site')
    await a.start()
    await b.start()
    await a.send(batch(change(before)))
    for(const p of [a,b]){await p.send(config); await p.send(syncDefault)}
    const op=async(p,fields)=>p.send({action:'spacePrefs',spaceId:'work',revision:(await p.send()).revision,...fields})
    await op(a,{icon:'⭐',color:'#FFFFFF',order:['home','work'],archived:true,confirmed:true})
    assert(!syncRow(await a.send(),'work').dirty)
    await op(a,{name:'A'})
    await op(b,{name:'B'})
    await b.send(syncDefault)
    await a.send(syncDefault)
    assert(syncRow(await a.send(),'work').conflict)
    const review=await a.send({action:'previewConflict',spaceId:'work'})
    assert.deepEqual(review.items,[])
    assert.equal(review.localName,'A')
    assert.equal(review.remoteName,'B')
    await a.send({action:'sync',spaceId:'work',resolve:'items',nameChoice:'remote',choices:{},
      revision:review.revision,tag:review.tag})
    const edit={...before,title:'still synced'}
    await b.send(batch(change(edit,before)))
    await b.send(syncDefault)
    await a.send(syncDefault)
    const final=await a.send()
    assert.deepEqual(final.nodes,[edit])
    assert.deepEqual(final.spaces.find(s=>s.id==='work'),{id:'work',name:'B',icon:'⭐',color:'#FFFFFF',archived:true})
    assert.deepEqual(readLibrary(files).work.space,{id:'work',name:'B'})
    assert.deepEqual((await b.send()).spaces.find(s=>s.id==='work'),{id:'work',name:'B'})
    assert.deepEqual((await b.send()).spaces.filter(s=>s.id!=='public').map(s=>s.id),['work','home'])
  })

test('opt-in link check rejects stale selections, private URLs and nonstandard ports without contacting them',async t=>{
  const a=profile(t)
  await a.start()
  const {url,files}=await mockStorage(t)
  const initial=await a.send()
  assert.equal(initial.checkLinksVersion,1)
  const links=[url+'/', 'https://demo:sample@example.org/', 'https://sample.test/','http://localhost/','https://example.org:8080/']
    .map((url,i)=>({...bookmark('n'+i),url}))
  await a.send(batch(...links.map(n=>change(n))))
  const {revision}=await a.send()
  const cmd={action:'checkLinks',ids:links.map(n=>n.id),confirmed:true,revision}
  for(const diff of [{confirmed:false},{revision:0},{ids:['missing']},{ids:['n0','n0']},{ids:[]},{ids:Array(21).fill('n0')}]){
    assert.equal((await a.request({...cmd,...diff})).ok,false)
  }
  assert.equal(a.native(cmd).ok,false)
  const result=await a.send(cmd)
  assert.equal(result.results.length,links.length)
  assert(result.results.every(n=>n.status==='skipped'))
  assert(!JSON.stringify(result).includes('demo:sample'))
  assert.equal(files.size,0)
  assert.equal((await a.send()).revision,revision)
})

test('cloud pause persists without stopping local bookmark edits and language changes leave stored names alone',async t=>{
  const a=profile(t)
  await a.start()
  const original=await a.send()
  assert.equal(original.locale,'zh-CN')
  assert.equal(original.syncPaused,false)
  assert.equal(a.native({action:'preferences',locale:'en'}).ok,false)
  for(const bad of [{locale:'unknown'}, {syncPaused:'yes'}, {locale:'en',syncPaused:0}])
    assert.equal((await a.request({action:'preferences',...bad})).ok,false)
  await a.send({action:'preferences',locale:'zh-TW',syncPaused:true})
  assert.match((await a.request({action:'syncDefault'})).error,/暂停/)
  await a.send(batch(change(bookmark('paused'))))
  await a.stop()
  await a.start()
  const state=await a.send()
  assert.equal(state.syncPaused,true)
  assert.equal(state.locale,'zh-TW')
  assert.deepEqual(state.spaces,original.spaces)
  assert.deepEqual(state.nodes,[bookmark('paused')])
  await a.send({action:'preferences',locale:'en',syncPaused:false})
  assert.equal((await a.send()).syncPaused,false)
})

test('native and local HTTP protocol negotiation preserves legacy queues and refuses unknown writes',async t=>{
  const a=profile(t)
  const info=a.native({action:'hostInfo'})
  assert.equal(info.protocolVersion,1)
  assert(!existsSync(join(a.dir,'session.json')))
  const op=batch(change(bookmark('versioned')))
  const rejected=a.native({...op,protocolVersion:77,wake:false})
  assert.equal(rejected.ok,false)
  assert(!existsSync(join(a.dir,'inbox.db')))
  await a.start()
  const state=a.native({action:'state',protocolVersion:1})
  assert.equal(state.protocolVersion,1)
  assert.equal(state.daemonVersion,info.hostVersion)
  const web = await a.send()
  for (const key of ['buildChannel','buildId']) {
    assert.equal(state[key], info[key])
    assert.equal(web[key], info[key])
  }
  assert.equal(state.syncHealth,undefined)
  const health=a.native({action:'state',includeSyncHealth:true,protocolVersion:1}).syncHealth
  assert.deepEqual(health.find(s=>s.spaceId==='work'),{spaceId:'work',kind:'local',lastSync:null,status:'local'})
  assert.deepEqual(a.native({action:'watch',revision:-1,wake:false,includeSyncHealth:true}).syncHealth,health)
  assert.equal((await a.send()).syncHealth,undefined)
  const response=await fetch(a.base+'/api/command',{
    method:'POST',headers:{'X-Yopo':'1','X-Yopo-Protocol':'77','Content-Type':'application/json'},body:JSON.stringify(op)
  })
  assert.equal(response.status,409)
  assert.equal((await a.send()).nodes.length,0)
  assert.equal(a.native({...op,protocolVersion:1}).status,'committed')
  assert.equal(a.native(op).status,'committed')
  assert.equal((await a.send()).revision,1)
  assert.equal((await a.send()).nodes.length,1)
})
