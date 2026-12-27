// Only synthetic profiles and OS-assigned loopback ports. No browser registration.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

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
