import type { ProviderCheckpoint, Status } from '@yopo/protocol'
import { currentLocale, t } from '../../i18n'
import { syncPhase } from '../../adapters/syncHealth'
import { AuditPanel } from './AuditPanel'

function time(at: number) {
  const date = new Date(at)
  const today = date.toDateString() === new Date().toDateString()
  return date.toLocaleString(currentLocale(), {
    ...(!today && { month: 'short', day: 'numeric' }),
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  })
}

function providerLabel(provider?: ProviderCheckpoint) {
  if (!provider) return t('远端状态未知', '遠端狀態未知', 'Remote status unknown')
  if (provider.kind === 'local') return t('仅保存在本机', '僅儲存於本機', 'Local only')
  const prefix = provider.kind === 's3' ? 'S3 · ' : 'WebDAV · '
  switch (provider.status) {
    case 'synced': return prefix + t('上次同步 ', '上次同步 ', 'Last synced ') + time(provider.lastSync!)
    case 'paused': return prefix + t('已暂停', '已暫停', 'Paused')
    case 'pending': return prefix + t('等待同步', '等待同步', 'Pending')
    case 'conflict': return prefix + t('请在导航页核对冲突', '請在導覽頁核對衝突', 'Review conflicts in the dashboard')
    case 'error': return prefix + t('请在导航页检查同步设置', '請在導覽頁檢查同步設定', 'Check sync settings in the dashboard')
  }
}

export function SyncHealth({ state }: { state: Status }) {
  const { pending, job, health, lastSync } = state
  const phase = syncPhase(state)
  const label = {
    review: t('等待核对书签', '等待核對書籤', 'Review bookmarks'),
    paused: t('已暂停，点「继续」核对改动', '已暫停，按「繼續」核對變更', 'Paused. Resume to check changes.'),
    failed: t('同步未完成', '同步未完成', 'Sync incomplete'),
    pending: t('等待回写', '等待回寫', 'Waiting to send'),
    collecting: t('正在核对新增和修改', '正在核對新增和修改', 'Checking edits'),
    checked: t('双向核对 ', '雙向核對 ', 'Last checked ') + (lastSync ? time(lastSync) : ''),
    waiting: t('等待本机服务', '等待本機服務', 'Waiting for Yopo'),
  }[phase]
  return <><div id="info" role="status" data-phase={phase}>
    <div className="sync-line">
      <span>{t('浏览器 ↔ 本机', '瀏覽器 ↔ 本機', 'Browser ↔ Desktop')}</span>
      <strong>{label}
        {pending > 0 && t(' · 待确认 ', ' · 待確認 ', ' · Pending ') + pending + t(' 批', ' 批', ' batches')}
        {job && t(' · 待恢复 ', ' · 待還原 ', ' · To recover ') + job.done + '/' + job.total}
      </strong>
    </div>
    {health?.lastWriteback && <div className="sync-line" id="writeback-time">
      <span>{t('上次回写', '上次回寫', 'Last write to desktop')}</span>
      <span>{time(health.lastWriteback)}</span>
    </div>}
    <div className="sync-line" id="provider-health" data-state={health?.provider?.status ?? 'unknown'}>
      <span>{t('当前空间', '目前空間', 'Active space')}</span>
      <span>{providerLabel(health?.provider)}</span>
    </div>
  </div>
    {state.active && <AuditPanel key={state.active} state={state} />}
  </>
}
