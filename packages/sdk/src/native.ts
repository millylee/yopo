import {
  isObject, isRemoteState, requireCompatible, type ApplyRequest, type BackupRequest, type NativeRequest,
  type NodeRecord, type RemoteState,
} from '@yopo/protocol'

export class NativeRejection extends Error {}

/** Transport is supplied by the extension. No browser globals in the shared client. */
export function createNativeClient(send: (request: NativeRequest) => Promise<unknown>) {
  let incompatible = false
  function request(message: { action: 'hostInfo' }): Promise<{ ok: true; hostVersion: string }>
  function request(message: { action: 'open' }): Promise<{ ok: true; url: string }>
  function request(message: Extract<NativeRequest, { action: 'state' }>): Promise<RemoteState>
  function request(message: ApplyRequest): Promise<{ status: 'queued' | 'committed' }>
  function request(message: BackupRequest): Promise<{ ok: true }>
  async function request(message: NativeRequest): Promise<unknown> {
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
    if (message.action === 'hostInfo' && typeof data.hostVersion !== 'string')
      throw new Error('请检查 Yopo 本机程序是否已升级。')
    if (message.action === 'open' && typeof data.url !== 'string') throw new Error('未返回本机导航地址。')
    if (message.action === 'state' && !isRemoteState(data)) throw new Error('书签数据格式无效，已暂停。')
    if (message.action === 'state') incompatible = false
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
