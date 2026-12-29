import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { Button, Icon } from '@yopo/ui'
import type { NavigationMeta, NavPin } from '@yopo/protocol'
import { Banner, Logo, useSearchShortcut } from './Shell'
import { Settings } from './Settings'
import { SpaceMark } from './Spaces'
import { Empty, More } from './common'
import { t, spaceLabel } from './i18n'
import { bookmarkLink, redacted } from './library'
import { catalog, directories, rankAt, sections, showPreview, type NavRow, type NavView } from './navigationPlan'
import { LocalImage } from './navImages'
import { client, messageOf } from './useLibrary'
import { useWorkspace } from './workspace'
import './navigator.css'

function useMetadata() {
  const { data: { revision, navigationRevision, navigationVersion }, refresh } = useWorkspace()
  const [meta, setMeta] = useState<NavigationMeta>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (navigationVersion !== 1) return
    let active = true
    setError('')
    client.navigationMeta().then(async result => {
      if (!active) return
      if (result.revision !== revision || result.navigationRevision !== navigationRevision) {
        if (!await refresh(true) && active) setError(t("数据已变化，请刷新后重试"))
      } else setMeta(result)
    }).catch(err => { if (active) setError(messageOf(err)) })
    return () => { active = false }
  }, [revision, navigationRevision, navigationVersion, refresh, attempt])
  const current = navigationVersion === 1 && meta?.revision === revision && meta.navigationRevision === navigationRevision
  return { meta: current ? meta : undefined, error, retry: () => setAttempt(n => n + 1) }
}

const viewKey = 'yopo.nav.layout'

export function Navigator({ dark, toggleTheme }: { dark: boolean; toggleTheme(): void }) {
  const { data, index, route, query, setQuery, limit, add, visit, connectionError, refresh, busy, edit, run } = useWorkspace()
  const { space, folder } = route
  const { meta, error, retry } = useMetadata()
  const [view, setView] = useState<NavView>(() => {
    const pref = localStorage.getItem(viewKey)
    return pref === 'gallery' || pref === 'compact' ? pref : 'mixed'
  })
  const [favorites, setFavorites] = useState(false)
  const search = useSearchShortcut()
  const deferred = useDeferredValue(query)
  const groups = useMemo(() => directories(index, route), [index, route])
  const folders = useMemo(() => groups.filter(g => g.folder && g.folder.parentId === (folder?.id ?? null)), [groups, folder])
  const { rows, order } = useMemo(() => catalog(groups, route, meta), [groups, route, meta])
  const { result, count } = useMemo(() => sections(rows, deferred, favorites, !!folder, limit),
    [rows, deferred, favorites, folder, limit])
  const dragging = useRef<NavPin | null>(null)
  const heading = spaceLabel(space) || t("全部收藏")
  useEffect(() => { document.title = t("书签导航") + ' · Yopo' }, [data.locale])
  useEffect(() => {
    setFavorites(false)
    document.querySelector('.navigator .spaces [aria-pressed=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [space?.id, folder?.id])

  const modes = { mixed: t("混合"), gallery: t("画廊"), compact: t("紧凑") }
  const theme = dark ? t("切换为浅色") : t("切换为深色")
  const writable = !!meta && !busy && !connectionError
  function filter(onlyStars: boolean) {
    setFavorites(onlyStars)
    setQuery(query)
  }
  function editCard(row: NavRow) {
    if (!meta) return
    const spaceId = (space ?? row.group.space).id
    edit({ kind: 'card', row, spaceId, pins: order.get(spaceId) ?? [],
      revision: meta.revision, navigationRevision: meta.navigationRevision })
  }
  function drop(target?: NavPin) {
    const source = dragging.current
    if (!meta || !source || source.spaceId !== target?.spaceId || source.id === target.id || !writable) return
    const pins = order.get(source.spaceId)!
    const destination = pins.findIndex(pin => pin.id === target.id)
    const rank = rankAt(pins, source.id, destination)
    void run({ action: 'navigationSave', revision: meta.revision, navigationRevision: meta.navigationRevision,
      id: source.id, pin: { spaceId: source.spaceId, rank } }, t("顺序已更新"))
    dragging.current = null
  }
  return <div className="navigator">
    <header><div className="wrap bar">
      <Button className="brand" onClick={() => { filter(false); visit('nav') }}><Logo dark={dark}/></Button>
      <nav className="spaces" aria-label={t("书签空间")}>
        <Button aria-pressed={!space} onClick={() => visit('nav')}><Icon name="grid"/>{t("全部收藏")}</Button>
        {index.visible.map(s => <Button key={s.id} data-id={s.id} aria-pressed={s === space}
          onClick={() => visit('nav', s.id)} title={spaceLabel(s)}>
          <SpaceMark space={s}/><span className="ellipsis">{spaceLabel(s)}</span>
        </Button>)}
      </nav>
      <div className="nav-actions">
        {data.navigationVersion === 1 && <Button data-act="site-icons" className="tool" disabled={!writable}
          title={t("补齐缺失图标")} aria-label={t("补齐缺失图标")}
          onClick={() => meta && edit({ kind: 'icons', meta })}><Icon name="gallery"/></Button>}
        <Button data-act="manage" className="manage" aria-label={t("管理书签")} title={t("管理书签")}
          onClick={() => visit(space ? 'space' : 'all', space?.id, folder?.id)}>
          <Icon name="space"/><span>{t("管理书签")}</span>
        </Button>
        <Settings dark={dark} toggleTheme={toggleTheme}/>
        <Button className="theme tool" onClick={toggleTheme} title={theme} aria-label={theme}><Icon name={dark ? 'sun' : 'moon'}/></Button>
        <Button className="add primary" data-act="add" aria-label={t("添加书签")} disabled={!!connectionError}
          onClick={() => add('bookmark')}><Icon name="plus"/><span>{t("添加书签")}</span></Button>
      </div>
    </div></header>
    <main className="wrap">
      <div className="search">
        <Icon name="search"/>
        <input id="query" type="search" ref={search} value={query} onChange={e => setQuery(e.target.value)}
          autoComplete="off" spellCheck={false} placeholder={t("搜索书签、描述或网址")} aria-label={t("搜索书签、描述或网址")}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Escape') { e.preventDefault(); setQuery(''); search.current?.blur() }
            if (e.key === 'ArrowDown') { e.preventDefault(); document.querySelector<HTMLElement>('.results a.main')?.focus() }
          }}/>
        {query ? <Button className="tool" aria-label={t("清空搜索")}
          onClick={() => { setQuery(''); search.current?.focus() }}><Icon name="close"/></Button> : <kbd>/</kbd>}
      </div>
      <Banner error={connectionError || error} retry={connectionError ? () => refresh(true) : retry}/>
      {folder && <div className="crumbs">
        <Button onClick={() => visit('nav', space?.id)}>{heading}</Button>
        {index.parents(folder).map(p => <Button key={p.id} onClick={() => visit('nav', space?.id, p.id)}>
          <Icon name="arrow"/>{redacted(p.title)}
        </Button>)}
        <Icon name="arrow"/>{redacted(folder.title)}
      </div>}
      <div className="toolbar">
        <div className="folders" role="group" aria-label={t("分类")}>
          <Button aria-pressed={!favorites} onClick={() => filter(false)}>{t("全部")}</Button>
          {data.navigationVersion === 1 && <Button aria-pressed={favorites} onClick={() => filter(true)}>{t("常用")}</Button>}
          {folders.slice(0, 4).map(({ folder: f, path }) => f && <Button key={f.id} title={path}
            data-folder={f.id} onClick={() => visit('nav', f.spaceId, f.id)}>
            <span className="ellipsis">{redacted(f.title) || t("未命名")}</span>
          </Button>)}
          {folders.length > 4 && <select aria-label={t("更多分类")} value=""
            onChange={e => {
              const selected = index.byId.get(e.target.value)
              if (selected) visit('nav', selected.spaceId, selected.id)
            }}>
            <option value="" disabled>{t("更多分类")}</option>
            {folders.map(g => <option key={g.folder!.id} value={g.folder!.id}>{g.path}</option>)}
          </select>}
        </div>
        <div role="group" aria-label={t("显示方式")} className="views">
          {(['mixed', 'gallery', 'compact'] as const).map(mode => <Button key={mode} data-view={mode}
            aria-pressed={view === mode} onClick={() => { setView(mode); localStorage.setItem(viewKey, mode) }}>
            <Icon name={mode === 'compact' ? 'list' : mode}/>{modes[mode]}
          </Button>)}
        </div>
      </div>
      <div className="announce" role="status">{heading} · {count} {t("个书签")}</div>
      <div className={'results ' + view}>
        {result.map(({ group, rows }) => <section key={group ? JSON.stringify([group.space.id, group.folder?.id]) : 'star'}>
          <div className="nav-heading">
            <Icon name={!group ? 'star' : group.folder ? 'folder' : 'bookmark'}/>
            <h2>{group ? <Button onClick={() => visit('nav', group.space.id, group.folder?.id)}>{group.path}</Button> : t("常用")}</h2>
          </div>
          <div className={'grid' + (group ? '' : ' featured') + (view === 'compact' ? ' list' : '')}>
            {rows.map(row => <article key={row.node.id} data-id={row.node.id}
              className={showPreview(view, row) ? 'visual' : 'brief'}
              draggable={!group && writable}
              onDragStart={e => {
                if (group || !row.pin || !writable) return
                dragging.current = row.pin
                e.dataTransfer.effectAllowed = 'move'
                e.dataTransfer.setData('text/plain', row.node.id)
              }}
              onDragOver={e => { if (dragging.current && dragging.current.spaceId === row.pin?.spaceId) e.preventDefault() }}
              onDrop={e => { e.preventDefault(); drop(row.pin) }}
              onDragEnd={() => { dragging.current = null }}>
              <Card row={row} view={view} context={!group} />
              {data.navigationVersion === 1 && <Button className="edit" title={t("自定义卡片")}
                aria-label={(redacted(row.node.title) || t("未命名")) + t(" 的选项")} disabled={!writable}
                onClick={() => editCard(row)}><Icon name="dots"/></Button>}
            </article>)}
          </div>
        </section>)}
        {!count && <Empty title={deferred ? t("没有匹配的条目") : favorites ? t("还没有常用书签") : t("这里还没有书签")}
          hint={deferred ? t("换个关键词，或在全部收藏中搜索。") : favorites ? t("在书签卡片的更多选项里勾选「加入常用」。") : t("添加书签，或继续建立子文件夹。")}>
          {deferred || favorites || space ? <Button className="primary" onClick={() => { filter(false); visit('nav') }}>
            {t("全部收藏")}
          </Button> : <Button className="primary" onClick={() => add('bookmark')}>{t("添加书签")}</Button>}
        </Empty>}
        <More total={count}/>
      </div>
    </main>
  </div>
}

function Card({ row, view, context }: { row: NavRow; view: NavView; context: boolean }) {
  const { node, item, group } = row
  const url = bookmarkLink(node.url)
  const host = url?.host.replace(/^www\./, '') || t("无效网址")
  const label = redacted(node.title) || host
  const initial = Array.from(label)[0]?.toUpperCase() || '?'
  const tone = (host.codePointAt(0) ?? 0) % 6
  const icon = <LocalImage id={node.id} kind="icon" version={item.icon}><strong>{initial}</strong></LocalImage>
  const description = redacted(item.description ?? '')
  const body = <>
    {showPreview(view, row) && <LocalImage id={node.id} kind="cover" version={item.cover}>
      <span className="art">{icon}</span>
    </LocalImage>}
    <span className="info">
      <span className="identity">{icon}
        <span className="labels">
          <span className="site">{label}</span>
          <span className="host">{host}{context && ' · ' + group.path}</span>
        </span>
      </span>
      <span className="desc">{description || '\u00a0'}</span>
    </span>
  </>
  const tooltip = [label, redacted(node.url), group.path, description].filter(Boolean).join('\n')
  return url ? <a className="main" data-tone={tone} draggable={context ? false : undefined}
    href={url.href} title={tooltip} target="_blank" rel="noopener noreferrer">{body}</a> :
    <span className="main" data-tone={tone} title={tooltip}>{body}</span>
}
