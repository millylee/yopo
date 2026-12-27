import { t, spaceLabel } from './i18n.ts'
import { Fragment, useEffect, useMemo, useState } from 'react'
import { Button, displayBookmarkUrl, Icon } from '@yopo/ui'
import { batchRows, changeSelection, matchingRows, movePreview, selection, type BatchRow } from './batch'
import { Dialog, Heading, More } from './common'
import { hasBookmarkUserInfo } from './library'
import { messageOf } from './useLibrary'
import { useWorkspace } from './workspace'

const none = new Set<string>()

export function BatchBookmarks({ cancel }: { cancel(): void }) {
  const { data, index, route, query, limit, edit, setQuery, connectionError, busy } = useWorkspace()
  const { revision } = data
  const [picked, setPicked] = useState({ revision, ids: none })
  const stale = picked.revision !== revision && picked.ids.size > 0
  const rows = useMemo(() => batchRows(index, route), [index, route])
  const matches = useMemo(() => matchingRows(rows, query), [rows, query])
  const current = useMemo(() => selection(rows, stale ? none : picked.ids), [rows, picked, stale])
  const { roots, included, partial } = current
  const hidden = included.size - matches.filter(row => included.has(row.node.id)).length
  const fullySelected = new Set(matches.map(row => row.space.id))
  for (const { space, node } of matches) {
    if (!included.has(node.id)) fullySelected.delete(space.id)
  }
  const search = !!query.trim()
  const context = route.folder?.title || spaceLabel(route.space) || t("全部收藏")

  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !event.isComposing && !(event.target instanceof HTMLInputElement) &&
        !document.querySelector('dialog[open]')) cancel()
    }
    document.addEventListener('keydown', keydown)
    return () => document.removeEventListener('keydown', keydown)
  }, [cancel])

  function pick(targets: BatchRow[], action: 'select' | 'invert' | 'toggle') {
    setPicked({ revision, ids: changeSelection(current, targets, action) })
  }

  return <>
    <Heading title={t("批量管理")} count={context}>
      {search && <Button data-act="clear" onClick={() => setQuery('')}><Icon name="close" />{t("清空搜索")}</Button>}
      <Button data-act="cancel-bulk" onClick={cancel}>{t("退出管理")}</Button>
    </Heading>
    <p className="hint batch-hint">
      {route.space && !route.folder && route.space.id !== index.publicSpace?.id && t("这里只列出本空间的收藏。")}
      {t("选择文件夹会包含所有子项。搜索会保留已有选择。")}
    </p>
    <div className="batch-tools row">
      <div className="inline">
        <Button data-act="select-all" disabled={!matches.length} onClick={() => pick(matches, 'select')}>
          {t("全选")}{search ? t("结果") : ''} · {matches.length}
        </Button>
        <Button data-act="invert" disabled={!matches.length} onClick={() => pick(matches, 'invert')}>{t("反选")}</Button>
        <Button data-act="clear-selection" disabled={!roots.size} className="link"
          onClick={() => setPicked({ revision, ids: none })}>{t("清空选择")}</Button>
      </div>
      <div className="inline">
        <span className="batch-count" role="status">
          {t("已选")} {included.size} {t("项")}{hidden > 0 && <small> {t("· 含筛选外")} {hidden} {t("项")}</small>}
        </span>
        <Button className="primary" data-act="bulk-move"
          disabled={!roots.size || busy || !!connectionError}
          onClick={() => edit({ kind: 'transfer', ids: [...roots] })}>
          {t("移动到空间")}<Icon name="arrow" />
        </Button>
      </div>
    </div>
    {stale && <p className="public-note" role="alert">{t("书签库已经更新，请重新选择要移动的条目。")}</p>}
    {!matches.length && <p className="empty">{t("没有匹配的条目")}</p>}
    <div className="batch-list">
      {matches.slice(0, limit).map((row, i) => {
        const { node, depth, space } = row
        const whole = included.has(node.id)
        const inherited = whole && !roots.has(node.id)
        const name = displayBookmarkUrl(node.title || node.url) || t("未命名")
        const folder = node.type === 'folder'
        const detail = folder ? index.branch(space.id, node.id).length + t(" 项") : displayBookmarkUrl(node.url)
        const path = search ? index.parents(node).map(n => n.title).join(' / ') : ''
        return <Fragment key={node.id}>
          {!route.space && matches[i - 1]?.space.id !== space.id && (
            <h3 className="row">
              <span className="ellipsis">{spaceLabel(space)}</span>
              <Button className="link" data-act="select-group" data-id={space.id}
                onClick={() => pick(matches.filter(item => item.space.id === space.id),
                  fullySelected.has(space.id) ? 'invert' : 'select')}>
                {fullySelected.has(space.id) ? t("取消本组") : t("全选此组")}
              </Button>
            </h3>
          )}
          <label className={'batch-item' + (whole ? ' checked' : '') + (inherited ? ' inherited' : '')}>
            <input type="checkbox" data-id={node.id} aria-label={t("选择 ") + name}
              ref={el => { if (el) el.indeterminate = partial.has(node.id) }}
              checked={whole} disabled={inherited} onChange={() => pick([row], 'toggle')} />
            <span className="batch-kind" style={{ marginInlineStart: search ? 0 : Math.min(depth, 5) * 12 }}>
              <Icon name={folder ? 'folder' : 'bookmark'} />
            </span>
            <span className="batch-title">
              <strong className="ellipsis" title={name}>{name}</strong>
              <small className="ellipsis" title={path || detail}>{path ? path + ' · ' : ''}{detail}</small>
            </span>
            {inherited && <small>{t("随文件夹")}</small>}
          </label>
        </Fragment>
      })}
    </div>
    <More total={matches.length} />
  </>
}

export function TransferEditor({ ids }: { ids: string[] }) {
  const { index, data, visit } = useWorkspace()
  const sources = new Set(ids.map(id => index.byId.get(id)?.spaceId))
  const targets = [...(index.publicSpace ? [index.publicSpace] : []), ...index.personal]
    .filter(space => !sources.has(space.id))
  const [destination, setDestination] = useState(targets[0]?.id ?? '')
  const target = index.bySpace.get(destination)
  const preview = useMemo(() => {
    try {
      return { result: movePreview(data, ids, destination) }
    } catch (error) {
      return { error: messageOf(error) }
    }
  }, [data, ids, destination])
  const { result } = preview
  const reason = !targets.length ? t("所选条目覆盖了所有空间，请取消选择目标空间中的条目。") : preview.error
  const store = target && index.config(target.id)
  function prepare() {
    if (!target || !result) throw new Error(reason || t("请选择目标空间。"))
    return {
      command: result.command,
      success: t("已移动到「") + spaceLabel(target) + '」',
      after: () => visit('space', target.id),
    }
  }
  return (
    <Dialog title={t("移动到空间")} save={t("确认移动")} disabled={!result} prepare={prepare}>
      <label>{t("目标空间")}
        <select id="move-target" name="destination" value={destination} disabled={!targets.length}
          onChange={event => setDestination(event.target.value)}>
          {targets.map(s => <option key={s.id} value={s.id}>{spaceLabel(s)}</option>)}
        </select>
      </label>
      {reason && <p className="move-error" role="alert">{reason}</p>}
      {result && target && store && <>
        <div className="move-summary">
          <strong>{result.bookmarks} {t("个书签 ·")} {result.folders} {t("个文件夹")}</strong>
          <p className="hint">{t("共")} {result.roots} {t("个顶层条目，将按原顺序追加至「")}{spaceLabel(target)}{t("」根目录。文件夹内的层级保持不变。")}</p>
          <ul>
            {ids.slice(0, 30).map(id => {
              const node = index.byId.get(id)
              return node && <li key={id}>
                <small>{spaceLabel(index.bySpace.get(node.spaceId))} / </small>
                {displayBookmarkUrl(node.title || node.url) || t("未命名")}
              </li>
            })}
            {ids.length > 30 && <li>{t("另有")} {ids.length - 30} {t("个顶层条目")}</li>}
          </ul>
        </div>
        <p className="hint">
          {target.id === index.publicSpace?.id
            ? t("移入公共空间后，所有空间都会显示这些收藏。")
            : sources.has(index.publicSpace?.id) ? t("移出公共空间后，其他空间将不再显示这些收藏。") : ''}
          {data.navigationVersion === 1 && target.id === index.publicSpace?.id &&
            t("转移后，原有的卡片描述和图片将隐藏。")}
          {store.kind === 'local' ? t("目标空间当前仅保存在本机。") :
            t("目标空间将通过 ") + (store.kind === 'webdav' ? 'WebDAV' : 'S3') + t(" 同步。")}
          {result.command.changes.some(({ after }) => hasBookmarkUserInfo(after.url)) &&
            t("部分网址含登录信息，保存和同步时将保留完整网址。")}
          {t("不同存储位置之间的移动可能受限。")}
        </p>
      </>}
    </Dialog>
  )
}
