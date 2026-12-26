import {
  protocolVersion, requireCompatible, isCommandResult, isObject, isPreviewResult, isWebState, type CommandResult, type PreviewCommand,
  isLinkReport, type LinkCheck, type LinkReport, type PreviewResult, type WebCommand, type WebState,
} from '@yopo/protocol'

export interface WebClient {
  state(): Promise<WebState>
  preview<C extends PreviewCommand>(cmd: C): Promise<PreviewResult<C>>
  checkLinks(cmd: LinkCheck): Promise<LinkReport>
  command(command: WebCommand): Promise<CommandResult>
}

/** Only the daemon serving the page can receive bookmark and credential writes. */
export function createWebClient(transport: typeof fetch = globalThis.fetch): WebClient {
  async function request(command?: WebCommand | PreviewCommand | LinkCheck): Promise<unknown> {
    const headers: Record<string, string> = { 'X-Yopo': '1', 'X-Yopo-Protocol': String(protocolVersion) }
    if (command) headers['Content-Type'] = 'application/json'
    const options: RequestInit = {
      method: command ? 'POST' : 'GET',
      headers,
      body: command ? JSON.stringify(command) : undefined,
      cache: 'no-store',
      mode: 'same-origin',
      redirect: 'error',
      signal: AbortSignal.timeout(command ? 120000 : 10000),
    }
    let response: Response
    let data: unknown
    try {
      response = await transport(command ? '/api/command' : '/api/state', options)
      data = await response.json()
    } catch (error) {
      if (error instanceof Error && error.name === 'TimeoutError')
        throw new Error('服务响应超时，请刷新核对操作结果。')
      if (error instanceof SyntaxError) throw new Error('本地服务返回的数据格式无效。')
      throw new Error('连接本地服务失败，请确认 Yopo 正在运行。')
    }
    requireCompatible(data)
    if (!response.ok || !isObject(data) || data.ok !== true) {
      throw new Error(isObject(data) && typeof data.error === 'string'
        ? data.error : '操作未完成，请刷新后重试。')
    }
    return data
  }
  return {
    async state() {
      const data = await request()
      if (!isWebState(data)) throw new Error('书签库数据不完整，请确认本地服务版本。')
      return data
    },
    async preview<C extends PreviewCommand>(command: C): Promise<PreviewResult<C>> {
      const data = await request(command)
      if (!isPreviewResult(command,data)) throw new Error('预览数据不完整，请重新核对。')
      return data
    },
    async checkLinks(command) {
      if (command.confirmed !== true || command.ids.length < 1 || command.ids.length > 20)
        throw new Error('请选择 1 到 20 条网址并确认访问范围。')
      const data = await request(command)
      if (!isLinkReport(command, data)) throw new Error('检查结果不完整，请重新核对。')
      return data
    },
    async command(command) {
      // A timeout may happen after commit. Retrying here could duplicate a write.
      const data = await request(command)
      if (!isCommandResult(data)) throw new Error('本地服务未确认操作，请刷新核对。')
      return data
    },
  }
}
