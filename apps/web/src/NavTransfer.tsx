import { useEffect, useRef, useState } from 'react'
import { Button, Icon } from '@yopo/ui'
import type { NavigationTransfer, NavigationTransferResult } from '@yopo/protocol'
import { t, spaceLabel } from './i18n'
import { navigationObject } from './navigationPlan'
import { client, messageOf } from './useLibrary'
import { useWorkspace } from './workspace'

type Mode = NavigationTransfer['mode']
type Preview = { command: NavigationTransfer; report: NavigationTransferResult; target: string }

async function readArchive(file: File | null) {
  if (!file || file.size > 20 * 1024 * 1024) throw new Error(t("请选择不超过 20 MB 的导航资料 JSON 文件。"))
  const text = await file.text()
  let archive: unknown
  try { archive = JSON.parse(text) } catch { archive = null }
  if (!archive || typeof archive !== 'object' || Array.isArray(archive)) {
    throw new Error(t("无法读取导航资料，请检查文件。"))
  }
  return archive as Record<string, unknown>
}

function download(spaceId: string, archive: Record<string, unknown>) {
  const file = new Blob([JSON.stringify(archive)], { type: 'application/json' })
  const link = document.createElement('a')
  link.href = URL.createObjectURL(file)
  link.download = 'yopo-navigation-' + spaceId + '-' + new Date().toISOString().slice(0, 10) + '.json'
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 30_000)
}

export function NavTransfer() {
  const { data, index, refresh, busy, notify, connectionError } = useWorkspace()
  const { revision, navigationRevision, defaultSync, syncPaused } = data
  const [spaceId, selectSpace] = useState(index.personal[0]?.id ?? index.publicSpace?.id ?? '')
  const [mode, selectMode] = useState<Mode>('export')
  const [screenshots, includeScreenshots] = useState(false)
  const [preview, showPreview] = useState<Preview>()
  const [running, setRunning] = useState(false)
  const [error, setError] = useState('')
  const file = useRef<HTMLInputElement>(null)
  const panel = useRef<HTMLElement>(null)
  const space = index.visible.find(s => s.id === spaceId)
  const config = index.config(spaceId)
  const remote = mode === 'upload' || mode === 'download'
  const target = remote ? navigationObject(defaultSync, spaceId) : ''
  const eligible = !!target && !syncPaused && config.mode === 'inherit' &&
    !!defaultSync.lastSync && !defaultSync.error && !defaultSync.conflict &&
    !!config.lastSync && !config.conflict && !config.dirty && !config.error
  const disabled = busy || running || !!connectionError || !space || (remote && !eligible)
  const modes = {
    export: t("导出到本机"), import: t("从文件导入"),
    upload: t("上传至默认存储"), download: t("从默认存储下载"),
  }
  const report = preview?.report
  const stale = preview && (preview.target !== target || preview.command.revision !== revision ||
    preview.command.navigationRevision !== navigationRevision)

  useEffect(() => {
    function scroll() {
      if (location.hash === '#sync/navigation') panel.current?.scrollIntoView({ block: 'start' })
    }
    scroll()
    window.addEventListener('hashchange', scroll)
    return () => window.removeEventListener('hashchange', scroll)
  }, [])

  function reset() {
    showPreview(undefined)
    setError('')
  }
  async function transfer(confirm: boolean) {
    if (disabled || navigationRevision === undefined || (confirm && (!preview?.report.token || stale))) return
    setRunning(true)
    setError('')
    try {
      const command: NavigationTransfer = confirm && preview
        ? { ...preview.command, token: preview.report.token, confirmed: true }
        : { action: 'navigationTransfer', mode, revision, navigationRevision, spaceId, screenshots }
      if (mode === 'import' && !confirm) command.archive = await readArchive(file.current?.files?.[0] ?? null)
      const result = await client.navigationTransfer(command)
      if (mode === 'export' && result.archive) {
        download(spaceId, result.archive)
        notify(t("导航资料已导出"))
      } else if (!confirm) {
        showPreview({ command, report: result, target })
      } else {
        reset()
        if (file.current) file.current.value = ''
        includeScreenshots(false)
        notify(t("导航资料已更新"))
        await refresh(true)
      }
    } catch (err) {
      showPreview(undefined)
      setError(messageOf(err))
      if (confirm) await refresh(true)
    } finally {
      setRunning(false)
    }
  }

  return <section ref={panel} className="panel navigation-transfer" id="navigation">
    <h2><Icon name="compass"/>{t("导航资料")}</h2>
    <p>{t("按空间单独备份描述、常用排序和自选图片。仅手动同步，不包含自动图标缓存。")}</p>
    <div className="transfer-options">
      <label>{t("空间")}
        <select name="navSpace" disabled={running} value={space ? spaceId : ''} onChange={e => {
          reset()
          selectSpace(e.target.value)
          includeScreenshots(false)
          if (file.current) file.current.value = ''
        }}>
          {!space && <option value="" disabled>{t("请选择有效的目标空间。")}</option>}
          {index.visible.map(s => <option key={s.id} value={s.id}>{spaceLabel(s)}</option>)}
        </select>
      </label>
      <label>{t("传输方式")}
        <select name="navMode" disabled={running} value={mode} onChange={e => {
          reset()
          selectMode(e.target.value as Mode)
          includeScreenshots(false)
        }}>
          {Object.entries(modes).map(([key, text]) => <option key={key} value={key}>{text}</option>)}
        </select>
      </label>
    </div>
    {mode === 'import' && <input type="file" aria-label={t("导航资料文件")} ref={file}
      disabled={running} accept=".json,application/json" onChange={reset} />}
    <label className="private-option">
      <input name="screenshots" type="checkbox" checked={screenshots} disabled={running}
        onChange={e => { reset(); includeScreenshots(e.target.checked) }}/>
      {t("包含截图")}
    </label>
    {screenshots && <p className="failure">{t("截图可能包含私人信息，请确认传输范围。")}</p>}
    {remote && <div className="sync-scope">
      {target && <><strong>{t("导航资料文件")} · {defaultSync.kind === 's3' ? 'S3' : 'WebDAV'}</strong>
        <span data-nav-target>{target}</span>
        <p>{t("导航资料单独存放，此操作不会改动默认书签库。")}</p>
      </>}
      {!eligible && <p>{t("远端操作需要空间跟随默认存储、已完成同步且没有冲突。请先恢复同步并检查状态。")}</p>}
    </div>}
    {report && <div className="move-summary" role="status">
      <strong>{modes[mode]} · {spaceLabel(space)}</strong>
      <span>{t("卡片")} {report.cards} · {t("常用")} {report.pins} · {t("图片")} {report.images}</span>
      <span>{t("已跳过")} {report.skipped} · {t("冲突")} {report.conflicts} · {t("将移除")} {report.removed}</span>
      <p>{mode === 'upload' ? t("以本机资料替换所选空间的远端展示资料。") :
        t("以来源资料替换匹配的本机展示资料。")}{t("未匹配的书签不会删除。")}</p>
      {mode === 'upload' && !screenshots && report.skipped > 0 &&
        <p>{t("书签改址后，若远端仍保留旧截图，需勾选「包含截图」才能替换该条资料。")}</p>}
      {stale && <p className="failure">{t("数据已变化，请刷新后重试")}</p>}
    </div>}
    {error && <p className="failure" role="alert">{error}</p>}
    <div className="inline">
      {report && <Button disabled={running} onClick={reset}>{t("取消")}</Button>}
      <Button className="primary" data-act="navigation-transfer" disabled={disabled}
        onClick={() => transfer(!!report && !stale)}>
        {running ? t("处理中…") : mode === 'export' ? modes.export :
          report && !stale ? t("确认替换") : t("预览变更")}
      </Button>
    </div>
  </section>
}
