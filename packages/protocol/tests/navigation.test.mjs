import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isNavigationImages, isNavigationMeta, isNavigationWrite, isWebState } from '../src/index.ts'

const version = {revision: 20, navigationRevision: 3}
const image = {id:'a',kind:'icon',key:'b'.repeat(64)}
const pin = {spaceId:'home',id:'a',rank:0.5}
const data = 'data:image/png;base64,AAAA'

test('protocol 1 works without navigation, and malformed navigation counters are rejected', () => {
  const state = {ok:true,revision:20,spaces:[],nodes:[],sync:[],snapshots:[],defaultSync:{
    kind:'local',username:'',endpoint:'',bucket:'',region:'',lastSync:null,error:null,dirty:false}}
  assert(isWebState(state))
  assert(isWebState({...state,daemonVersion:'0.9.0'}))
  assert(!isWebState({...state,daemonVersion:9}))
  assert(isWebState({...state,...version,navigationVersion:1}))
  assert(!isWebState({...state,navigationRevision:-1}))
  assert(!isWebState({...state,navigationVersion:'1'}))
})

test('metadata is sparse, keyed by bookmark, and supports the same pin in different spaces', () => {
  const item = {id:'a',icon:image.key,description:'🌟'.repeat(240),preview:false,autoIcon:true}
  const meta = {ok:true,...version,items:[item],pins:[pin,{...pin,spaceId:'work'}]}
  assert(isNavigationMeta(meta))
  assert(!isNavigationMeta({...meta,items:[item,item]}))
  assert(!isNavigationMeta({...meta,items:[{...item,cover:data}]}))
  assert(!isNavigationMeta({...meta,pins:[pin,pin]}))
  assert(!isNavigationMeta({...meta,pins:[{...pin,rank:Infinity}]}))
})

test('no unrequested images, duplicates, remote URLs or active content in thumbnail replies', () => {
  const row = {...image,data}
  const valid = (...images) => isNavigationImages([image,image],{ok:true,images})
  assert(valid())
  assert(valid(row))
  assert(!valid(row,row))
  for (const invalid of [{id:'b'},{kind:'cover'},{key:'c'.repeat(64)},{data:'https://example.com'},
    {data:'data:image/svg+xml;base64,AAAA'},{data:data+'A'.repeat(133332)}])
    assert(!valid({...row,...invalid}))
})

test('null resets fields and finite ranks pass unchanged, invalid writes fail before serialization', () => {
  const cmd = {action:'navigationSave',id:'a',...version,description:'',preview:null,
    icon:'data:image/webp;base64,AAAA',cover:null,pin:{spaceId:'home',rank:null}}
  assert(isNavigationWrite(cmd))
  assert(isNavigationWrite({...cmd,pin:{...cmd.pin,rank:-0.001}}))
  for (const invalid of [{revision:-1},{navigationRevision:undefined},{description:'🌟'.repeat(241)},
    {pin:{...pin,rank:NaN}},{icon:'https://example.com'},{cover:'data:image/png;base64,AAAA?'}])
    assert(!isNavigationWrite({...cmd,...invalid}))
})
