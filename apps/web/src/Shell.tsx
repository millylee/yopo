import { t, spaceLabel } from './i18n.ts'
import { useEffect, useRef } from 'react'
import { BrandLogo, Button, Icon, type IconName } from '@yopo/ui'
import { Tool } from './common'
import { spaceIcon, type Page } from './library'
import { useWorkspace } from './workspace'
import { SpaceMark } from './Spaces'

interface NavItemProps {
  page: Page
  label: string
  glyph: IconName
  id?: string
  count?: number
}

function NavItem({ page, label, glyph, id, count }: NavItemProps) {
  const { route, visit, index } = useWorkspace()
  const space = id ? index.bySpace.get(id) : undefined
  const active = route.page === page && route.space?.id === id
  return (
    <Button className={active ? 'navitem active' : 'navitem'} aria-current={active ? 'page' : undefined}
      data-act={page} data-id={id ?? ''} onClick={() => visit(page, id)}>
      {space ? <SpaceMark space={space}/> : <Icon name={glyph} />}
      <span className="ellipsis">{label}</span>
      <span className="count">{count}</span>
    </Button>
  )
}

export function Logo({ dark }: { dark: boolean }) {
  return <BrandLogo dark={dark} lightSrc="/brand/yopo-round-light.svg"
    darkSrc="/brand/yopo-round-dark.svg" alt={t("Yopo 首页")} />
}

export function Sidebar({ dark, close }: { dark: boolean; close: () => void }) {
  const { data, index, visit, edit, connectionError,run,busy } = useWorkspace()
  const errors = data.sync.filter(c => c.error || c.conflict).length + (data.defaultSync.error ? 1 : 0)
  return (
    <>
      <Button aria-label={t("收起侧栏")} id="shade" data-act="close-nav" onClick={close} />
      <aside id="sidebar" aria-label={t("导航")}>
        <div className="brand">
          <a href="#all" data-act="all" onClick={e => { e.preventDefault(); visit('all') }}>
            <Logo dark={dark} />
          </a>
          <Tool className="mobile" action="close-nav" label={t("收起侧栏")} icon="close" onClick={close} />
        </div>
        <nav id="spaces" aria-label={t("书签空间")}>
          <NavItem page="nav" label={t("书签导航")} glyph="compass" />
          <NavItem page="all" label={t("全部收藏")} glyph="all" count={index.count} />
          {index.publicSpace && <NavItem page="space" id={index.publicSpace.id}
            label={spaceLabel(index.publicSpace)} glyph="bookmark" count={index.counts.get(index.publicSpace.id) ?? 0} />}
          <div className="navcap row">
            {t("我的空间")}
            <Tool action="new-space" label={t("新建空间")} icon="plus" onClick={() => edit({ kind: 'space' })} />
          </div>
          {index.personal.map(s => <NavItem key={s.id} page="space" label={spaceLabel(s)} glyph={spaceIcon(s.id)}
            id={s.id} count={index.counts.get(s.id) ?? 0} />)}
        </nav>
        <footer id="tools">
          {data.spacePrefsVersion === 1 && <NavItem page="workspaces" label={t("空间管理")} glyph="space" />}
          <NavItem page="organize" label={t("整理书签")} glyph="folder" />
          <NavItem page="trash" label={t("回收站")} glyph="trash" count={index.trash.length || undefined} />
          <NavItem page="history" label={t("历史快照")} glyph="history" />
          <NavItem page="sync" label={t("同步设置")} glyph="sync" count={errors || undefined} />
          {data.locale && <select id="language" aria-label={t("界面语言")} value={data.locale} disabled={busy||!!connectionError}
            onChange={e=>{ const locale=e.target.value
              if(locale==='zh-CN'||locale==='zh-TW'||locale==='en')
                void run({action:'preferences',locale},locale==='en'?'Language updated':locale==='zh-TW'?'語言已更新':'语言已更新')
            }}>
            <option value="zh-CN">简体中文</option>
            <option value="zh-TW">繁體中文</option>
            <option value="en">English</option>
          </select>}
          <div className="connection">
            <span className={connectionError ? 'dot off' : 'dot'} />
            {connectionError ? t("本地服务已断开") : data.syncPaused ? t("远端同步已暂停") : t("本地服务已连接")}
          </div>
        </footer>
      </aside>
    </>
  )
}

type HeaderProps = { dark: boolean; toggleTheme(): void; open(): void }

export function useSearchShortcut() {
  const search = useRef<HTMLInputElement>(null)
  useEffect(() => {
    function keydown(e: KeyboardEvent) {
      const shortcut = (e.key==='/' && !e.ctrlKey && !e.metaKey) ||
        (e.key.toLowerCase()==='k' && (e.ctrlKey || e.metaKey))
      if (!shortcut || e.altKey ||
        (e.target instanceof HTMLElement && e.target.matches('input, select, textarea, [contenteditable]')) ||
        e.isComposing || document.querySelector('dialog[open]')) return
      e.preventDefault()
      search.current?.focus()
      search.current?.select()
    }
    document.addEventListener('keydown', keydown)
    return () => document.removeEventListener('keydown', keydown)
  }, [])
  return search
}

export function Header({ dark, toggleTheme, open }: HeaderProps) {
  const { connectionError, route, query, setQuery, add } = useWorkspace()
  const search = useSearchShortcut()
  const label = dark ? t("切换为浅色") : t("切换为深色")
  return (
    <header>
      <Tool action="nav" label={t("打开侧栏")} icon="menu" className="mobile" onClick={open} />
      <label className="search">
        <Icon name="search" />
        <input ref={search} type="search" id="query" value={query} onChange={e => setQuery(e.target.value)}
          onKeyDown={e=>{
            if(e.nativeEvent.isComposing) return
            if(e.key==='Escape') { e.preventDefault(); setQuery(''); search.current?.blur() }
            if(e.key==='ArrowDown' && query.trim()) {
              e.preventDefault()
              document.querySelector<HTMLElement>('#view .card .main:is(a,button)')?.focus()
            }
          }}
          placeholder={route.space ? t("在此空间搜索") : t("搜索书签、文件夹或网址")} autoComplete="off"
          spellCheck={false} aria-label={t("搜索书签、文件夹或网址")} />
        <kbd>/</kbd>
      </label>
      <Button id="theme" className="icon" data-act="theme" aria-label={label} title={label} onClick={toggleTheme}>
        <Icon name={dark ? 'sun' : 'moon'} />
      </Button>
      <Button id="add" className="primary" data-act="add" aria-label={t("添加书签")}
        disabled={!!connectionError} onClick={() => add('bookmark')}>
        <Icon name="plus" /><span className="desktop">{t("添加书签")}</span>
      </Button>
    </header>
  )
}

export function Banner({ error, retry }: { error: string; retry(): void }) {
  return (
    <div id="banner" role="status" hidden={!error}>
      {error} <Button data-act="refresh" className="link" onClick={retry}><Icon name="reload" />{t("重试")}</Button>
    </div>
  )
}
