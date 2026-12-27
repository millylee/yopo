import { browser } from 'wxt/browser'
import { isObject, type NativeRequest, type OfflineItem } from '@yopo/protocol'
import { createNativeClient } from '@yopo/sdk'
import { cacheTargets, localFields, matches, visibleNavigation, type LocalNavigation } from '../navigation'
import { send } from './runtime'

// Learn capability and revisions from the last page of an existing state read.
// Opening the dashboard never starts this work or connects to the host.
let observed: {revision: number; navigationRevision?: number} | undefined
export async function observeNavigation(request: NativeRequest) {
  const result = await send(request)
  if (request.action === 'state' && isObject(result) && result.ok && result.nextOffset == null &&
      typeof result.revision === 'number') {
    observed = { revision: result.revision,
      navigationRevision: result.navigationVersion === 1 && typeof result.navigationRevision === 'number'
        ? result.navigationRevision : undefined }
  }
  return result
}

const client = createNativeClient(send)
let generation = 0
export function cancelNavigationRefresh() {
  generation++
  observed = undefined
}

export async function refreshNavigation() {
  const hint = observed
  if (!hint) return
  observed = undefined
  const ticket = ++generation
  const { revision, navigationRevision } = hint
  const state = await browser.storage.local.get([...localFields, 'paused', 'navigationCache']) as LocalNavigation & {paused?: boolean}
  if (state.paused || revision !== state.revision || ticket !== generation) return
  const view = visibleNavigation(state)
  const cache = state.navigationCache
  if (view?.identity && navigationRevision !== undefined && isObject(cache) &&
      cache.identity === view.identity && cache.revision === revision && cache.navigationRevision === navigationRevision) return
  if (cache) await browser.storage.local.remove('navigationCache')
  if (!view?.identity || navigationRevision === undefined) return
  const targets = cacheTargets(view)
  const items: OfflineItem[] = []
  let bytes = 0
  for (let i = 0; i < targets.length && ticket === generation; i += 8) {
    const ids = targets.slice(i, i + 8).map(n => n.id)
    const batch = await client.request({action:'navigationOffline', wake:false, revision, ids})
    if (ticket !== generation || batch.navigationRevision !== navigationRevision) return
    for (const row of batch.items) {
      if (!matches(view.tree.byId.get(row.id), row) || !(row.icon || row.description)) continue
      const {id, spaceId, url, description} = row
      const icon = row.icon && bytes + row.icon.length <= 2_000_000 ? row.icon : undefined
      bytes += icon?.length ?? 0
      if (icon || description) items.push({id, spaceId, url, ...(icon && {icon}), ...(description && {description})})
    }
  }
  const latest = await browser.storage.local.get([...localFields, 'paused']) as LocalNavigation & {paused?: boolean}
  if (ticket !== generation || latest.paused || latest.revision !== revision ||
      visibleNavigation(latest)?.identity !== view.identity) return
  await browser.storage.local.set({navigationCache: {identity: view.identity, revision, navigationRevision, items}})
}
