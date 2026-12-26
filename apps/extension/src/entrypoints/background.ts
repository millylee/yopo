import { defineBackground } from 'wxt/utils/define-background'
import { browser } from 'wxt/browser'
import { Bridge } from '@yopo/bookmark-core'
import { bookmarkAdapter } from '../adapters/bookmarks'
import { badge, nativeWatcher, send, storage } from '../adapters/runtime'
import type { PopupRequest, PopupResult, PopupResponse, Status } from '@yopo/protocol'

const alarm = 'yopo-reconcile'
type Request = PopupRequest | {cmd:'event'}

async function readStatus(scopeIssue: Status['scopeIssue']): Promise<Status> {
  const {binding:b, lastSync, outbox, problem, missing, job, progress, available, paused} =
    await storage.get(['binding','lastSync','outbox','problem','missing','job','progress','available','paused'])
  return {
    active:b?.active, scope:b?.scope ?? 'local', spaces:b?.spaces,
    scopeIssue, fixedCount:b?.fixed.length,
    newSpaces:(available ?? []).filter(s=>!b?.spaces.some(p=>p.id===s.id)),
    count:b?.links.length, pending:outbox?.length ?? 0, lastSync, problem, paused,
    missing:(missing ?? []).map(({id,title})=>({id,title})),
    job:job ? {type:job.type,done:progress?.done ?? 0,total:job.steps.length} : null,
  }
}

export default defineBackground(() => {
  const api = browser.bookmarks
  const bridge = new Bridge({
    storage, send, api:bookmarkAdapter(api,import.meta.env.FIREFOX ? 'firefox' : 'chromium'),
  })
  const watcher = nativeWatcher(schedule)
  async function status() {
    const issue = await bridge.checkSource()
    if (issue) {
      watcher.stop()
      await badge('Ⅱ')
    }
    return readStatus(issue)
  }
  let queue: Promise<void> = Promise.resolve()
  let scheduled = false
  function enqueue<T>(work:()=>Promise<T>) {
    const task = queue.then(work)
    queue = task.then(()=>{},()=>{})
    return task
  }
  async function run(message: Request): Promise<PopupResult> {
    try {
      if (message.cmd==='status') return await status()
      if (message.cmd==='open') {
        const url = new URL((await bridge.native({action:'open'})).url)
        if (url.protocol!=='http:' || !['127.0.0.1','localhost','[::1]'].includes(url.hostname))
          throw new Error('拒绝非本机的导航地址。')
        await browser.tabs.create({url:url.href})
        return {}
      }
      if (message.cmd==='pause') {
        watcher.stop()
        await storage.set({paused:true})
        await badge('Ⅱ')
        return await status()
      }
      if (message.cmd==='previewLocal') return await bridge.localMigration.preview()
      if (message.cmd==='migrateLocal') {
        await bridge.localMigration.confirm(message.token,message.confirmed)
        watcher.stop()
        await badge('Ⅱ')
        return await status()
      }
      const {paused,binding} = await storage.get(['paused','binding'])
      if ((paused && message.cmd!=='resume') || (message.cmd==='event' && !binding)) return await status()
      switch(message.cmd) {
        case 'preview': return await bridge.preview(message.scope)
        case 'bind': await bridge.bind(message); break
        case 'attach': await bridge.attach(message.id); break
        case 'switch': await bridge.switchTo(message.id); break
        case 'sync': await bridge.sync({approved:message.approved || []}); break
        case 'resume': case 'event': await bridge.sync({wake:message.cmd!=='event'}); break
        default: throw new Error('未知请求。')
      }
      if (message.cmd==='resume' && await bridge.checkSource()) return await status()
      await storage.set(message.cmd==='resume' ? {problem:null,paused:false} : {problem:null})
      await badge('')
      await watcher.start()
      return await status()
    } catch(error) {
      if (message.cmd==='resume' || message.cmd==='migrateLocal') await storage.set({paused:true})
      if (message.cmd==='event' && await bridge.checkSource()) return await status()
      if (!['preview','open','status'].includes(message.cmd)) {
        await storage.set({problem:error instanceof Error ? error.message : String(error)})
        await badge('!')
      }
      throw error
    }
  }
  function schedule() {
    if (scheduled) return
    scheduled = true
    void enqueue(async()=>{
      scheduled = false
      await run({cmd:'event'})
    })
  }

  // Register synchronously for MV3 worker and Firefox event-page wakeups.
  browser.runtime.onMessage.addListener((message: PopupRequest,sender,respond) => {
    if (sender.id !== browser.runtime.id || sender.url !== browser.runtime.getURL('/popup.html')) return false
    const reply = (data:PopupResponse) => respond(data)
    enqueue(()=>run(message)).then(result=>reply({result}),error=>reply({error:error.message}))
    return true
  })
  for (const event of [api.onCreated,api.onChanged,api.onMoved,api.onRemoved,api.onChildrenReordered,api.onImportEnded]) {
    event?.addListener(schedule)
  }
  browser.alarms.onAlarm.addListener(e=>{if(e.name===alarm)schedule()})
  browser.runtime.onStartup.addListener(schedule)
  browser.runtime.onInstalled.addListener(schedule)
  void browser.alarms.get(alarm).then(current=>{
    if (!current) return browser.alarms.create(alarm,{periodInMinutes:3})
  })
})
