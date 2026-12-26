import { browser } from 'wxt/browser'
import { isObject, protocolVersion } from '@yopo/protocol'
import type { NativeRequest, StorageApi, StorageState } from '@yopo/bookmark-core'

const host = 'app.yopo.native'
let negotiated = false

// Never rename the keys or enable a new namespace on upgrade.
export const storage: StorageApi = {
  async get(keys) {
    const values = await browser.storage.local.get(keys)
    return values as StorageState
  },
  set(values) { return browser.storage.local.set(values) },
}

export async function send(request: NativeRequest): Promise<unknown> {
  try {
    // Legacy Hosts preserve every offline apply field verbatim. Do not
    // change those bodies until we've seen a versioned peer.
    const message = request.action === 'apply' && !negotiated ? request : {...request, protocolVersion}
    const result:unknown = await browser.runtime.sendNativeMessage(host,message)
    if (isObject(result) && ['state','hostInfo'].includes(request.action))
      negotiated = result.protocolVersion === protocolVersion
    return result
  } catch {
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
    const request = () => port.postMessage({action:'watch',revision,wake:false,protocolVersion})
    port.onDisconnect.addListener(() => {
      void browser.runtime.lastError
      if (watcher === port) watcher = undefined
    })
    port.onMessage.addListener(data => {
      if (watcher !== port) return
      if (data?.ok && data.revision === revision) return request()
      stop()
      if (data?.ok) schedule()
    })
    request()
  }
  return {start,stop}
}
