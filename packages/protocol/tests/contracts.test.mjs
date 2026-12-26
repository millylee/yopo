import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isRemoteState, isWebState, isCommandResult } from '../src/index.ts'

const page = {ok:true,revision:2,spaces:[{id:'work',name:'工作'}],nodes:[],nextOffset:null}
const config = {kind:'local',username:'',endpoint:'',bucket:'',region:'',lastSync:null,error:null,dirty:false}
const state = {...page, defaultSync:config, sync:[{...config,spaceId:'work',mode:'inherit',conflict:false}], snapshots:[]}

test('native pages can be partial; HTTP state must be complete',()=>{
  assert(isRemoteState({...page,nextOffset:1}))
  assert(!isWebState(page))
  assert(isWebState(state))
  assert(!isWebState({...state,nextOffset:1}))
  assert(!isWebState({...state,nodes:[{id:'partial'}]}))
  assert(!isWebState({...state,snapshots:[null]}))
})

test('reject invalid sync metadata and unexpected credentials',()=>{
  assert(!isWebState({...state,sync:[{...state.sync[0],mode:'other'}]}))
  assert(!isWebState({...state,defaultSync:{...config,password:'test'}}))
  assert(!isWebState({...state,sync:[{...state.sync[0],secret:'test'}]}))
})

test('Web mutations cannot be acknowledged by native inbox receipts',()=>{
  assert(isCommandResult({ok:true,revision:3,status:'committed'}))
  assert(!isCommandResult({ok:true,status:'queued'}))
  assert(!isCommandResult({ok:false,error:'conflict'}))
})
