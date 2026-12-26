import { t, spaceLabel } from './i18n.ts'
import { Fragment, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Button, displayBookmarkUrl, Icon } from '@yopo/ui'
import type { NodeRecord } from '@yopo/protocol'
import { Empty, Heading, More, Tool } from './common'
import { apply, bookmarkLink, formatTime, reorder, visibleGroups, type Group } from './library'
import { BatchBookmarks } from './Transfer'
import { SpaceMark } from './Spaces'
import { useWorkspace, type Menu } from './workspace'

function BookmarkCard({ node, contextual }: { node: NodeRecord; contextual: boolean }) {
  const { index, visit, setMenu, run } = useWorkspace()
  const folder = node.type === 'folder'
  const url = folder ? null : bookmarkLink(node.url)
  const host = url?.host?.replace(/^www\./, '') ?? ''
  const detail = folder ? index.branch(node.spaceId, node.id).length + t(" 项") : host || t("无效网址")
  const label = displayBookmarkUrl(node.title) || host || t("未命名")
  const initial = Array.from(label)[0].toUpperCase()
  const path = contextual
    ? [spaceLabel(index.bySpace.get(node.spaceId)), ...index.parents(node).map(p => p.title)].join(' / ')
    : ''
  const info = node.deletedAt != null ? path + ' · ' + formatTime(node.deletedAt) :
    path ? path + ' · ' + detail : detail
  const content = (
    <>
      {folder ? <span className="mark folder"><Icon name="folder" /></span> :
        <span className={'mark s' + ((initial.codePointAt(0) ?? 0) % 5)}>{initial}</span>}
      <span className="detail">
        <strong className="ellipsis">{label}</strong>
        <small className="ellipsis" title={info}>{info}</small>
      </span>
    </>
  )

  function restore() {
    const reroot = node.parentId && index.byId.get(node.parentId)?.deletedAt != null
    const changes = index.subtree(node).map(before => ({
      before,
      after: { ...before, parentId: before === node && reroot ? null : before.parentId, deletedAt: null },
    }))
    void run(apply(changes), reroot ? t("原文件夹在回收站，已恢复到空间根目录") : t("已恢复"))
  }

  return (
    <article className="card">
      {folder && node.deletedAt == null ? (
        <Button className="main" data-act="folder" data-id={node.id} title={label}
          onClick={() => visit('space', node.spaceId, node.id)}>{content}</Button>
      ) : url ? (
        <a className="main" href={url.href} target="_blank" rel="noopener noreferrer"
          title={label + ' · ' + displayBookmarkUrl(url.href)}>{content}</a>
      ) : <span className="main">{content}</span>}
      {node.deletedAt == null
        ? <Tool action="menu" target={node.id} label={label + t(" 的选项")} icon="dots"
            onClick={e => setMenu({ node, anchor: e.currentTarget })} />
        : <Tool action="restore-node" target={node.id} label={t("恢复 ") + label} icon="history" onClick={restore} />}
    </article>
  )
}

export function BookmarkMenu({ menu }: { menu: Menu }) {
  const { index, setMenu, edit, run, copy } = useWorkspace()
  const { node, anchor } = menu
  const siblings = index.branch(node.spaceId, node.parentId)
  const pos = siblings.findIndex(item => item.id === node.id)
  const ref = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const popup = ref.current
    if (!popup) return
    const rect = anchor.getBoundingClientRect()
    const below = rect.bottom + 6
    const top = below + popup.offsetHeight < innerHeight ? below : Math.max(8, rect.top - popup.offsetHeight - 6)
    popup.style.top = top + 'px'
    popup.style.left = Math.max(8, Math.min(innerWidth - 8, rect.right) - popup.offsetWidth) + 'px'
    popup.querySelector('button')?.focus({ preventScroll: true })
    const close = () => setMenu(null)
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !popup.contains(event.target)) close()
    }
    window.addEventListener('scroll', close)
    window.addEventListener('resize', close)
    document.addEventListener('pointerdown', outside)
    return () => {
      window.removeEventListener('scroll', close)
      window.removeEventListener('resize', close)
      document.removeEventListener('pointerdown', outside)
    }
  }, [anchor, setMenu])

  function move(offset: -1 | 1) {
    const changes = reorder(siblings, pos, offset)
    if (changes.length) void run(apply(changes), t("顺序已更新"))
  }
  function trash() {
    const group = index.subtree(node)
    const label = '「' + displayBookmarkUrl(node.title || node.url) + '」'
    const description = group.length > 1
      ? t("及其中的 ") + (group.length - 1) + t(" 个子项都会移入回收站。可在回收站中恢复。")
      : t("将从此空间移除，可在回收站中恢复。")
    const deletedAt = Date.now()
    edit({
      kind: 'confirm', title: t("移入回收站？"), message: label + description, submit: t("移入回收站"),
      command: apply(group.map(before => ({ before, after: { ...before, deletedAt } }))),
      success: t("已移入回收站"),
    })
  }

  return (
    <div id="menu" ref={ref} onClick={() => setMenu(null)}>
      <Button data-act="edit" data-id={node.id} onClick={() => edit({
        kind: 'node', type: node.type, before: node, spaceId: node.spaceId, parentId: node.parentId,
      })}><Icon name="edit" />{t("编辑与移动")}</Button>
      {index.canTransfer &&
        <Button data-act="move-to-space" data-id={node.id} onClick={() => edit({ kind: 'transfer', ids: [node.id] })}>
          <Icon name="space" />{t("移动到其他空间")}
        </Button>}
      {node.type === 'bookmark' &&
        <Button data-act="copy-url" data-id={node.id} onClick={() => copy(node.url)}>
          <Icon name="copy" />{t("复制网址")}
        </Button>}
      <Button data-act="up" data-id={node.id} disabled={pos <= 0} onClick={() => move(-1)}>
        <Icon name="up" />{t("上移")}
      </Button>
      <Button data-act="down" data-id={node.id} disabled={pos < 0 || pos + 1 >= siblings.length} onClick={() => move(1)}>
        <Icon name="down" />{t("下移")}
      </Button>
      <Button data-act="delete" data-id={node.id} className="red" onClick={trash}>
        <Icon name="trash" />{t("移入回收站")}
      </Button>
    </div>
  )
}

function NoBookmarks() {
  const { query, route, globalSearch, index, add, edit } = useWorkspace()
  const { folder, space } = route
  if (query.trim()) return (
    <Empty title={t("没有匹配的收藏")} hint={t("换个关键词，或在全部收藏中搜索。")}>
      {space && <Button data-act="global-search" onClick={globalSearch}><Icon name="search" />{t("在全部收藏中搜索")}</Button>}
    </Empty>
  )
  if (route.page === 'trash') return <Empty title={t("回收站是空的")} hint={t("移入回收站的书签和文件夹可以在这里恢复。")} />
  if (index.bySpace.size === 0) return (
    <Empty title={t("创建你的第一个空间")} hint={t("用空间把工作和家庭收藏分开。")}>
      <Button data-act="new-space" className="primary" onClick={() => edit({ kind: 'space' })}>
        <Icon name="plus" />{t("新建空间")}
      </Button>
    </Empty>
  )
  return (
    <Empty title={folder ? t("文件夹还是空的") : space ? t("这个空间还没有收藏") : t("收藏常用网站，从这里开始")}
      hint={folder ? t("添加书签，或继续建立子文件夹。") : t("书签保存在本机，工作和生活各有空间。")}>
      <Button data-act="add" className="primary" onClick={() => add('bookmark')}>
        <Icon name="plus" />{t("添加书签")}
      </Button>
      {!folder && <Button data-act="new-space" onClick={() => edit({ kind: 'space' })}>
        <Icon name="space" />{t("新建空间")}
      </Button>}
    </Empty>
  )
}

function paginate(groups: Group[], limit: number): Group[] {
  const page: Group[] = []
  let left = limit
  for (const { space, rows } of groups) {
    if (!left) break
    if (!rows.length) continue
    const batch = rows.slice(0, left)
    page.push({ space, rows: batch })
    left -= batch.length
  }
  return page
}

export function Bookmarks() {
  const { data, index, route, query, limit, layout, setLayout, setQuery, visit, edit, add } = useWorkspace()
  const [managing, setManaging] = useState(false)
  const { space, folder } = route
  const search = query.trim().toLowerCase()
  const trash = !search && route.page === 'trash'
  const title = search ? t("搜索结果") : trash ? t("回收站") : folder?.title || spaceLabel(space) || t("全部收藏")
  const groups = useMemo(() => visibleGroups(index, route, search), [index, route, search])
  const total = groups.reduce((n, group) => n + group.rows.length, 0)
  const count = search || trash || folder ? total + t(" 项") :
    (space ? index.counts.get(space.id) ?? 0 : index.count) + t(" 个书签")
  const isPublic = !!space && space.id === index.publicSpace?.id
  const publicSection = !search && !trash && !folder && !isPublic && index.publicSpace
  const ownItems = space ? index.branch(space.id, folder?.id).length : total
  if (managing && index.canTransfer) return <BatchBookmarks cancel={() => setManaging(false)} />
  return (
    <>
      {folder && space && !search && (
        <div className="crumbs">
          <Button data-act="space" data-id={space.id} className="link"
            onClick={() => visit('space', space.id)}>{spaceLabel(space)}</Button>
          {index.parents(folder).map(p => <Fragment key={p.id}>
            <Icon name="arrow" />
            <Button data-act="folder" data-id={p.id} className="link"
              onClick={() => visit('space', space.id, p.id)}>{p.title}</Button>
          </Fragment>)}
          <Icon name="arrow" />
        </div>
      )}
      <Heading title={title} count={total ? count : undefined}>
        {search ? (
          <Button data-act="clear" onClick={() => setQuery('')}><Icon name="close" />{t("清空搜索")}</Button>
        ) : !trash && (
          <>
            {space && !folder && !isPublic && <Tool action="rename" target={space.id} label={t("重命名空间")} icon="edit"
              onClick={() => edit({ kind: 'space', before: space })} />}
            <Button data-act="new-folder" onClick={() => add('folder')}><Icon name="mkdir" />{t("新建文件夹")}</Button>
          </>
        )}
        {!trash && ownItems > 0 && index.canTransfer &&
          <Button data-act="bulk" onClick={() => setManaging(true)}><Icon name="list" />{t("批量管理")}</Button>}
        {total > 0 && <div className="layout">
          {(['grid', 'list'] as const).map(mode => (
            <Tool key={mode} action="layout" icon={mode} target={mode}
              label={mode === 'grid' ? t("卡片视图") : t("列表视图")}
              className={layout === mode ? 'selected' : ''} onClick={() => setLayout(mode)} />
          ))}
        </div>}
      </Heading>
      {data.publicConflict && !folder && !trash && !search && (
        <p className="public-note">{t("已有自建空间使用了公共空间的 ID，已保留原有分类。请先核对空间，暂时无法跨空间移动。")}</p>
      )}
      {isPublic && !folder && !search && (
        <p className="public-note">
          {t("公共收藏会显示在每个空间首页。仅固定在当前浏览器的书签，请在扩展中管理。")}
        </p>
      )}
      {publicSection && space && !index.branch(publicSection.id).length && (
        <div className="public-empty row">
          <Button data-act="space" data-id={publicSection.id} className="link"
            onClick={() => visit('space', publicSection.id)}>
            <Icon name="bookmark" />{spaceLabel(publicSection)}<Icon name="arrow" />
          </Button>
          <Button className="link" data-act="add" data-id={publicSection.id}
            onClick={() => add('bookmark', publicSection.id)}><Icon name="plus" />{t("添加公共书签")}</Button>
        </div>
      )}
      {!total && <NoBookmarks />}
      {paginate(groups, limit).map(group => (
        <section key={group.space?.id ?? 'items'} data-space={group.space?.id}
          className={group.space && group.space === index.publicSpace ? 'group public-group' : 'group'}>
          {group.space && (
            <div className="row">
              <Button className="section-link link" data-act="space" data-id={group.space.id}
                onClick={() => visit('space', group.space?.id)}>
                <SpaceMark space={group.space} />
                <span className="ellipsis">{spaceLabel(group.space)}</span><Icon name="arrow" />
                {group.space.id === index.publicSpace?.id && <small>{t("各空间可见")}</small>}
              </Button>
              <Tool action="add" icon="plus" target={group.space.id} label={t("添加到 ") + spaceLabel(group.space)}
                onClick={() => add('bookmark', group.space?.id)} />
            </div>
          )}
          <div className="cards">{group.rows.map(n =>
            <BookmarkCard key={n.id} node={n} contextual={Boolean(search) || trash} />)}
          </div>
        </section>
      ))}
      {publicSection && space && total > 0 && ownItems === 0 &&
        <div className="public-empty row">
          <span className="ellipsis">{spaceLabel(space)} {t("还没有专属收藏")}</span>
          <Button className="link" onClick={() => add('bookmark')}><Icon name="plus" />{t("添加书签")}</Button>
        </div>}
      <More total={total} />
    </>
  )
}
