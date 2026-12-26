import { t } from '../../i18n'
import { useLayoutEffect, useRef, useState } from 'react'
import { Button, Icon, displayBookmarkUrl } from '@yopo/ui'
import type { MovePreview } from '@yopo/protocol'
import type { Row } from './tree'

interface PreviewProps {
  plan: MovePreview
  source: string
  destination: string
  roots: Row[]
  busy: boolean
  onCancel(): void
  onConfirm(): void
}

function locationOf(row: Row) {
  const parts: string[] = []
  for (let parent = row.parent; parent; parent = parent.parent) {
    parts.push(parent.item.title || t('未命名', '未命名', 'Untitled'))
  }
  return parts.reverse().join(' / ')
}

export function Preview({ plan, source, destination, roots, busy, onCancel, onConfirm }: PreviewProps) {
  const [checked, setChecked] = useState(false)
  const [firefoxConsent, setFirefoxConsent] = useState(false)
  const ref = useRef<HTMLDialogElement>(null)
  const firefox = import.meta.env.FIREFOX || roots.some((row) => row.item.scope === 'firefox')
  const ready = checked && (!firefox || firefoxConsent) && !busy
  useLayoutEffect(() => {
    const modal = ref.current
    if (!modal) return
    modal.showModal()
    return () => modal.close()
  }, [])
  return (
    <dialog
      ref={ref}
      id="move-preview"
      aria-labelledby="preview-title"
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) onCancel()
      }}
    >
      <h2 id="preview-title">{t('核对移动内容', '核對移動內容', 'Review this move')}</h2>
      <div className="move-path">
        <span>{source}</span>
        <Icon name="arrow" />
        <strong>{destination}</strong>
      </div>
      <p>
        {t('已选 ', '已選擇 ', 'Selected ')}
        {plan.roots} {t('项，含 ', '項，含 ', plan.roots === 1 ? 'item, including ' : 'items, including ')}
        {plan.bookmarks} {t('个书签、', '個書籤、', plan.bookmarks === 1 ? 'bookmark and ' : 'bookmarks and ')}
        {plan.folders}{' '}
        {t(
          '个文件夹。保留文件夹内部结构与顺序。',
          '個資料夾。保留資料夾內的結構與順序。',
          (plan.folders === 1 ? 'folder' : 'folders') + '. Folder hierarchy and order are preserved.',
        )}
      </p>
      <ol>
        {roots.map((row) => (
          <li key={row.item.id}>
            {row.parent && <small>{locationOf(row)} / </small>}
            {displayBookmarkUrl(row.item.title || row.item.url) || t('未命名', '未命名', 'Untitled')}
            {row.item.type === 'folder' && (
              <small>
                {' '}
                {t('· 含 ', '· 含 ', '· Includes ')}
                {row.end - row.index - 1} {t('个子项', '個子項目', row.end - row.index === 2 ? 'descendant' : 'descendants')}
              </small>
            )}
            {row.item.url && row.item.title && (
              <small className="preview-url">{displayBookmarkUrl(row.item.url)}</small>
            )}
          </li>
        ))}
      </ol>
      {plan.reused > 0 && (
        <p>
          {t('目标空间已有 ', '目標空間已有 ', 'Destination already has ')}
          {plan.reused}{' '}
          {t(
            '个完全匹配的条目，将复用已有记录，避免重复。',
            '個完全相符的項目，會沿用現有紀錄以避免重複。',
            'exact matches. Yopo will reuse them to avoid duplicates.',
          )}
        </p>
      )}
      <div className="warning">
        {plan.fromFixed > 0 && (
          <p>
            <strong>
              {t('所选的 ', '所選的 ', 'Yopo will manage ')}
              {plan.fromFixed}{' '}
              {t(
                '个旧固定项及其子项将交给 Yopo 管理。',
                '個舊固定項目及其子項目會由 Yopo 管理。',
                'selected private pins and their descendants.',
              )}
            </strong>
          </p>
        )}
        <p>
          {t(
            '若目标空间已启用同步，完整网址（包括其中的用户名和密码）可能上传到坚果云、其他 WebDAV 或 S3 存储。',
            '若目標空間已啟用同步，完整網址（包括其中的使用者名稱和密碼）可能上傳至堅果雲、其他 WebDAV 或 S3 儲存空間。',
            'When sync is enabled, full URLs including usernames and passwords may be uploaded to Nutstore, another WebDAV server or S3.',
          )}
        </p>
        {!firefox && (
          <p>
            {t(
              '浏览器也可能将账户书签变动同步到其他设备。',
              '瀏覽器也可能將帳戶書籤變動同步至其他裝置。',
              'Your browser may sync these changes to other devices.',
            )}
          </p>
        )}
      </div>
      {firefox && (
        <label className="consent">
          <input
            id="confirm-firefox"
            type="checkbox"
            checked={firefoxConsent}
            disabled={busy}
            onChange={(e) => setFirefoxConsent(e.currentTarget.checked)}
          />
          {t(
            '我已核对 Firefox Sync 设置，知悉更改可能同步到其他设备。',
            '我已核對 Firefox Sync 設定，瞭解變更可能同步至其他裝置。',
            'I checked Firefox Sync and understand that changes may sync to other devices.',
          )}
        </label>
      )}
      <label className="consent">
        <input
          id="confirm-move"
          type="checkbox"
          checked={checked}
          disabled={busy}
          onChange={(e) => setChecked(e.currentTarget.checked)}
        />
        {t(
          '我已核对所选内容和目标空间，同意移动及可能发生的同步。',
          '我已核對所選內容和目標空間，同意移動及可能發生的同步。',
          'I verified the selection and destination and agree to move and sync these items.',
        )}
      </label>
      <div className="actions">
        <Button id="cancel-move" disabled={busy} onClick={onCancel}>
          {t('返回调整', '返回調整', 'Back')}
        </Button>
        <Button
          className="primary"
          id="apply-move"
          disabled={!ready}
          onClick={() => {
            if (ready) onConfirm()
          }}
        >
          {busy ? t('正在移动…', '正在移動…', 'Moving…') : t('确认移动', '確認移動', 'Confirm move')}
        </Button>
      </div>
    </dialog>
  )
}
