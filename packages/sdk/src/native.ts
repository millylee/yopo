import {
  type BindingLookup, type BindingProof, type HostInfo, validBuildInfo, type DesktopUpdate, isDesktopUpdate,
  isObject, isRemoteState, requireCompatible, type ApplyRequest, type BackupRequest, type NativeRequest,
  type NodeRecord, type RemoteState,
  isNavigationCapture, isNavigationOffline, isNavigationOfflineResult, isNavigationResult,
  type NavigationCapture, type NavigationOffline, type NavigationOfflineResult, type NavigationResult,
} from '@yopo/protocol'

export class NativeRejection extends Error {}

function bindingProof(data: Record<string, unknown>): data is Record<string, unknown> & BindingProof {
  const id = (s: unknown) => typeof s === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(s)
  const digest = (s: unknown) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)
  const pairs = (xs: unknown, max: number) => Array.isArray(xs) && xs.length > 0 && xs.length <= max &&
    xs.every(pair => Array.isArray(pair) && pair.length === 2 && pair.every(id))
  return Number.isSafeInteger(data.at) && Number(data.at) > 0 && id(data.clientId) && id(data.active) &&
    id(data.archive) && Array.isArray(data.fixed) && data.fixed.length <= 50_000 && data.fixed.every(id) &&
    pairs(data.spaces, 256) && pairs(data.links, 50_000) && digest(data.beforeDigest) && digest(data.recordsDigest)
}

/** Transport is supplied by the extension. No browser globals in the shared client. */
export function createNativeClient(send: (request: NativeRequest) => Promise<unknown>) {
  let incompatible = false
  function request(message: { action: 'hostInfo'; wake?: false }): Promise<HostInfo>
  function request(message: { action: 'checkDesktopUpdate'; wake: false }): Promise<DesktopUpdate>
  function request(message: { action: 'open' }): Promise<{ ok: true; url: string }>
  function request(message: Extract<NativeRequest, { action: 'state' }>): Promise<RemoteState>
  function request(message: ApplyRequest): Promise<{ status: 'queued' | 'committed' }>
  function request(message: BackupRequest): Promise<{ ok: true }>
  function request(message: BindingLookup): Promise<BindingProof>
  function request(message: NavigationCapture): Promise<NavigationResult>
  function request(message: NavigationOffline): Promise<NavigationOfflineResult>
  async function request(message: NativeRequest): Promise<unknown> {
    if (message.action === 'lookupBinding' &&
      (!Array.isArray(message.folders) || message.folders.length < 2 || message.folders.length > 257 ||
        ![message.bar, message.other, message.store, ...message.folders].every(id =>
          typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id))))
      throw new Error('本机目录标识无效。')
    if (message.action === 'navigationOffline' && !isNavigationOffline(message))
      throw new Error('离线导航请求无效。')
    if (message.action === 'navigationCapture' && !isNavigationCapture(message))
      throw new Error('封面或书签信息无效。')
    if (incompatible && (message.action === 'navigationCapture' || message.action === 'navigationOffline'))
      throw new Error('本机协议不兼容，请重新同步。')
    if (incompatible && (message.action === 'apply' || message.action === 'backup')) {
      // A pending outbox is normally sent before state is requested. Allow
      // recovery after a service upgrade, but verify compatibility first.
      await request({action:'state',offset:0,wake:message.wake ?? true})
    }
    const data = await send(message)
    try {
      requireCompatible(data)
    } catch (error) {
      incompatible = true
      throw error
    }
    if (!isObject(data) || data.ok !== true) {
      const Failure = isObject(data) && data.rejected === true ? NativeRejection : Error
      throw new Failure(isObject(data) && typeof data.error === 'string'
        ? data.error : '本地服务未回应，请检查 Yopo Native Host 注册。')
    }
    if (message.action === 'hostInfo' && (typeof data.hostVersion !== 'string' || !validBuildInfo(data)))
      throw new Error('请检查 Yopo 本机程序是否已升级。')
    if (message.action === 'checkDesktopUpdate' && !isDesktopUpdate(data))
      throw new Error('无法核对官网更新清单。')
    if (message.action === 'lookupBinding' && !bindingProof(data))
      throw new Error('无法验证本机切换备份。')
    if (message.action === 'open' && typeof data.url !== 'string') throw new Error('未返回本机导航地址。')
    if (message.action === 'state' && !isRemoteState(data)) throw new Error('书签数据格式无效，已暂停。')
    if (message.action === 'state') incompatible = false
    if (message.action === 'navigationOffline' && !isNavigationOfflineResult(message, data))
      throw new Error('离线导航数据不完整。')
    if (message.action === 'navigationCapture' && !isNavigationResult(data))
      throw new Error('本机未确认封面，请刷新核对。')
    if (message.action === 'apply' && data.status !== 'queued' && data.status !== 'committed')
      throw new Error('服务未确认操作。')
    return data
  }

  async function state(wake = true): Promise<RemoteState> {
    let offset = 0, revision: number | undefined
    const nodes: NodeRecord[] = []
    for (;;) {
      const page = await request({ action: 'state', wake, offset })
      revision ??= page.revision
      if (revision !== page.revision) throw new Error('读取时其他设备提交了修改，请重试。')
      nodes.push(...page.nodes)
      if (page.nextOffset == null) return { ...page, nodes }
      if (page.nextOffset <= offset || page.nextOffset !== nodes.length) throw new Error('返回分页无效。')
      offset = page.nextOffset
    }
  }
  return { request, state }
}

export type NativeClient = ReturnType<typeof createNativeClient>
