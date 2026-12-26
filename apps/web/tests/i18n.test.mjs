import test from 'node:test'
import assert from 'node:assert/strict'
import { locale, setLocale, spaceLabel, systemMessage, t } from '../src/i18n.ts'
import { matchesSearch, formatTime } from '../src/library.ts'

test('interface language handles built-in names but never changes custom data or unknown errors',()=>{
  const user={id:'user-space',name:'工作'}
  setLocale('en')
  assert.equal(t('移入回收站？'),'Move to trash?')
  assert.equal(spaceLabel(user),'工作')
  assert.equal(spaceLabel({id:'work',name:'工作'}),'Work')
  assert.equal(spaceLabel({id:'work',name:'工作学习'}),'工作学习')
  assert.equal(systemMessage('unknown'), 'unknown')
  assert.equal(formatTime(100),new Date(100).toLocaleString('en',{hour12:false}))
  setLocale('zh-TW')
  assert.equal(t('移动到空间'),'移動到空間')
  assert.equal(systemMessage('手动备份'),'手動備份')
  setLocale('other')
  assert.equal(locale(),'zh-CN')
  assert.equal(t('书签'),'书签')
  assert.deepEqual(user,{id:'user-space',name:'工作'})
})

test('search supports multiple terms, full-width characters and excludes login information',()=>{
  const node={title:'Project Notes',url:'https://fixture:dummy@example.org/a'}
  assert(matchesSearch(node,'ＮＯＴＥＳ  example'))
  assert(!matchesSearch(node,'dummy'))
  assert(!matchesSearch(node,'fixture'))
  assert(!matchesSearch(node,'project missing'))
})
