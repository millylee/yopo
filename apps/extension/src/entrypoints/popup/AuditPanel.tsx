import { useState } from 'react'
import { browser } from 'wxt/browser'
import type { Status } from '@yopo/protocol'
import { Button } from '@yopo/ui'
import { currentLocale, t } from '../../i18n'
import { spaceLabel } from '../../presentation'
import type { AuditRow, SyncAudit } from '../../adapters/syncAudit'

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

export function AuditPanel({ state }: { state: Status }) {
  const [audit, setAudit] = useState<SyncAudit>()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const active = state.spaces?.find(s => s.id === state.active)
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
  return <div className="audit">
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
        '仅核对当前空间和公共空间的书签，排除固定项和本机存档。按绑定 ID 比较标题、网址和目录。远端采用本机记录的最近确认快照，未联网查询。',
        '僅核對目前空間和公共空間的書籤，排除固定項和本機封存。依綁定 ID 比較標題、網址和資料夾。遠端採用本機記錄的最近確認快照，未連線查詢。',
        'Only active and shared bookmarks are counted. Private pins and archives are excluded. Bound IDs match titles, URLs and folders. Remote counts use the last confirmed local snapshot, without a network request.'
      )}</p>
      {audit.unavailable && <p className="audit-warning">{audit.unavailable === 'offline'
        ? t('账户书签离线，浏览器数量无法完整核对。', '帳戶書籤離線，無法完整核對瀏覽器數量。', 'Account bookmarks are offline. Browser counts are unavailable.')
        : audit.unavailable === 'busy'
          ? t('有未完成的任务，浏览器数量待核对。', '有未完成的工作，瀏覽器數量待核對。', 'Finish pending tasks to compare the browser.')
          : t('书签来源无法确认，浏览器数量待核对。', '無法確認書籤來源，瀏覽器數量待核對。', 'Verify the bookmark source to compare the browser.')}</p>}
      <Scope title={active ? spaceLabel(active) : t('当前空间', '目前空間', 'Active space')} row={audit.personal}/>
      {audit.shared
        ? <Scope title={t('公共空间', '公共空間', 'Shared')} row={audit.shared}/>
        : <p>{t('公共空间不可用。', '公共空間無法使用。', 'Shared space unavailable.')}</p>}
    </div>}
  </div>
}
