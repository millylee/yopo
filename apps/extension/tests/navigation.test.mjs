import {test} from 'node:test'
import assert from 'node:assert/strict'
import {visibleNavigation, captureChoices, currentTarget, samePage, checkedCapture, cacheTargets} from '../src/navigation.ts'

const url = 'https://example.test/'
const tab = {id:7,windowId:4,active:true,incognito:false,url}
const spaces = [{id:'work',name:'Work'},{id:'other',name:'Other'},{id:'old',name:'Old',archived:true}]
const link = (id,spaceId='work',extra={}) => ({native:id,node:{
  spaceId,id,url,deletedAt:null,sort:1,type:'bookmark',title:id,parentId:null,...extra}})
const binding = {active:'work',clientId:'one',spaces,links:[
  link('folder','work',{type:'folder',url:''}), link('nested','work',{parentId:'folder'}),
  link('shared','public'),link('old','old'),link('unknown','private'),link('trashed','work',{deletedAt:123}),
  link('other','other',{url:'https://example.test'}),
],peer:{clientId:'peer',links:[link('account')]},accountOffline:true}
const state = {binding,available:spaces,revision:9,transferVersion:1}
const row = {id:'nested',spaceId:'work',url,description:'Private note',icon:'data:image/png;base64,AAAA'}
const identity = visibleNavigation(state).identity
const navigationCache = {identity,revision:9,navigationRevision:3,items:[row]}

test('match duplicate addresses by node and path, hide unavailable sources and archived spaces', () => {
  const choices = captureChoices(state,tab)
  assert.deepEqual(choices.map(c => c.node.id).sort(),['nested','other','shared'])
  assert.deepEqual(choices.find(c => c.node.id === 'nested').path,['folder','nested'])
  const target = {tab,identity,...row,revision:9}
  assert(currentTarget(state,target))
  for (const edit of [{navigationBlocked:true},{revision:10},{binding:{...binding,clientId:'other'}},
    {binding:{...binding,accountOffline:false}},{binding:{...binding,links:[]}}])
    assert(!currentTarget({...state,...edit},target))
  assert(!currentTarget(state,{...target,spaceId:'other'}))
  assert(!currentTarget(state,{...target,url:url+'changed'}))
  assert(!captureChoices({...state,dashboardPublic:false},tab).some(c => c.node.id === 'shared'))
  assert(!captureChoices({...state,publicConflict:true},tab).some(c => c.node.id === 'shared'))
})

test('cache never exposes another profile, scope, changed URL, external image, or revoked binding', () => {
  const details = edit => visibleNavigation({...state,navigationCache,...edit})?.details
  assert.deepEqual(details({}).get('nested'),row)
  assert.equal(details({revision:10}).size,0)
  assert.equal(details({binding:{...binding,clientId:'different'}}).size,0)
  assert.equal(details({binding:{...binding,accountOffline:false}}).size,0)
  assert.equal(details({binding:{...binding,links:[]}}).size,0)
  for (const change of [{url:url+'old'},{spaceId:'other'},{id:'account'},{icon:'https://example.test/track'}])
    assert.equal(details({navigationCache:{...navigationCache,items:[{...row,...change}]}}).size,0)
  assert.equal(details({navigationBlocked:true}),undefined)
  const links = Array.from({length:500},(_,i) => link(String(i)))
  const large = visibleNavigation({...state,binding:{...binding,links}})
  assert.equal(cacheTargets(large).length,80)
})

test('only the original active tab in a regular window may be captured', async () => {
  assert(samePage(tab,tab))
  for (const change of [{incognito:true},{windowId:5},{id:8},{url:undefined},{active:false},{url:url+'new'},
    {pendingUrl:url},{status:'loading'}]) assert(!samePage(tab,{...tab,...change}))
  for (const address of ['file:///tmp/doc','chrome://settings','about:blank','https://user:pass@example.test/',
    'https://@example.test', 'https://example.test/quoted path', 'https://example.test\\changed']) {
    const bad = {...tab,url:address}
    assert(!samePage(bad,bad))
  }
  let calls = 0
  const capture = async () => { calls++; return 'pixels' }
  await assert.rejects(checkedCapture(async () => false,capture))
  assert.equal(calls,0)
  await assert.rejects(checkedCapture(async () => calls === 0,capture))
  assert.equal(calls,1)
  assert.equal(await checkedCapture(async () => true,capture),'pixels')
})
