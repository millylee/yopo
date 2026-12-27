import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { browser } from 'wxt/browser'
import { displayBookmarkUrl } from '@yopo/ui'
import { isObject } from '@yopo/protocol'
import { t } from '../../i18n'
import { spaceLabel } from '../../presentation'
import {
  captureChoices, checkedCapture, localFields, samePage,
  type CaptureCommand, type CaptureTab, type LocalNavigation,
} from '../../navigation'

type Source = {
  tab: CaptureTab
  revision: number
  choices: ReturnType<typeof captureChoices>
}

async function activeTab() {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true })
  if (!tab || !samePage(tab, tab)) throw new Error('Unavailable')
  // Do not forward titles, favicons, opener IDs or browser metadata.
  const { id, windowId, active, incognito, url } = tab
  return { id, windowId, active, incognito, url }
}

async function request(message: CaptureCommand) {
  const reply: unknown = await browser.runtime.sendMessage(message)
  if (!isObject(reply) || !isObject(reply.result) || typeof reply.result.navigationRevision !== 'number' ||
      !Number.isSafeInteger(reply.result.navigationRevision)) throw new Error('Unavailable')
  return reply.result.navigationRevision
}

export function Capture({ close }: { close: () => void }) {
  const [source, setSource] = useState<Source>()
  const [id, select] = useState('')
  const [preview, show] = useState<{image: HTMLImageElement; navigationRevision: number}>()
  const [busy, wait] = useState(false)
  const [failure, fail] = useState(false)
  const [saved, done] = useState(false)
  const [crop, adjust] = useState({ zoom: 100, x: 50, y: 50 })
  const canvas = useRef<HTMLCanvasElement>(null)
  const invalid = useRef(false)
  const choice = source?.choices.find(c => c.node.id === id)

  useEffect(() => {
    let expected: CaptureTab | undefined
    const discard = () => {
      invalid.current = true
      show(undefined)
      fail(true)
    }
    const activated = ({windowId, tabId}: {windowId:number; tabId:number}) => {
      if (!expected || windowId !== expected.windowId || tabId !== expected.id) discard()
    }
    const updated = (tabId:number, update:{url?:string; status?:string}) => {
      if (tabId === expected?.id && (update.status === 'loading' || update.url !== undefined)) discard()
    }
    const focused = (windowId:number) => {
      if (windowId !== expected?.windowId) discard()
    }
    browser.tabs.onActivated.addListener(activated)
    browser.tabs.onUpdated.addListener(updated)
    browser.windows.onFocusChanged.addListener(focused)
    void (async () => {
      expected = await activeTab()
      const state = await browser.storage.local.get(localFields) as LocalNavigation
      if (invalid.current || !samePage(expected, await activeTab()) || typeof state.revision !== 'number')
        return discard()
      const choices = captureChoices(state, expected)
      setSource({tab: expected, choices, revision: state.revision})
      if (choices.length === 1) select(choices[0]!.node.id)
    })().catch(discard)
    return () => {
      invalid.current = true
      browser.tabs.onActivated.removeListener(activated)
      browser.tabs.onUpdated.removeListener(updated)
      browser.windows.onFocusChanged.removeListener(focused)
    }
  }, [])

  useLayoutEffect(() => {
    const out = canvas.current
    if (!preview || !out) return
    const { image } = preview
    const width = image.naturalWidth * 100 / crop.zoom, height = image.naturalHeight * 100 / crop.zoom
    const scale = Math.min(1, 640 / Math.max(width, height))
    out.width = Math.max(1, Math.round(width * scale))
    out.height = Math.max(1, Math.round(height * scale))
    const ctx = out.getContext('2d')
    if (!ctx) return fail(true)
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(image, (image.naturalWidth - width) * crop.x / 100,
      (image.naturalHeight - height) * crop.y / 100, width, height, 0, 0, out.width, out.height)
  }, [preview, crop])

  async function act() {
    if (!source || !choice || busy || invalid.current) return
    wait(true)
    const { tab, revision } = source
    const { id, spaceId, url } = choice.node
    const target = { tab, id, spaceId, url, revision, identity: choice.identity }
    const current = async () => samePage(tab, await activeTab()) && !invalid.current
    try {
      if (!preview) {
        const navigationRevision = await request({ ...target, cmd: 'captureCheck' })
        const image = new Image()
        image.src = await checkedCapture(current, () => browser.tabs.captureVisibleTab(tab.windowId, {format:'png'}))
        await image.decode()
        if (!(await current())) throw new Error('Page changed')
        show({image, navigationRevision})
      } else {
        const cover = canvas.current?.toDataURL('image/jpeg', 0.86)
        if (!cover || !(await current())) throw new Error('Page changed')
        await request({...target, cmd:'captureSave', navigationRevision:preview.navigationRevision, cover})
        show(undefined)
        done(true)
      }
    } catch {
      show(undefined)
      fail(true)
    } finally {
      wait(false)
    }
  }

  return <section id="capture">
    <h1>{t('当前网页封面', '目前網頁封面', 'Page cover')}</h1>
    {saved ? <p role="status">{t('封面已保存在本机。', '封面已儲存在本機。', 'Cover saved locally.')}</p> :
      failure ? <p role="alert">{t(
        '无法确认页面或保存结果。请核对普通窗口中的网页、已接入的书签和本机连接，再重试。',
        '無法確認網頁或儲存結果。請確認一般視窗中的網頁、已連接的書籤和本機連線，再重試。',
        'Could not verify the page or save result. Check the page in a regular window, the bookmark and the local connection.',
      )}</p> :
      !source ? <p>{t('读取中…', '讀取中…', 'Loading…')}</p> :
      !source.choices.length ? <p>{t('请先收藏当前网页并同步。', '請先收藏目前網頁並同步。', 'Bookmark and sync this page first.')}</p> :
      <>
        <p>{new URL(source.tab.url!).host} · {t('仅本机保存缩略图，可在导航页删除。', '僅在本機儲存縮圖，可在導覽頁刪除。', 'Only a thumbnail is saved locally. Remove it on the dashboard.')}</p>
        <label>{t('选择书签', '選擇書籤', 'Choose bookmark')}
          <select value={id} disabled={busy || !!preview} onChange={e => select(e.target.value)}>
            {source.choices.length > 1 && <option value="">{t('请选择目录和书签', '請選擇資料夾和書籤', 'Choose folder and bookmark')}</option>}
            {source.choices.map(({node, space, path}, index) => <option key={node.id} value={node.id}>
              {index + 1}. {space ? spaceLabel(space) : t('公共空间', '共用空間', 'Shared')} / {path.map(displayBookmarkUrl).join(' / ')}
            </option>)}
          </select>
        </label>
        {preview && <>
          <canvas ref={canvas} aria-label={t('封面预览', '封面預覽', 'Cover preview')} />
          {(['zoom','x','y'] as const).map(key => <label className="crop" key={key}>
            {key === 'zoom' ? t('裁剪缩放','裁切縮放','Zoom') : key === 'x' ? t('水平','水平','Horizontal') : t('垂直','垂直','Vertical')}
            <input type="range" min={key === 'zoom' ? 100 : 0} max={key === 'zoom' ? 400 : 100}
              value={crop[key]} disabled={busy || (key !== 'zoom' && crop.zoom === 100)}
              onChange={e => adjust({...crop, [key]:Number(e.target.value)})} />
          </label>)}
        </>}
      </>}
    <div className="row actions">
      <button disabled={busy} onClick={close}>{saved || failure ? t('返回','返回','Back') : t('取消','取消','Cancel')}</button>
      {!failure && !saved && !!source?.choices.length &&
        <button className="primary" id={preview ? 'capture-save' : 'capture-now'} disabled={busy || !choice} onClick={act}>
          {preview ? t('设为封面','設為封面','Set as cover') : t('截取可见区域','擷取可見區域','Capture visible area')}
        </button>}
    </div>
  </section>
}
