import { browser } from 'wxt/browser'
import type { Bridge } from '@yopo/bookmark-core'
import { currentTarget, localFields, samePage, type CaptureCommand } from '../navigation'

/** This path never enters the offline outbox, bookmark backups or persisted error handling. */
export async function captureRequest(bridge: Bridge, request: CaptureCommand) {
  if (await bridge.checkSource()) throw new Error('Source unavailable')
  const state = await browser.storage.local.get([
    ...localFields, 'paused', 'outbox', 'missing', 'job', 'transferJob', 'restoreJob', 'attachJob',
    'joinJob', 'migrationJob',
  ])
  if (state.paused || state.job || state.transferJob || state.restoreJob || state.joinJob || state.attachJob ||
      state.migrationJob || (Array.isArray(state.outbox) && state.outbox.length) ||
      (Array.isArray(state.missing) && state.missing.length) || !currentTarget(state, request))
    throw new Error('Bookmark changed')
  const [active] = await browser.tabs.query({active:true, lastFocusedWindow:true})
  if (!samePage(request.tab, active)) throw new Error('Page changed')
  const {id, url, spaceId, revision} = request
  if (request.cmd === 'captureCheck') {
    const result = await bridge.native({action:'navigationOffline',revision,ids:[id],wake:false})
    const item = result.items[0]
    if (!item || item.id !== id || item.url !== url || item.spaceId !== spaceId)
      throw new Error('Bookmark changed')
    return {navigationRevision: result.navigationRevision}
  }
  return bridge.native({action:'navigationCapture', wake:false, id, url, spaceId, revision,
    navigationRevision:request.navigationRevision, cover:request.cover})
}
