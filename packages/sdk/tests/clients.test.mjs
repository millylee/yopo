import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createNativeClient, createWebClient} from '../src/index.ts'

const page={ok:true,revision:1,nodes:[],spaces:[]}
const state={...page,sync:[],snapshots:[],defaultSync:{kind:'local',endpoint:'',username:'',
  bucket:'',region:'',dirty:false,error:null,lastSync:null}}
const record={id:'a',spaceId:'home',parentId:null,type:'folder',url:'',title:'A',sort:1,deletedAt:null}

test('HTTP uses the local API and preserves the optimistic operation ID',async()=>{
  const sent=[]
  const client=createWebClient(async(path,opts)=>{
    sent.push({path,...opts})
    return Response.json(opts.method==='GET'?state:{ok:true,status:'committed',revision:2})
  })
  const action={action:'apply',clientId:'web',id:'op_a',changes:[{before:null,after:record}]}
  assert.deepEqual(await client.state(),state)
  assert.equal((await client.command(action)).revision,2)
  assert.deepEqual(sent.map(r=>r.path),['/api/state','/api/command'])
  for(const request of sent) {
    assert.equal(request.headers['X-Yopo'],'1')
    assert.equal(request.redirect,'error')
    assert.equal(request.mode,'same-origin')
    assert.equal(request.referrerPolicy,request.method==='POST'?'same-origin':'no-referrer')
    assert.equal(request.cache,'no-store')
    assert(request.signal instanceof AbortSignal)
  }
  assert.equal(sent[1].headers['Content-Type'],'application/json')
  assert.deepEqual(JSON.parse(sent[1].body),action)
})

test('do not retry a timed-out write or hide a daemon conflict',async()=>{
  let calls=0
  const client=createWebClient(async()=>{
    calls++
    throw new DOMException('timeout','TimeoutError')
  })
  await assert.rejects(client.command({action:'snapshot'}),/超时/)
  assert.equal(calls,1)
  const conflict=createWebClient(async()=>Response.json({ok:false,error:'版本冲突'},{status:400}))
  await assert.rejects(conflict.command({action:'syncDefault'}),/版本冲突/)
  await assert.rejects(createWebClient(async()=>Response.json(page)).state(),/数据不完整/)
})

test('native pagination requires a single revision and a contiguous cursor',async()=>{
  const send=async({offset,wake})=>{
    assert.equal(wake,false)
    return offset===0 ? {...page,nodes:[record],nextOffset:1} : {...page,nodes:[{...record,id:'b'}]}
  }
  const result=await createNativeClient(send).state(false)
  assert.deepEqual(result.nodes.map(n=>n.id),['a','b'])
  await assert.rejects(createNativeClient(async m=>({...await send(m),revision:m.offset})).state(false),/读取时/)
  await assert.rejects(createNativeClient(async()=>({...page,nextOffset:3})).state(),/分页/)
})

test('native inbox receipt is distinct from commit and cannot be inferred from ok alone',async()=>{
  const apply={action:'apply',id:'op_a',clientId:'test',changes:[]}
  const client=createNativeClient(async()=>({ok:true,status:'queued'}))
  assert.equal((await client.request(apply)).status,'queued')
  await assert.rejects(createNativeClient(async()=>({ok:true})).request(apply),/未确认/)
})
