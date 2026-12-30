import { browser } from 'wxt/browser'
import { isObject, protocolVersion } from '@yopo/protocol'
import type { NativeRequest, StorageApi, StorageState } from '@yopo/bookmark-core'
import { ProviderCache } from './syncHealth'

const host = 'app.yopo.native'
let negotiated = false
export const providers = new ProviderCache()

// Never rename the keys or enable a new namespace on upgrade.
export const storage: StorageApi = {
  async get(keys) {
    const values = await browser.storage.local.get(keys)
    return values as StorageState
  },
  set(values) { return browser.storage.local.set(values) },
}

export async function send(request: NativeRequest): Promise<unknown> {
  // An explicit comparison is independent of polling/negotiation. It must
  // not refresh or invalidate the normal synchronization checkpoint.
  if (request.action === 'syncAudit' || request.action === 'syncAuditLive')
    return browser.runtime.sendNativeMessage(host, { ...request, protocolVersion })
  try {
    // Legacy Hosts preserve every offline apply field verbatim. Do not
    // change those bodies until we've seen a versioned peer.
    const message = request.action === 'apply' && !negotiated ? request : {...request, protocolVersion}
    const result:unknown = await browser.runtime.sendNativeMessage(host,
      request.action === 'state' ? { ...message, includeSyncHealth: true } : message)
    if (isObject(result) && ['state','hostInfo'].includes(request.action))
      negotiated = result.protocolVersion === protocolVersion
    if (request.action === 'state' && isObject(result) && result.nextOffset == null) providers.observe(result)
    if (request.action === 'apply' && isObject(result) && result.status === 'queued') providers.reset()
    if (request.action === 'apply' && !request.transfer && isObject(result) && result.ok === true &&
        result.status === 'committed' && (result.protocolVersion == null || result.protocolVersion === protocolVersion)) {
      // A queued receipt is not a committed write. Never let optional diagnostics
      // reject an acknowledged operation or persist its payload a second time.
      const writeback = { clientId: request.clientId, at: Date.now() }
      await browser.storage.local.set({ writeback }).catch(() => {})
    }
    return result
  } catch {
    providers.reset()
    throw new Error('本地服务未连接。请检查 Yopo 是否已安装并注册到此浏览器。')
  }
}

export async function badge(text: string) {
  const action = import.meta.env.MANIFEST_VERSION === 2 ? browser.browserAction : browser.action
  await action.setBadgeText({text})
}

// A notification signals a newer revision. Always use the regular sync path
// afterwards so offline edits are captured before remote changes are projected.
export function nativeWatcher(schedule: () => void) {
  let watcher: ReturnType<typeof browser.runtime.connectNative> | undefined
  function stop() {
    const port = watcher
    watcher = undefined
    port?.disconnect()
  }
  async function start() {
    if (watcher) return
    const { binding, revision, paused } = await storage.get(['binding','revision','paused'])
    if (paused || !binding || typeof revision !== 'number' || !Number.isSafeInteger(revision) || watcher) return
    const port = browser.runtime.connectNative(host)
    watcher = port
    const request = () => port.postMessage({action:'watch',revision,wake:false,protocolVersion,includeSyncHealth:true})
    port.onDisconnect.addListener(() => {
      void browser.runtime.lastError
      if (watcher === port) {
        providers.reset()
        watcher = undefined
      }
    })
    port.onMessage.addListener(data => {
      if (watcher !== port) return
      providers.observe(data)
      if (data?.ok && data.revision === revision) return request()
      stop()
      if (data?.ok) schedule()
    })
    request()
  }
  return {start,stop}
}
