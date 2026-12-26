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
    parts.push(parent.item.title || '未命名')
  }
  return parts.reverse().join(' / ')
}

export function Preview({ plan, source, destination, roots, busy, onCancel, onConfirm }: PreviewProps) {
  const [checked, setChecked] = useState(false)
  const [firefoxConsent, setFirefoxConsent] = useState(false)
  const ref = useRef<HTMLDialogElement>(null)
  const firefox = import.meta.env.FIREFOX || roots.some(row => row.item.scope === 'firefox')
  const ready = checked && (!firefox || firefoxConsent) && !busy
  useLayoutEffect(() => {
    const modal = ref.current
    if (!modal) return
    modal.showModal()
    return () => modal.close()
  }, [])
  return (
    <dialog ref={ref} id="move-preview" aria-labelledby="preview-title" onCancel={e => {
      e.preventDefault()
      if (!busy) onCancel()
    }}>
      <h2 id="preview-title">核对移动内容</h2>
      <div className="move-path">
        <span>{source}</span><Icon name="arrow" /><strong>{destination}</strong>
      </div>
      <p>已选 {plan.roots} 项，含 {plan.bookmarks} 个书签、{plan.folders} 个文件夹。保留文件夹内部结构与顺序。</p>
      <ol>
        {roots.map(row => (
          <li key={row.item.id}>
            {row.parent && <small>{locationOf(row)} / </small>}
            {displayBookmarkUrl(row.item.title || row.item.url) || '未命名'}
            {row.item.type === 'folder' && <small> · 含 {row.end - row.index - 1} 个子项</small>}
            {row.item.url && row.item.title && <small className="preview-url">{displayBookmarkUrl(row.item.url)}</small>}
          </li>
        ))}
      </ol>
      {plan.reused > 0 && (
        <p>目标空间已有 {plan.reused} 个完全匹配的条目，将复用已有记录，避免重复。</p>
      )}
      <div className="warning">
        {plan.fromFixed > 0 && <p><strong>
          所选的 {plan.fromFixed} 个旧固定项及其子项将交给 Yopo 管理。
        </strong></p>}
        <p>若目标空间已启用同步，完整网址（包括其中的用户名和密码）可能上传到坚果云、其他 WebDAV 或 S3 存储。</p>
        {!firefox && <p>浏览器也可能将账户书签变动同步到其他设备。</p>}
      </div>
      {firefox && (
        <label className="consent">
          <input id="confirm-firefox" type="checkbox" checked={firefoxConsent} disabled={busy}
            onChange={e => setFirefoxConsent(e.currentTarget.checked)} />
          我已核对 Firefox Sync 设置，知悉更改可能同步到其他设备。
        </label>
      )}
      <label className="consent">
        <input id="confirm-move" type="checkbox" checked={checked} disabled={busy}
          onChange={e => setChecked(e.currentTarget.checked)} />
        我已核对所选内容和目标空间，同意移动及可能发生的同步。
      </label>
      <div className="actions">
        <Button id="cancel-move" disabled={busy} onClick={onCancel}>返回调整</Button>
        <Button className="primary" id="apply-move" disabled={!ready} onClick={() => {
          if (ready) onConfirm()
        }}>{busy ? '正在移动…' : '确认移动'}</Button>
      </div>
    </dialog>
  )
}
