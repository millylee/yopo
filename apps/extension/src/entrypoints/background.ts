import { defineBackground } from 'wxt/utils/define-background'
import { browser } from 'wxt/browser'
import { Bridge, NativeDragPending, ProfileRecovery } from '@yopo/bookmark-core'
import { bookmarkAdapter } from '../adapters/bookmarks'
import { InputBusy, NativeEvents } from '../adapters/nativeEvents'
import { ownBookmarkEvents } from '../adapters/ownBookmarkEvents'
import { badge, nativeWatcher, providers, send, storage } from '../adapters/runtime'
import { auditLive, auditSync, type AuditScope, type SyncAudit } from '../adapters/syncAudit'
import { hasManagementFolder, writebackTime } from '../adapters/syncHealth'
import { cancelNavigationRefresh, observeNavigation, refreshNavigation } from '../adapters/navigationCache'
import { captureRequest } from '../adapters/capture'
import type { CaptureCommand } from '../navigation'
import {
  isObject,
  PUBLIC_SPACE,
  type ManagerRequest,
  type PopupRequest,
  type PopupResult,
  type RecoveryRequest,
  type Status,
} from '@yopo/protocol'

const alarm = 'yopo-reconcile'
const retryAlarm = 'yopo-retry-capture'
type Request = PopupRequest | { cmd: 'event' }

async function readStatus(scopeIssue: Status['scopeIssue'], collecting = false): Promise<Status> {
  const {
    binding: b,
    revision,
    publicConflict,
    transferVersion,
    transferJob,
    lastSync,
    outbox,
    problem,
    missing,
    job,
    progress,
    available,
    paused,
    joinJob,
    attachJob,
  } = await storage.get([
    'binding',
    'revision',
    'lastSync',
    'publicConflict',
    'transferVersion',
    'transferJob',
    'outbox',
    'problem',
    'missing',
    'job',
    'progress',
    'available',
    'paused',
    'joinJob',
    'attachJob',
  ])
  const ordered = new Map((available ?? []).map((s,i)=>[s.id,i]))
  const spaces=b?.spaces.filter(s=>s.id===b.active || !s.archived)
    .sort((a,b)=>(ordered.get(a.id)??Infinity)-(ordered.get(b.id)??Infinity))
  return {
    health: b ? {
      collecting,
      lastWriteback: writebackTime((await browser.storage.local.get('writeback')).writeback, b.clientId),
      provider: providers.active(b.active, revision),
    } : undefined,
    active: b?.active ?? joinJob?.initial[0]?.active,
    scope: b?.scope ?? 'local',
    spaces,
    scopeIssue,
    publicConflict,
    publicCount:
      transferVersion === 1 && !publicConflict
        ? [...(b?.links ?? []), ...(b?.peer?.links ?? [])].filter((l) => l.node.spaceId === PUBLIC_SPACE)
            .length
        : undefined,
    fixedCount: (b?.fixed.length ?? 0) + (b?.peer?.fixed.length ?? 0),
    unified: !!b?.peer,
    accountOffline: !!b?.accountOffline,
    newSpaces: (available ?? []).filter((s) => !s.archived && !b?.spaces.some((p) => p.id === s.id)),
    count: (b?.links.length ?? 0) + (b?.peer?.links.length ?? 0),
    pending: (outbox?.length ?? 0) + (transferJob ? 1 : 0),
    lastSync,
    problem,
    paused: paused || !!joinJob || !!attachJob,
    missing: (missing ?? []).map(({ id, title }) => ({ id, title })),
    job: job ? { type: job.type, done: progress?.done ?? 0, total: job.steps.length } : null,
  }
}

export default defineBackground(() => {
  const api = browser.bookmarks
  const events = new NativeEvents({
    schedule: () => schedule('local'),
    read: () => browser.storage.local.get(['binding', 'privateIndex', 'sourceSnapshot', 'nativeInput']),
    write: (nativeInput) =>
      nativeInput ? browser.storage.local.set({ nativeInput }) : browser.storage.local.remove('nativeInput'),
  })
  const tracked = ownBookmarkEvents(
    bookmarkAdapter(api, import.meta.env.FIREFOX ? 'firefox' : 'chromium'),
    events,
  )
  const bridge = new Bridge({
    storage,
    send: observeNavigation,
    api: tracked.api,
    beforeCapture: (tree, binding) => events.beforeCapture(tree, binding),
  })
  const watcher = nativeWatcher(() => schedule())
  const recovery = new ProfileRecovery(tracked.api, storage, { request: bridge.native, state: bridge.state }, browser.runtime.id)
  async function status() {
    await events.ready
    if ((await storage.get('restoreJob')).restoreJob)
      return { ...(await readStatus(undefined)), problem: '有未完成的书签恢复，请打开「恢复与迁移」继续。' }
    if (events.importNotice) return { ...(await readStatus(undefined)), problem: events.importNotice }
    const issue = await bridge.checkSource()
    const { navigationBlocked } = await browser.storage.local.get('navigationBlocked')
    if (!!navigationBlocked !== !!issue) await browser.storage.local.set({ navigationBlocked: !!issue })
    if (issue) {
      watcher.stop()
      await badge('Ⅱ')
    }
    const value = await readStatus(issue, events.pending)
    if (!value.active) {
      // A store install has its own storage even in a previously connected
      // profile. Do not re-import the existing bar or infer the old identity.
      const orphaned = hasManagementFolder(await tracked.api.getTree())
      value.health = { orphaned }
      await badge(orphaned ? '?' : value.paused ? 'Ⅱ' : '')
    }
    if (!issue && value.active && !value.job) {
      try {
        value.review = await bridge.nativeReview()
      } catch (error) {
        value.problem ??= error instanceof Error ? error.message : String(error)
      }
    }
    if (!issue && value.active && !value.unified) value.additionalSource = await bridge.additionalSource()
    return value
  }
  let queue: Promise<void> = Promise.resolve()
  let scheduled: 'local' | 'refresh' | 'retry' | undefined
  function enqueue<T>(work: () => Promise<T>) {
    const task = queue.then(work)
    queue = task.then(
      () => {},
      () => {},
    )
    return task
  }
  async function run(message: Request): Promise<PopupResult> {
    try {
      if (message.cmd === 'status') return await status()
      if (message.cmd === 'checkHost') {
        const { hostVersion } = await bridge.native({ action: 'hostInfo' })
        return { hostVersion }
      }
      if (message.cmd === 'open') {
        const url = new URL((await bridge.native({ action: 'open' })).url)
        if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
          throw new Error('拒绝非本机的导航地址。')
        await browser.tabs.create({ url: url.href })
        return {}
      }
      if (message.cmd === 'pause') {
        cancelNavigationRefresh()
        watcher.stop()
        await storage.set({ paused: true })
        await badge('Ⅱ')
        return await status()
      }
      if ((await storage.get('restoreJob')).restoreJob) return await status()
      await events.begin(
        message.cmd === 'event'
          ? 'auto'
          : message.cmd === 'sync' || message.cmd === 'resume'
            ? 'sync'
            : message.cmd === 'resolveNative'
              ? 'confirm'
              : 'command',
      )
      if (message.cmd === 'previewLocal') return await bridge.localMigration.preview()
      if (message.cmd === 'reconnectAccount') {
        await bridge.reconnectAccount(message.token, message.confirmed)
        return await status()
      }
      if (message.cmd === 'migrateLocal') {
        await bridge.localMigration.confirm(message.token, message.confirmed)
        watcher.stop()
        await badge('Ⅱ')
        return await status()
      }
      const { paused, binding, joinJob, attachJob } = await storage.get([
        'paused',
        'binding',
        'joinJob',
        'attachJob',
      ])
      if ((joinJob || attachJob) && message.cmd !== 'resume') return await status()
      if ((paused && message.cmd !== 'resume') || (message.cmd === 'event' && !binding)) return await status()
      switch (message.cmd) {
        case 'quickPreview':
          return await bridge.quickPreview()
        case 'quickSave':
          await bridge.quickSave(message)
          break
        case 'preview':
          return await bridge.preview(message.scope)
        case 'previewAdditional':
          return await bridge.previewAdditional()
        case 'bind':
          await bridge.bind(message)
          break
        case 'attach':
          await bridge.attach(message.id)
          break
        case 'switch':
          await bridge.switchTo(message.id)
          break
        case 'sync':
          await bridge.sync({ approved: message.approved || [] })
          break
        case 'resolveNative':
          await bridge.resolveNative(message.token, message.choice, message.confirmed, message.destination)
          break
        case 'resume':
          if (joinJob || attachJob) await bridge.retryJoin()
          else await bridge.sync()
          break
        case 'event':
          await bridge.sync({ wake: false })
          break
        default:
          throw new Error('未知请求。')
      }
      events.complete()
      if (message.cmd === 'resume' && (await bridge.checkSource())) return await status()
      await storage.set(message.cmd === 'resume' ? { problem: null, paused: false } : { problem: null })
      // A notification port can disappear after the operation committed.
      // The periodic alarm still reconciles without replaying a popup command.
      await watcher.start().catch(() => providers.reset())
      const result = await status()
      if (!result.scopeIssue) await badge(result.review ? '?' : '')
      if (!result.scopeIssue && !result.paused && !result.job && !result.review && !result.pending)
        void refreshNavigation().catch(() => { /* Optional cache, never fail or retry a bookmark operation. */ })
      return result
    } catch (error) {
      if (error instanceof NativeDragPending) {
        events.complete()
        await storage.set(message.cmd === 'resume' ? { problem: null, paused: false } : { problem: null })
        await badge('?')
        return status()
      }
      if (error instanceof InputBusy) {
        if (message.cmd === 'event') return {}
        throw error
      }
      if (message.cmd === 'resume' || message.cmd === 'migrateLocal') await storage.set({ paused: true })
      if (message.cmd === 'event' && (await bridge.checkSource())) return await status()
      if (!['preview', 'open', 'status', 'checkHost'].includes(message.cmd)) {
        await storage.set({ problem: error instanceof Error ? error.message : String(error) })
        await badge('!')
      }
      throw error
    }
  }
  function schedule(kind: 'local' | 'refresh' | 'retry' = 'refresh') {
    if (scheduled) {
      if (kind === 'refresh') scheduled = kind
      return
    }
    scheduled = kind
    void enqueue(async () => {
      // A manual sync or switch ahead of this timer may already have consumed
      // the same burst. Never discard an independent watcher or alarm refresh.
      const reason = scheduled
      const consumed = reason === 'local' && !events.pending
      scheduled = undefined
      if (consumed) return
      // A durable one-shot retry survives worker suspension and a short Host
      // outage. It never authorizes an edit, consumes a review or wakes a
      // deliberately stopped daemon. The regular alarm handles longer outages.
      if (reason === 'retry' && !events.pending && !(await storage.get('outbox')).outbox?.length) return
      try {
        await run({ cmd: 'event' })
      } catch {
        if (reason === 'retry') return
        const { outbox, paused, restoreJob } = await storage.get(['outbox', 'paused', 'restoreJob'])
        if (outbox?.length && !paused && !restoreJob && !(await browser.alarms.get(retryAlarm)))
          await browser.alarms.create(retryAlarm, { delayInMinutes: 0.5 })
      }
    })
  }

  // Register synchronously for MV3 worker and Firefox event-page wakeups.
  async function manage(message: ManagerRequest) {
    await events.begin('command')
    if (message.cmd === 'manager') return bridge.manager()
    if (message.cmd === 'planMove') return bridge.planMove(message.ids, message.destination, message.stamp)
    if (message.cmd !== 'applyMove') throw new Error('未知的管理请求。')
    const result = await bridge.applyMove(message.token, message.confirmed)
    events.complete()
    await storage.set({ problem: null })
    await badge('')
    await watcher.start().catch(() => providers.reset())
    return result
  }
  let latestAudit: SyncAudit | undefined
  browser.runtime.onMessage.addListener((message: PopupRequest | ManagerRequest | RecoveryRequest | CaptureCommand |
    { cmd: 'syncAudit' } | { cmd: 'syncAuditLive'; ticket: string; confirmed: true }, sender, respond) => {
    if (sender.id !== browser.runtime.id) return false
    const fromManager = sender.url === new URL('/manage.html', browser.runtime.getURL('/')).href
    const fromRestore = sender.url === new URL('/restore.html', browser.runtime.getURL('/')).href
    if (!fromManager && !fromRestore && sender.url !== browser.runtime.getURL('/popup.html')) return false
    const action = async () => {
      if (message.cmd === 'syncAudit') {
        if (fromManager || fromRestore) throw new Error('请求来源无效。')
        // Serialize with writes, but do not enter the sync pipeline. Reading
        // status through the bridge could auto-pause or update a binding.
        latestAudit = undefined
        latestAudit = await auditSync(
          async () => await browser.storage.local.get([
            'binding', 'paused', 'job', 'joinJob', 'attachJob', 'transferJob', 'restoreJob',
            'migrationJob', 'privateIndex', 'sourceSnapshot', 'nativeInput',
          ]) as AuditScope,
          () => tracked.api.getTree(), send,
        ).catch(() => { throw new Error('无法完成只读核对。') })
        return latestAudit
      }
      if (message.cmd === 'syncAuditLive') {
        const audit = latestAudit
        if (fromManager || fromRestore || message.confirmed !== true ||
            !audit?.ticket || message.ticket !== audit.ticket) throw new Error('核对已失效。')
        const { binding } = await storage.get('binding')
        if (audit !== latestAudit || binding?.active !== audit.active) throw new Error('核对已失效。')
        const result = await auditLive(audit, send).catch(() => ({ error: 'retry' as const }))
        if (audit !== latestAudit) throw new Error('核对已失效。')
        return result
      }
      if (message.cmd === 'captureCheck' || message.cmd === 'captureSave') {
        if (fromManager || fromRestore) throw new Error('请求来源无效。')
        await events.ready
        if (events.pending) throw new Error('书签正在变化。')
        return captureRequest(bridge, message)
      }
      if (message.cmd === 'recoveryStatus' || message.cmd === 'recoveryExport' ||
          message.cmd === 'recoveryPreview' || message.cmd === 'recoveryApply' || message.cmd === 'recoveryResume') {
        if (!fromRestore) throw new Error('请求来源无效。')
        if (message.cmd !== 'recoveryStatus') await events.begin('command')
        const result = await recovery.run(message)
        if (message.cmd === 'recoveryApply' || message.cmd === 'recoveryResume') {
          watcher.stop()
          await badge('Ⅱ')
        }
        return result
      } else if (message.cmd === 'manager' || message.cmd === 'planMove' || message.cmd === 'applyMove') {
        if (fromManager) return manage(message)
      } else if (!fromManager && !fromRestore) return run(message)
      throw new Error('请求来源无效。')
    }
    // A slow provider must not block native edits, pause or recovery. The
    // daemon checks the revision both before and after this independent GET.
    const task = message.cmd === 'syncAuditLive' ? action() : enqueue(action)
    task.then(
      (result) => respond({ result }),
      (error) => respond({ error: error.message }),
    )
    return true
  })
  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return
    events.sourceChanged(changes)
    const next = changes.binding?.newValue, previous = changes.binding?.oldValue
    if (isObject(previous) && (!isObject(next) || next.clientId !== previous.clientId ||
        next.active !== previous.active)) latestAudit = undefined
    if (changes.paused?.newValue || changes.navigationBlocked?.newValue ||
        changes.dashboardPublic?.newValue === false ||
        (isObject(previous) && (!isObject(next) || next.clientId !== previous.clientId ||
          next.accountOffline !== previous.accountOffline)))
      cancelNavigationRefresh()
  })
  api.onCreated.addListener(tracked.created)
  api.onChanged.addListener(tracked.changed)
  api.onMoved.addListener(tracked.moved)
  api.onRemoved.addListener((id) => events.removed(id))
  api.onChildrenReordered?.addListener(() => events.change())
  api.onImportBegan?.addListener(() => events.importBegan())
  api.onImportEnded?.addListener(() => events.importEnded())
  browser.alarms.onAlarm.addListener((e) => {
    if (e.name === alarm) schedule()
    if (e.name === retryAlarm) schedule('retry')
  })
  browser.runtime.onStartup.addListener(() => schedule())
  browser.runtime.onInstalled.addListener(() => schedule())
  void browser.alarms.get(alarm).then((current) => {
    if (!current) return browser.alarms.create(alarm, { periodInMinutes: 3 })
  })
})
