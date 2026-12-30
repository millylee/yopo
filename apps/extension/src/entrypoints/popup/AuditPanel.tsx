import { useLayoutEffect, useRef, useState } from 'react'
import { browser } from 'wxt/browser'
import type { Status } from '@yopo/protocol'
import { Button } from '@yopo/ui'
import { currentLocale, t } from '../../i18n'
import { spaceLabel } from '../../presentation'
import type { AuditRow, LiveComparison, SyncAudit } from '../../adapters/syncAudit'

function time(at: number) {
  return new Date(at).toLocaleString(currentLocale(), { dateStyle: 'short', timeStyle: 'medium' })
}

function Scope({ title, row }: { title: string; row: AuditRow }) {
  const { browser: bar, remote: { kind, diff } } = row
  const browserName = t('浏览器', '瀏覽器', 'Browser')
  const desktop = t('本机', '本機', 'Desktop')
  const snapshot = t('远端快照', '遠端快照', 'Remote snapshot')
  const changes = t('差异', '差異', 'Changed')
  const only = t('仅', '僅', 'Only on ')
  const provider = kind === 's3' ? 'S3' : 'WebDAV'
  return <div className="audit-scope">
    <b>{title}</b>
    <dl>
      <div><dt>{browserName}</dt><dd>{bar?.count ?? '—'}</dd></div>
      <div><dt>{desktop}</dt><dd>{row.local}</dd></div>
      <div><dt>{snapshot}</dt><dd>{diff?.count ?? '—'}</dd></div>
    </dl>
    {bar && <p data-audit="browser">
      {only}{browserName} {bar.browserOnly} · {only}{desktop} {bar.localOnly} · {changes} {bar.changed}
    </p>}
    <p data-audit="remote">{diff ? <>
      {provider} · {time(diff.at)}<br/>
      {only}{desktop} {diff.localOnly} · {only}{t('快照', '快照', 'snapshot')} {diff.remoteOnly} · {changes} {diff.changed}
    </> : kind === 'local'
      ? t('仅保存在本机，未连接远端。', '僅儲存於本機，未連接遠端。', 'Local only. No remote configured.')
      : kind === 'unknown'
        ? t('无法读取远端快照。', '無法讀取遠端快照。', 'Remote snapshot unavailable.')
        : provider + t(' 暂无已确认的快照。', ' 尚無已確認的快照。', ' has no confirmed snapshot yet.')}</p>
  </div>
}

function LiveAudit({ audit, name }: { audit: SyncAudit; name: string }) {
  const [result, setResult] = useState<LiveComparison>()
  const [busy, setBusy] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (result) box.current?.scrollIntoView({ block: 'nearest' })
  }, [result])
  const requested = audit.personal.remote.kind !== 'local' || (audit.shared && audit.shared.remote.kind !== 'local')
  if (!requested) return null
  if (audit.cloudPaused) return <p>{t(
    '云端同步已暂停。恢复后请重新核对数量。',
    '雲端同步已暫停。繼續後請重新核對數量。',
    'Cloud sync is paused. Resume it and compare counts again.'
  )}</p>
  if (!audit.ticket) return <p>{t('此服务无法联网核对。', '此服務無法連線核對。', 'Live comparison is unavailable.')}</p>

  async function load() {
    setBusy(true)
    try {
      const reply = await browser.runtime.sendMessage({
        cmd: 'syncAuditLive', ticket: audit.ticket, confirmed: true,
      }) as { result?: LiveComparison }
      setResult(reply?.result ?? { error: 'retry' })
    } catch {
      setResult({ error: 'retry' })
    } finally {
      setBusy(false)
    }
  }
  function liveRow(title: string, row: AuditRow, diff?: LiveComparison['personal']) {
    if (row.remote.kind === 'local') return null
    return <div className="audit-scope" data-audit="live">
      <b>{title} · {t('远端实时数量', '遠端即時數量', 'Live remote')} {diff?.count ?? '—'}</b>
      {diff ? <>
        <p>{t('读取时间 ', '讀取時間 ', 'Fetched ')}{time(diff.at)}</p>
        <p>{t('仅本机', '僅本機', 'Only on desktop')} {diff.localOnly} · {t('仅远端', '僅遠端', 'Only on remote')} {diff.remoteOnly} · {t('差异', '差異', 'Changed')} {diff.changed}</p>
      </> : <p className="audit-warning">{t(
        '未能确认此空间的远端数量。上方快照只反映上次同步。',
        '無法確認此空間的遠端數量。上方快照僅反映上次同步。',
        'Remote count unknown. The snapshot above reflects the last sync only.'
      )}</p>}
    </div>
  }
  return <div ref={box} id="live-comparison">
    {!result && <>
      <p>{t(
        '点击后将读取当前空间和公共空间已配置的 WebDAV 或 S3 文件，不上传书签或改变同步记录。',
        '按下後會讀取目前空間與公共空間已設定的 WebDAV 或 S3 檔案，不會上傳書籤或變更同步記錄。',
        'Read the configured WebDAV or S3 files for active and shared bookmarks. No uploads or sync changes.'
      )}</p>
      <Button id="sync-audit-live" disabled={busy} onClick={load}>
        {busy ? t('正在读取远端…', '正在讀取遠端…', 'Reading remote…') : t('联网核对远端', '連線核對遠端', 'Compare live remote')}
      </Button>
    </>}
    {result && (result.error ? <p className="audit-warning">{{
      busy: t('同步正在进行，稍后请重新核对。', '正在同步，稍後請重新核對。', 'Sync is running. Compare again later.'),
      cooldown: t('核对过于频繁，请等待 15 秒再重新核对。', '核對過於頻繁，請等候 15 秒後重新核對。', 'Wait 15 seconds before comparing again.'),
      paused: t('云端同步已暂停，未读取远端。', '雲端同步已暫停，未讀取遠端。', 'Cloud sync paused. Nothing fetched.'),
      retry: t('未能确认远端状态。请重新核对书签数量。', '無法確認遠端狀態。請重新核對書籤數量。', 'Remote status unknown. Compare bookmark counts again.'),
    }[result.error]}</p> : <>
      {liveRow(name, audit.personal, result.personal)}
      {audit.shared && liveRow(t('公共空间', '公共空間', 'Shared'), audit.shared, result.shared)}
    </>)}
  </div>
}

export function AuditPanel({ state }: { state: Status }) {
  const [audit, setAudit] = useState<SyncAudit>()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const active = state.spaces?.find(s => s.id === state.active)
  const name = active ? spaceLabel(active) : t('当前空间', '目前空間', 'Active space')
  const panel = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (audit || failed) panel.current?.scrollIntoView({ block: 'start' })
  }, [audit, failed])
  async function compare() {
    setBusy(true)
    setFailed(false)
    setAudit(undefined)
    try {
      const reply = await browser.runtime.sendMessage({ cmd: 'syncAudit' }) as { result?: SyncAudit }
      if (!reply?.result || reply.result.active !== state.active) throw new Error()
      setAudit(reply.result)
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  return <div className="audit" ref={panel} data-expanded={!!audit || failed}>
    <Button id="sync-audit" className="text" disabled={busy} onClick={compare}>
      {busy ? t('核对中…', '核對中…', 'Comparing…') : t('核对书签数量', '核對書籤數量', 'Compare bookmark counts')}
    </Button>
    {(failed || audit) && <Button className="text" onClick={() => { setAudit(undefined); setFailed(false) }}>
      {t('收起', '收合', 'Hide')}
    </Button>}
    {failed && <p role="alert">{t(
      '核对未完成。请确认本机服务正在运行、版本支持核对，并在书签停止变化后重试。',
      '核對未完成。請確認本機服務正在執行、版本支援核對，並在書籤停止變更後重試。',
      'Check that the desktop app is running and up to date. Retry once bookmarks stop changing.'
    )}</p>}
    {audit && <div id="audit-result" role="status">
      <p>{t('核对时间 ', '核對時間 ', 'Compared ')}{time(audit.checkedAt)}
        {audit.paused && t(' · 扩展已暂停', ' · 擴充功能已暫停', ' · Extension paused')}</p>
      <p>{t(
        '仅核对当前空间和公共空间的书签，排除固定项和本机存档。按绑定 ID 比较标题、网址和目录。以下快照取自最近确认的同步记录，未联网查询。',
        '僅核對目前空間和公共空間的書籤，排除固定項和本機封存。依綁定 ID 比較標題、網址和資料夾。以下快照取自最近確認的同步記錄，未連線查詢。',
        'Only active and shared bookmarks are counted. Private pins and archives are excluded. Bound IDs match titles, URLs and folders. Snapshots below use the last confirmed sync without a network request.'
      )}</p>
      {audit.unavailable && <p className="audit-warning">{audit.unavailable === 'offline'
        ? t('账户书签离线，浏览器数量无法完整核对。', '帳戶書籤離線，無法完整核對瀏覽器數量。', 'Account bookmarks are offline. Browser counts are unavailable.')
        : audit.unavailable === 'busy'
          ? t('有未完成的任务，浏览器数量待核对。', '有未完成的工作，瀏覽器數量待核對。', 'Finish pending tasks to compare the browser.')
          : t('书签来源无法确认，浏览器数量待核对。', '無法確認書籤來源，瀏覽器數量待核對。', 'Verify the bookmark source to compare the browser.')}</p>}
      <Scope title={name} row={audit.personal}/>
      {audit.shared
        ? <Scope title={t('公共空间', '公共空間', 'Shared')} row={audit.shared}/>
        : <p>{t('公共空间不可用。', '公共空間無法使用。', 'Shared space unavailable.')}</p>}
      <LiveAudit audit={audit} name={name}/>
    </div>}
  </div>
}
