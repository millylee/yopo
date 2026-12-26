import { spaceLabel } from '../../presentation'
import { useState } from 'react'
import type { PopupRequest, QuickOptions } from '@yopo/protocol'
import { Button, displayBookmarkUrl } from '@yopo/ui'
import { t } from '../../i18n'

export function Quick({
  options,
  title,
  url,
  send,
}: {
  options: QuickOptions
  title: string
  url: string
  send: (msg: PopupRequest) => void
}) {
  const [destination, setDestination] = useState(
    options.spaces.some((s) => s.id === options.active) ? options.active : '',
  )
  const [parent, setParent] = useState('')
  const [text, setText] = useState(url)
  const folders = options.folders.filter((f) => f.spaceId === destination)
  let valid = false
  try {
    valid = ['http:', 'https:'].includes(new URL(text.trim()).protocol)
  } catch {
    /* user may still be typing */
  }
  return (
    <form
      id="quick-form"
      onSubmit={(e) => {
        e.preventDefault()
        if (!valid || !destination) return
        const data = new FormData(e.currentTarget)
        send({
          cmd: 'quickSave',
          stamp: options.stamp,
          title: String(data.get('title') ?? ''),
          url: text.trim(),
          spaceId: destination,
          parentId: parent || null,
        })
      }}
    >
      <h1>{t('快捷收藏', '快速收藏', 'Quick save')}</h1>
      <label>
        {t('标题', '標題', 'Title')}
        <input
          name="title"
          defaultValue={displayBookmarkUrl(title)}
          maxLength={4096}
          placeholder={t('留空使用域名', '留空使用網域', 'Use the host if blank')}
        />
      </label>
      <label>
        {t('网址', '網址', 'URL')}
        <input
          name="url"
          type="url"
          value={text}
          maxLength={16384}
          onChange={(e) => setText(e.target.value)}
          autoComplete="off"
          spellCheck={false}
          required
          placeholder="https://"
        />
      </label>
      <label>
        {t('空间', '空間', 'Space')}
        <select
          id="quick-space"
          required
          value={destination}
          onChange={(e) => {
            setDestination(e.target.value)
            setParent('')
          }}
        >
          {!destination && <option value="">{t('选择空间', '選擇空間', 'Choose a space')}</option>}
          {options.spaces.map((s) => (
            <option key={s.id} value={s.id}>
              {s.icon} {spaceLabel(s)}
            </option>
          ))}
        </select>
      </label>
      <label>
        {t('文件夹', '資料夾', 'Folder')}
        <select id="quick-folder" value={parent} onChange={(e) => setParent(e.target.value)}>
          <option value="">{t('空间根目录', '空間根目錄', 'Space root')}</option>
          {folders.map((f) => (
            <option key={f.id} value={f.id}>
              {f.path.replace(/https?:\/\/\S+/gi, displayBookmarkUrl)}
            </option>
          ))}
        </select>
      </label>
      <p>
        {t(
          '保存完整网址，按目标空间设置同步。账户或浏览器同步也可能复制此项。',
          '儲存完整網址，依目標空間設定同步。帳戶或瀏覽器同步也可能複製此項。',
          'The full URL is saved. Space and browser sync settings apply.',
        )}
      </p>
      <div className="row actions">
        <Button type="button" onClick={() => send({ cmd: 'status' })}>
          {t('取消', '取消', 'Cancel')}
        </Button>
        <button type="submit" className="primary" id="quick-save" disabled={!valid || !destination}>
          {t('保存书签', '儲存書籤', 'Save bookmark')}
        </button>
      </div>
    </form>
  )
}
