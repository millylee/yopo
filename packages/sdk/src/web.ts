import {
  isDesktopUpdate, type DesktopUpdate,
  protocolVersion, requireCompatible, isCommandResult, isObject, isPreviewResult, isWebState, type CommandResult, type PreviewCommand,
  isLinkReport, type LinkCheck, type LinkReport, type PreviewResult, type WebCommand, type WebState,
  isNavigationMeta, isNavImageBatch, isNavigationImages, isNavigationWrite, isNavigationResult,
  type NavigationCommand, type NavigationMeta, type NavImageRequest, type NavigationImages,
  type NavigationSave, type NavigationClearCache, type NavigationResult,
  isNavigationSite, isNavigationSiteResult, type NavigationSite, type NavigationSiteResult,
  isNavigationTransfer, isNavigationTransferResult, type NavigationTransfer, type NavigationTransferResult,
} from '@yopo/protocol'

export interface WebClient {
  state(): Promise<WebState>
  checkDesktopUpdate(): Promise<DesktopUpdate>
  navigationMeta(): Promise<NavigationMeta>
  navigationImages(images: NavImageRequest[]): Promise<NavigationImages>
  navigationSave(command: NavigationSave): Promise<NavigationResult>
  navigationClearCache(command: NavigationClearCache): Promise<NavigationResult>
  navigationSite(command: NavigationSite): Promise<NavigationSiteResult>
  navigationTransfer(command: NavigationTransfer): Promise<NavigationTransferResult>
  preview<C extends PreviewCommand>(cmd: C): Promise<PreviewResult<C>>
  checkLinks(cmd: LinkCheck): Promise<LinkReport>
  command(command: WebCommand): Promise<CommandResult>
}

/** Only the daemon serving the page can receive bookmark and credential writes. */
export function createWebClient(transport: typeof fetch = globalThis.fetch): WebClient {
  async function request(command?: WebCommand | PreviewCommand | LinkCheck | NavigationCommand | {action:'checkDesktopUpdate'}): Promise<unknown> {
    const headers: Record<string, string> = { 'X-Yopo': '1', 'X-Yopo-Protocol': String(protocolVersion) }
    if (command) headers['Content-Type'] = 'application/json'
    const options: RequestInit = {
      method: command ? 'POST' : 'GET',
      headers,
      body: command ? JSON.stringify(command) : undefined,
      cache: 'no-store',
      mode: 'same-origin',
      // Firefox and WebKit otherwise send Origin: null on local POSTs when
      // the document suppresses referrers. Keep the daemon's origin check intact.
      referrerPolicy: command ? 'same-origin' : 'no-referrer',
      redirect: 'error',
      signal: AbortSignal.timeout(command && command.action !== 'checkDesktopUpdate' ? 120000 : 10000),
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
  async function writeNavigation(command: NavigationSave | NavigationClearCache) {
    if (!isNavigationWrite(command)) throw new Error('请核对导航设置和图片格式。')
    const data = await request(command)
    if (!isNavigationResult(data)) throw new Error('本机未确认导航设置，请刷新核对。')
    return data
  }
  return {
    async checkDesktopUpdate() {
      const data = await request({action:'checkDesktopUpdate'})
      if (!isDesktopUpdate(data)) throw new Error('无法核对官网更新清单。')
      return data
    },
    async navigationMeta() {
      const data = await request({action: 'navigationMeta'})
      if (!isNavigationMeta(data)) throw new Error('导航数据不完整，请确认本地服务版本。')
      return data
    },
    async navigationImages(images) {
      if (!isNavImageBatch(images)) throw new Error('每批可读取 1 到 8 张导航图片。')
      const data = await request({action: 'navigationImages', images})
      if (!isNavigationImages(images, data)) throw new Error('导航图片返回异常，请刷新核对。')
      return data
    },
    navigationSave: writeNavigation,
    navigationClearCache: writeNavigation,
    async navigationTransfer(command) {
      if (!isNavigationTransfer(command)) throw new Error('请核对空间、展示资料和预览凭证。')
      const data = await request(command)
      if (!isNavigationTransferResult(command, data)) throw new Error('展示资料操作未确认，请刷新核对。')
      return data
    },
    async navigationSite(command) {
      if (!isNavigationSite(command)) throw new Error('请先确认访问范围。')
      const data = await request(command)
      if (!isNavigationSiteResult(data)) throw new Error('站点资料返回异常，请刷新核对。')
      return data
    },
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
