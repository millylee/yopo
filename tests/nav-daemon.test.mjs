// Only synthetic profiles and OS-assigned loopback ports. No browser registration.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

// Unix integration runs opt in only with an isolated test keychain or Secret Service.
const testCredentials = process.platform === 'win32' || process.env.YOPO_TEST_KEYRING === '1'
const exe = process.env.YOPO_EXE || resolve('target/debug', process.platform === 'win32' ? 'yopo.exe' : 'yopo')
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const apply = (...changes) => ({ action:'apply', clientId:'nav', id:crypto.randomUUID(), changes })
const create = after => ({ before:null, after })
const versions = ({revision,navigationRevision}) => ({revision,navigationRevision})

function profile(t) {
  const dir = mkdtempSync(join(tmpdir(), 'yopo-nav-test-'))
  const env = {...process.env, YOPO_DATA_DIR:dir, YOPO_PORT:'0'}
  let child, base
  function sql(fn) {
    const db = new DatabaseSync(join(dir, 'yopo.db'))
    try { return fn(db) } finally { db.close() }
  }
  function cli(action, input) {
    const result = spawnSync(exe, [action], { env, input, timeout:15000, windowsHide:true, maxBuffer:2**21 })
    assert.equal(result.status, 0, String(result.stderr))
    return result.stdout
  }
  async function stop() {
    if (child && child.exitCode===null) {
      const done = once(child, 'exit')
      cli('stop')
      await done
    }
    child = null
  }
  t.after(async () => {
    try { await stop() } finally { rmSync(dir, { recursive:true, force:true, maxRetries:4 }) }
  })
  async function request(msg) {
    const r = await fetch(base + (msg ? '/api/command' : '/api/state'), {
      method:msg ? 'POST' : 'GET', headers:{ 'X-Yopo':'1', 'Content-Type':'application/json' },
      body:msg ? JSON.stringify(msg) : undefined
    })
    return await r.json()
  }
  async function send(msg) {
    const r = await request(msg)
    assert.equal(r.ok, true, r.error)
    return r
  }
  return {
    async start() {
      child = spawn(exe, ['serve'], {env, windowsHide:true})
      const [line] = await once(child.stdout,'data')
      base = String(line).match(/http:\S+/)[0]
    },
    get base() { return base },
    stop, sql, request, send,
    meta:() => send({action:'navigationMeta'}),
    images:async (...images) => (await send({action:'navigationImages',images})).images,
    save:async fields => send({action:'navigationSave', ...versions(await send()), ...fields}),
    native(msg) {
      const data = Buffer.from(JSON.stringify(msg)), head = Buffer.alloc(4)
      head.writeUInt32LE(data.length)
      const bytes = cli('native',Buffer.concat([head,data]))
      assert.equal(bytes.readUInt32LE(),bytes.length-4)
      return JSON.parse(bytes.subarray(4))
    }
  }
}

test('legacy nodes, snapshots and operations remain independent of local cards', async t => {
  const a = profile(t)
  a.sql(db => db.exec(`
    CREATE TABLE spaces(id TEXT PRIMARY KEY,name TEXT NOT NULL);
    INSERT INTO spaces VALUES ('work','工作');
    CREATE TABLE nodes(id TEXT PRIMARY KEY,space_id TEXT,parent_id TEXT,kind TEXT,title TEXT,url TEXT,sort REAL,deleted_at INTEGER);
    INSERT INTO nodes VALUES ('one','work',NULL,'bookmark','One','https://demo.invalid/a',1,NULL);
  `))
  await a.start()
  const first = await a.send()
  assert.equal(first.protocolVersion, 1)
  assert.equal(first.navigationVersion, 1)
  assert.equal(first.navigationRevision, 0)
  const one = first.nodes[0]
  const folder = {...one,id:'folder',type:'folder',url:''}
  const two = {...one,id:'two',parentId:folder.id}
  const shared = {...one,id:'shared',spaceId:'public'}
  await a.send(apply(...[folder,two,shared].map(create)))
  await a.send({action:'snapshot'})
  const before = await a.send()
  const edit = {action:'navigationSave',id:'one',...versions(before),description:'仅限工作',preview:false,
    icon:png,cover:png,pin:{spaceId:'work',rank:3}}
  const unauth = await fetch(a.base+'/api/command',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(edit)})
  assert.equal(unauth.status,403)
  assert.equal(a.native(edit).ok,false)
  for (const invalid of [
    {id:'folder'}, {description:'a'.repeat(241)}, {preview:2},
    {cover:'data:image/svg+xml;base64,PHN2Zz4='}, {icon:png.replace('png','jpeg')},
    {pin:{spaceId:'home',rank:1}}, {pin:{spaceId:'work',rank:'1'}}, {revision:before.revision-1}
  ]) assert.equal((await a.request({...edit,...invalid})).ok,false)
  assert.deepEqual((await a.meta()).pins,[])
  const race = await Promise.all([a.request(edit),a.request(edit)])
  assert.equal(race.filter(v=>v.ok).length,1)
  assert.deepEqual(await a.send(),{...before,navigationRevision:1})
  await a.save({id:'two',description:'另一处'})
  await a.save({id:'shared',pin:{spaceId:'work',rank:1}})
  await a.save({id:'shared',pin:{spaceId:'home',rank:2}})
  const meta = await a.meta()
  const card = meta.items.find(x=>x.id==='one')
  assert.equal(card.description,'仅限工作')
  assert.equal(card.preview,false)
  assert.match(card.icon,/^[0-9a-f]{64}$/)
  assert.deepEqual(meta.items.find(x=>x.id==='two'),{id:'two',description:'另一处'})
  assert.deepEqual(meta.pins.map(x=>x.id),['shared','shared','one'])
  assert(!JSON.stringify(meta).includes('data:image'))
  const image = {id:'one',kind:'cover',key:card.cover}
  const images = await a.images(image,image,{...image,id:'two'},{...image,key:'0'.repeat(64)})
  assert.equal(images.length,1)
  assert.match(images[0].data,/^data:image\/png;base64,/)
  assert.equal((await a.request({action:'navigationImages',images:Array(9).fill(image)})).ok,false)
  await a.send({action:'navigationClearCache',...versions(meta)})
  assert.deepEqual(await a.images(image),images)
  const moved = {...one,parentId:'folder'}
  await a.send(apply({before:one,after:moved}))
  assert.deepEqual(await a.images(image),images)
  const changed = {...moved,url:'https://demo.invalid/b'}
  await a.send(apply({before:moved,after:changed}))
  assert.deepEqual(await a.images(image),[])
  assert(!(await a.meta()).pins.some(p=>p.id==='one'))
  await a.save({id:'one',description:'改址后'})
  const restore = async () => a.send({action:'restore',revision:(await a.send()).revision,snapshotId:before.snapshots[0].id})
  await restore()
  assert.deepEqual((await a.meta()).items.find(x=>x.id==='one'),card)
  await a.send({...apply({before:one,after:{...one,spaceId:'public'}}),transfer:true,revision:(await a.send()).revision})
  assert.deepEqual(await a.images(image),[])
  assert(!(await a.meta()).items.some(x=>x.id==='one'))
  await restore()
  await a.send(apply({before:one,after:{...one,deletedAt:123}}))
  assert.deepEqual(await a.images(image),[])
  await restore()
  await a.stop()
  a.sql(db=>{
    assert.equal(db.prepare('PRAGMA table_info(nodes)').all().length,8)
    assert(!JSON.stringify(db.prepare('SELECT body FROM operations UNION SELECT body FROM snapshots').all()).includes('仅限工作'))
    db.exec("INSERT INTO nodes VALUES ('old','work',NULL,'bookmark','Old','https://demo.invalid/a',1,NULL)")
    db.exec('DELETE FROM navigation_assets')
  })
  await a.start()
  assert.deepEqual(await a.images(image),[])
  assert.deepEqual((await a.meta()).items.find(x=>x.id==='one'),{id:'one',description:'仅限工作',preview:false})
  await a.save({id:'one',description:'',preview:null,icon:null,cover:null,pin:{spaceId:'work',rank:null}})
  assert(!(await a.meta()).items.some(x=>x.id==='one'))
  assert(!(await a.meta()).pins.some(x=>x.id==='one'))
})

test('confirmed sites skip private targets, Native thumbnails are scoped and do not wake the daemon', async t=>{
  const a=profile(t)
  const offline={action:'navigationOffline',ids:['p','q'],revision:1,wake:false}
  assert.equal(a.native(offline).ok,false)
  await a.start()
  const p={id:'p',type:'bookmark',parentId:null,title:'P',sort:0,url:'https://localhost/private',spaceId:'work',deletedAt:null}
  const q={...p,id:'q',url:'https://user:pass@demo.invalid/'}
  await a.send(apply(create(p),create(q)))
  const site={action:'navigationSite',revision:1,id:'p',kind:'icon'}
  assert.equal((await a.request(site)).ok,false)
  for(const kind of ['icon','page']) {
    assert.deepEqual(await a.send({...site,kind,confirmed:true}),{ok:true,status:'skipped',navigationRevision:0})
  }
  assert.equal((await a.request(offline)).ok,false)
  assert.equal(a.native({...offline,ids:Array(9).fill('q')}).ok,false)
  assert.equal(a.native({...offline,revision:0}).ok,false)
  assert.deepEqual(a.native(offline).items,[p,q].map(({id,url,spaceId})=>({id,url,spaceId})))
  await a.save({id:'p',icon:png,description:'offline'})
  const capture={action:'navigationCapture',id:'p',spaceId:'work',url:p.url,cover:png,wake:false,...versions(await a.send())}
  assert.equal((await a.request(capture)).ok,false)
  for(const invalid of [{id:'q',url:q.url},{spaceId:'home'},{url:p.url+'x'},{revision:0},{navigationRevision:0},{cover:null}]) {
    assert.equal(a.native({...capture,...invalid}).ok,false)
  }
  assert.equal(a.native(capture).ok,true)
  assert.equal(a.native(capture).ok,false)
  const [item]=a.native(offline).items
  assert.equal(item.description,'offline')
  assert.match(item.icon,/^data:image\/png;base64,/)
  assert(!('cover' in item))
  const screenshot=()=>a.sql(db=>db.prepare("SELECT screenshot FROM navigation_cards WHERE node_id='p'").get().screenshot)
  assert.equal(screenshot(),1)
  await a.save({id:'p',preview:true})
  assert.equal(screenshot(),1)
  await a.save({id:'p',cover:null})
  assert.equal(screenshot(),0)
  await a.stop()
  assert.equal(a.native(offline).ok,false)
  assert.equal(a.native(capture).ok,false)
})

const node = {id:'one',type:'bookmark',title:'Fixture',url:'https://demo.invalid/secret',spaceId:'work',parentId:null,sort:0,deletedAt:null}
const transfer = (state,mode,fields={}) => ({
  action:'navigationTransfer', mode, spaceId:'work', screenshots:false, ...versions(state), ...fields
})
const confirm = (cmd,preview) => ({...cmd,confirmed:true,token:preview.token})

test('archive previews bind the exact options and scope and retain unchecked screenshots',async t=>{
  const a=profile(t)
  await a.start()
  await a.send(apply(create(node),create({...node,id:'public-item',spaceId:'public'}),create({...node,id:'home-item',spaceId:'home'})))
  const initial=await a.send()
  assert.equal(initial.navigationTransferVersion,1)
  const empty=(await a.send(transfer(initial,'export'))).archive
  await a.save({id:'one',description:'restore me',icon:png,pin:{spaceId:'work',rank:1.123456789}})
  await a.save({id:'public-item',description:'public only',pin:{spaceId:'work',rank:2}})
  await a.save({id:'home-item',description:'home only'})
  assert.equal(a.native({action:'navigationCapture',...versions(await a.send()),id:'one',spaceId:'work',url:node.url,cover:png,wake:false}).ok,true)
  const before=await a.send()
  const exported=await a.send(transfer(before,'export'))
  assert.equal(exported.cards,1)
  assert.equal(exported.pins,2)
  assert.equal(exported.images,1)
  assert(!JSON.stringify(exported).includes('demo.invalid'))
  assert(!JSON.stringify(exported).includes('public only'))
  assert(!JSON.stringify(exported).includes('home only'))
  assert.equal(exported.archive.manifest.rows.one.card.cover,null)
  const withCapture=await a.send(transfer(before,'export',{screenshots:true}))
  assert.equal(withCapture.archive.manifest.rows.one.card.screenshot,true)
  assert.equal(withCapture.images,1,'identical bytes are stored once')
  assert.equal((await a.request(transfer(before,'import',{spaceId:'home',archive:exported.archive}))).ok,false)
  const bad=structuredClone(exported.archive)
  bad.manifest.rows.one.card.description='tampered'
  assert.equal((await a.request(transfer(before,'import',{archive:bad}))).ok,false)
  const cmd=transfer(before,'import',{archive:empty})
  const plan=await a.send(cmd)
  assert.equal(plan.removed,2)
  assert.equal(plan.conflicts,1,'the retained screenshot makes the description/icon removal a partial replacement')
  const complete=await a.send({...cmd,screenshots:true})
  assert.equal(complete.removed,3,'a blank manifest removes the card and both pins only after confirmation')
  assert.deepEqual(await a.send(),before)
  assert.equal((await a.request(confirm({...cmd,screenshots:true},plan))).ok,false)
  assert.equal((await a.request(confirm({...cmd,archive:exported.archive},plan))).ok,false)
  await a.send(confirm(cmd,plan))
  const after=await a.meta()
  assert.equal(after.pins.length,0)
  assert(after.items.find(x=>x.id==='one').cover)
  assert.equal(after.items.find(x=>x.id==='one').description,undefined)
  assert.equal((await a.request(confirm(cmd,plan))).ok,false)
  const restore=transfer(after,'import',{archive:exported.archive})
  await a.send(confirm(restore,await a.send(restore)))
  assert.equal((await a.meta()).items.find(x=>x.id==='one').description,'restore me')
  assert.equal((await a.meta()).pins[0].rank,1.123456789)
  assert.equal((await a.send()).revision,before.revision)
  await a.send(apply({before:node,after:{...node,url:'https://demo.invalid/new'}}))
  const stale=transfer(await a.send(),'import',{archive:exported.archive})
  const skipped=await a.send(stale)
  assert.equal(skipped.skipped,1)
  await a.send(confirm(stale,skipped))
  assert(!(await a.meta()).items.some(x=>x.id==='one'))
})

for (const kind of ['webdav','s3']) test(kind+' explicit navigation backup uses a separate conditional object', {skip:!testCredentials},async t=>{
  const files=new Map()
  let version=0, reject=false
  const srv=createServer(async(req,res)=>{
    const key=req.url, old=files.get(key)
    const finish=(status,body='')=>{res.writeHead(status);res.end(body)}
    let data=''
    for await(const part of req) data+=part
    if(req.method==='GET') {
      if(!old)return finish(404)
      res.setHeader('ETag',old.etag)
      return finish(200,old.data)
    }
    if(reject || (old ? req.headers['if-match']!==old.etag : req.headers['if-none-match']!=='*'))return finish(412)
    if(req.method==='DELETE') {files.delete(key); return finish(204)}
    files.set(key,{etag:'"'+(++version)+'"',data})
    finish(201)
  })
  srv.listen(0,'127.0.0.1')
  await once(srv,'listening')
  t.after(()=>{srv.closeAllConnections();srv.close()})
  const a=profile(t)
  await a.start()
  await a.send(apply(create(node)))
  await a.save({id:'one',description:'local-only',icon:png})
  assert.equal((await a.request(transfer(await a.send(),'upload'))).ok,false)
  const endpoint='http://127.0.0.1:'+srv.address().port
  await a.send({action:'configureDefault',kind,endpoint,username:'fixture',password:'fixture-password',bucket:'bookmarks',region:'us-east-1'})
  await a.send({action:'syncDefault'})
  const path=kind==='webdav'?'/yopo-nav-v1-work.json':'/bookmarks/yopo/v1/yopo.nav.v1.work.json'
  assert.equal(files.size,1)
  assert(![...files.values()][0].data.includes('local-only'))
  const cmd=transfer(await a.send(),'upload')
  const plan=await a.send(cmd)
  assert(!files.has(path))
  await a.send(confirm(cmd,plan))
  assert.equal(files.size,2)
  assert(files.get(path).data.includes('local-only'))
  assert(!files.get(path).data.includes('demo.invalid'))
  const next=await a.send(cmd)
  files.get(path).etag='"changed"'
  assert.equal((await a.request(confirm(cmd,next))).ok,false)
  const race=await a.send(cmd)
  reject=true
  assert.equal((await a.request(confirm(cmd,race))).ok,false)
  reject=false
  await a.save({id:'one',description:'changed',icon:null})
  const download=transfer(await a.send(),'download')
  const preview=await a.send(download)
  assert.equal(preview.conflicts,1)
  await a.send(confirm(download,preview))
  assert.equal((await a.meta()).items[0].description,'local-only')
  const upload = async (screenshots=false) => {
    const cmd=transfer(await a.send(),'upload',{screenshots})
    const plan=await a.send(cmd)
    await a.send(confirm(cmd,plan))
    return plan
  }
  const second={...node,url:'https://demo.invalid/new'}
  await a.send(apply({before:node,after:second}))
  await a.send({action:'syncDefault'})
  await a.save({id:'one',description:'second address'})
  const oldDownload=transfer(await a.send(),'download')
  const oldPreview=await a.send(oldDownload)
  assert.equal(oldPreview.skipped,1)
  await a.send(confirm(oldDownload,oldPreview))
  assert.equal((await a.meta()).items[0].description,'second address')
  assert.equal((await upload()).conflicts,1)
  const remote=()=>JSON.parse(files.get(path).data).manifest.rows.one.card
  assert.equal(remote().description,'second address')
  assert.equal(remote().icon,null)
  assert.equal(a.native({action:'navigationCapture',id:'one',spaceId:'work',url:second.url,cover:png,wake:false,...versions(await a.send())}).ok,true)
  await upload(true)
  assert.equal(remote().screenshot,true)
  await a.send(apply({before:second,after:{...node,url:'https://demo.invalid/third'}}))
  await a.send({action:'syncDefault'})
  await a.save({id:'one',description:'third address'})
  assert.equal((await upload()).skipped,1)
  assert.equal(remote().screenshot,true)
  assert.equal((await upload(true)).conflicts,1)
  assert.equal(remote().description,'third address')
  assert.equal(remote().cover,null)
  assert.equal(remote().screenshot,false)
  await a.send({action:'preferences',syncPaused:true})
  assert.equal((await a.request(transfer(await a.send(),'download'))).ok,false)
})
