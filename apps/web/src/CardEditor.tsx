import { useRef, useState } from 'react'
import { Button, Icon } from '@yopo/ui'
import type { NavigationSave, NavImageRequest } from '@yopo/protocol'
import { Dialog } from './common'
import { spaceLabel, t } from './i18n'
import { redacted } from './library'
import { LocalImage, thumbnail } from './navImages'
import { PagePreview } from './NavSites'
import { rankAt } from './navigationPlan'
import { messageOf } from './useLibrary'
import { useWorkspace, type Editor } from './workspace'

type ImageKind = NavImageRequest['kind']
type ImageDraft = Partial<Record<ImageKind, string | null>>

export function CardEditor({ editor }: { editor: Extract<Editor, { kind: 'card' }> }) {
  const { index } = useWorkspace()
  const { row, pins, spaceId, revision, navigationRevision } = editor
  const { node, group, pin, item } = row
  const [starred, setStarred] = useState(!!pin)
  const [description, setDescription] = useState(item.description ?? '')
  const [preview, setPreview] = useState(item.preview !== false)
  const initial = pin ? pins.findIndex(p => p.id === node.id) : pins.length
  const [position, setPosition] = useState(initial)
  const [images, setImages] = useState<ImageDraft>({})
  const [working, setWorking] = useState(false)
  const [error, setError] = useState('')
  const last = pins.length - Number(!!pin)

  async function load(file: File, kind: ImageKind) {
    if (working) return
    setWorking(true)
    setError('')
    try {
      const data = await thumbnail(file, kind)
      setImages(old => ({ ...old, [kind]: data }))
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setWorking(false)
    }
  }

  const changes: Partial<NavigationSave> = { ...images }
  if (description.trim() !== (item.description ?? '')) changes.description = description.trim()
  if (preview !== (item.preview !== false)) changes.preview = preview
  if (starred !== !!pin || (starred && position !== initial)) {
    changes.pin = { spaceId, rank: starred ? rankAt(pins, node.id, position) : null }
  }
  function prepare() {
    const command: NavigationSave = { action: 'navigationSave', id: node.id, revision, navigationRevision, ...changes }
    return { command, success: t("卡片已保存") }
  }

  return <Dialog title={t("自定义卡片")} save={t("保存")} prepare={prepare} disabled={working || !Object.keys(changes).length}>
    <div className="card-details">
      <strong>{redacted(node.title || node.url)}</strong>
      <small>{redacted(node.url)}</small>
      <small>{group.path}</small>
    </div>
    <label>{t("自定义描述")}
      <textarea name="description" maxLength={240} rows={2} value={description} onChange={e => setDescription(e.target.value)}
        placeholder={t("为这个站点写一句备注")} />
    </label>
    <div className="row nav-pin">
      <label className="private-option">
        <input name="pin" type="checkbox" checked={starred} onChange={e => setStarred(e.target.checked)}/>
        {t("加入常用")} · {spaceLabel(index.bySpace.get(spaceId))}
      </label>
      {starred && last > 0 && <div className="inline">
        <Button onClick={() => setPosition(0)} disabled={!position}>{t("置顶")}</Button>
        <Button aria-label={t("上移")} onClick={() => setPosition(position - 1)} disabled={!position}><Icon name="up" /></Button>
        <span>{position + 1} / {last + 1}</span>
        <Button aria-label={t("下移")} onClick={() => setPosition(position + 1)} disabled={position === last}><Icon name="down" /></Button>
      </div>}
    </div>
    <div className="nav-images">
      {(['icon', 'cover'] as const).map(kind => <ImageField key={kind} kind={kind} id={node.id}
        disabled={working} version={item[kind]} draft={images[kind]}
        clear={() => setImages(old => {
          const next = { ...old }
          if (item[kind]) next[kind] = null
          else delete next[kind]
          return next
        })} load={file => load(file, kind)} />)}
      <small>{t("点击上传，或选中图框后粘贴图片。")}</small>
      {error && <small role="alert">{error}</small>}
    </div>
    <label className="private-option">
      <input type="checkbox" name="preview" checked={preview} onChange={e => setPreview(e.target.checked)}/>
      {t("在混合视图中显示封面")}
    </label>
    <PagePreview node={node} revision={revision} useDescription={setDescription}
      useCover={cover => setImages(old => ({ ...old, cover }))}/>
    <small>{t("默认保存在本机，其他浏览器打开同一导航页也能看到。常用排序不影响浏览器书签栏。")}</small>
  </Dialog>
}

function ImageField({ id, kind, version, draft, disabled, clear, load }: {
  id: string; kind: ImageKind; version?: string; draft?: string | null; disabled: boolean
  clear(): void; load(file: File): void
}) {
  const input = useRef<HTMLInputElement>(null)
  const name = kind === 'icon' ? t("图标") : t("封面")
  return <div className="nav-upload">
    <input ref={input} hidden type="file" name={kind} accept="image/png,image/jpeg,image/webp"
      onChange={e => {
        const file = e.target.files?.[0]
        if (file) load(file)
        e.target.value = ''
      }}/>
    <Button disabled={disabled} aria-label={name} onClick={() => input.current?.click()}
      onPaste={e => {
        const file = e.clipboardData.files[0]
        if (file) { e.preventDefault(); load(file) }
      }}>
      <LocalImage id={id} kind={kind} version={draft === undefined ? version : undefined}>
        {draft ? <img alt="" src={draft} /> : <Icon name="plus" />}
      </LocalImage>
      {name}
    </Button>
    {(draft === undefined ? version : draft) && <Button className="link" disabled={disabled}
      aria-label={t("清除") + ' ' + name} onClick={clear}>{t("清除")}</Button>}
  </div>
}
