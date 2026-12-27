import { t, spaceLabel } from './i18n.ts'
import { useMemo, useState } from 'react'
import type { NodeRecord, Space, WebCommand } from '@yopo/protocol'
import { Dialog, field } from './common'
import { apply, bookmarkURL, hasBookmarkUserInfo } from './library'
import { StorageEditor } from './Storage'
import { TransferEditor } from './Transfer'
import { CleanupEditor, ConflictEditor, RemoteCopyEditor, RestoreEditor } from './Recovery'
import { Appearance } from './Spaces'
import { CardEditor } from './CardEditor'
import { IconTools } from './NavSites'
import { useWorkspace, type Editor } from './workspace'

function SpaceEditor({ before }: { before?: Space }) {
  const { index, data, visit } = useWorkspace()
  const [generatedId] = useState(() => before?.id ?? crypto.randomUUID())
  const kind = data.defaultSync.kind

  function prepare(form: FormData) {
    const name = field(form, 'name')
    const custom = field(form, 'spaceId')
    const id = custom || generatedId
    if (!name) throw new Error(t("请输入空间名称。"))
    if (index.publicSpace && (id === index.publicSpace.id || name === index.publicSpace.name))
      throw new Error(t("公共空间是内置空间，请使用其他名称和 ID。"))
    if (!before && index.bySpace.has(id)) throw new Error(t("此 ID 已存在，请在同步设置中选择对应空间。"))
    const prefs = data.spacePrefsVersion === 1
    const style = prefs ? {color:field(form,'color'),icon:field(form,'icon')} : {}
    if (Array.from(style.icon || '').length > 16) throw new Error(t("图标最多 16 个字符。"))
    if (before && prefs) return {
      command: {action:'spacePrefs' as const,spaceId:id,revision:data.revision,name,...style},
      success:t("空间设置已保存"),
    }
    const command: WebCommand = { action: 'space', space: { id, name, ...style } }
    // A space recovered by ID must not join a different shared library on creation.
    if (!before && (custom || form.has('localOnly'))) command.localOnly = true
    const success = before ? t("空间已重命名") : custom ? t("已在本机创建，请单独配置存储。") : t("空间已创建")
    return { command, success, after: () => visit('space', id) }
  }
  return (
    <Dialog title={before ? data.spacePrefsVersion === 1 ? t("编辑空间") : t("重命名空间") : t("新建空间")} save={before ? t("保存") : t("创建空间")} prepare={prepare}>
      <label>{t("空间名称")}<input required name="name" maxLength={80} placeholder={t("例如 学习")} defaultValue={before?.name} /></label>
      {data.spacePrefsVersion === 1 && <Appearance space={before}/>}
      {before ? <small>{t("空间 ID")}　{before.id}</small> : (
        <>
          <div>
            <label className="private-option"><input type="checkbox" name="localOnly" />{t("仅在本机保存")}</label>
            <small>{kind === 'local' ? t("以后配置默认存储时，新空间也会加入同步。") :
              t("默认自动加入 ") + (kind === 'webdav' ? 'WebDAV' : 'S3') + t(" 同步。")}{t("勾选后始终排除在默认同步范围外。")}</small>
          </div>
          <details>
            <summary>{t("连接以前单独配置的空间")}</summary>
            <label>{t("空间 ID")}
              <input name="spaceId" pattern="[A-Za-z0-9_\-]{1,128}" maxLength={128} placeholder={t("留空自动生成")} />
            </label>
            <small>{t("默认存储中的空间会自动出现。若要恢复独立存储，请复制原空间 ID，先仅在本机创建，再单独配置存储。")}</small>
          </details>
        </>
      )}
    </Dialog>
  )
}

function NodeEditor({ editor }: { editor: Extract<Editor, { kind: 'node' }> }) {
  const { index, visit, route } = useWorkspace()
  const { before, type } = editor
  const folder = type === 'folder'
  const entity = folder ? t("文件夹") : t("书签")
  const title = (before ? t("编辑") : folder ? t("新建") : t("添加")) + entity
  const [id] = useState(() => before?.id ?? crypto.randomUUID())
  const [spaceId, setSpaceId] = useState(editor.spaceId)
  const [parent, setParent] = useState(editor.parentId ?? '')
  const [hasUserInfo, setHasUserInfo] = useState(() => hasBookmarkUserInfo(before?.url ?? ''))
  const folders = useMemo(() => index.folders(spaceId, before?.id), [index, spaceId, before?.id])

  function prepare(form: FormData) {
    const parentId = parent || null
    const text = field(form, 'url')
    const parsed = folder ? null : bookmarkURL(text)
    const name = field(form, 'title') || parsed?.hostname
    if (!name) throw new Error(t("请输入文件夹名称。"))
    const peers = index.branch(spaceId, parentId)
    const sort = before?.parentId === parentId ? before.sort : (peers.at(-1)?.sort ?? 0) + 1
    const after: NodeRecord = {
      id, spaceId, parentId, type, sort, title: name, deletedAt: null,
      url: text === before?.url ? text : parsed?.href ?? '',
    }
    return {
      command: apply([{ before: before ?? null, after }]),
      success: entity + (before ? t("已更新") : t("已添加")),
      after: () => { if (!before) visit(route.page === 'nav' ? 'nav' : 'space', spaceId, parentId) },
    }
  }

  return (
    <Dialog title={title} save={before ? t("保存") : title} prepare={prepare}>
      {!folder && <label>{t("网址")}
        <input name="url" inputMode="url" spellCheck={false} placeholder="https://example.com" defaultValue={before?.url}
          onChange={event => setHasUserInfo(hasBookmarkUserInfo(event.currentTarget.value))}
          maxLength={16384} required />
        {hasUserInfo && <small>{t("网址中的登录信息会随书签一起保存。开启同步后，远端也会保留完整网址。")}</small>}
      </label>}
      <label>{folder ? t("文件夹名称") : t("标题")}
        <input name="title" required={folder} maxLength={4096} defaultValue={before?.title}
          placeholder={folder ? t("例如 开发工具") : t("留空使用域名")} />
      </label>
      {before ? <p className="hint">{t("所属空间")}　{spaceLabel(index.bySpace.get(spaceId))}</p> : (
        <label>{t("空间")}
          <select name="spaceId" id="target-space" value={spaceId} onChange={e => {
            setSpaceId(e.target.value)
            setParent('')
          }}>
            {index.visible.map(s => <option value={s.id} key={s.id}>{spaceLabel(s)}</option>)}
          </select>
        </label>
      )}
      <label>{t("放入")}
        <select id="target-folder" name="parentId" value={parent} onChange={e => setParent(e.target.value)}>
          <option value="">{t("空间根目录")}</option>
          {folders.map(f => <option key={f.id} value={f.id}>{f.label}</option>)}
        </select>
      </label>
    </Dialog>
  )
}

export function Editors({ editor }: { editor: Editor }) {
  switch (editor.kind) {
    case 'icons': return <IconTools meta={editor.meta} />
    case 'card': return <CardEditor editor={editor} />
    case 'space': return <SpaceEditor before={editor.before} />
    case 'node': return <NodeEditor editor={editor} />
    case 'storage': return <StorageEditor space={editor.space} />
    case 'transfer': return <TransferEditor ids={editor.ids} />
    case 'restore': return <RestoreEditor snapshot={editor.snapshot} />
    case 'cleanup': return <CleanupEditor initial={editor.days} />
    case 'conflict': return <ConflictEditor space={editor.space} />
    case 'remoteCopy': return <RemoteCopyEditor space={editor.space} />
    case 'confirm': return (
      <Dialog title={editor.title} save={editor.submit} destructive
        prepare={() => ({ command: editor.command, success: editor.success })}>
        <p>{editor.message}</p>
      </Dialog>
    )
  }
}
