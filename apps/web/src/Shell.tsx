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
    darkSrc="/brand/yopo-round-dark.svg" alt="Yopo 首页" />
}

export function Sidebar({ dark, close }: { dark: boolean; close: () => void }) {
  const { data, index, visit, edit, connectionError } = useWorkspace()
  const errors = data.sync.filter(c => c.error || c.conflict).length + (data.defaultSync.error ? 1 : 0)
  return (
    <>
      <Button aria-label="收起侧栏" id="shade" data-act="close-nav" onClick={close} />
      <aside id="sidebar" aria-label="导航">
        <div className="brand">
          <a href="#all" data-act="all" onClick={e => { e.preventDefault(); visit('all') }}>
            <Logo dark={dark} />
          </a>
          <Tool className="mobile" action="close-nav" label="收起侧栏" icon="close" onClick={close} />
        </div>
        <nav id="spaces" aria-label="书签空间">
          <NavItem page="all" label="全部收藏" glyph="all" count={index.count} />
          {index.publicSpace && <NavItem page="space" id={index.publicSpace.id}
            label={index.publicSpace.name} glyph="bookmark" count={index.counts.get(index.publicSpace.id) ?? 0} />}
          <div className="navcap row">
            我的空间
            <Tool action="new-space" label="新建空间" icon="plus" onClick={() => edit({ kind: 'space' })} />
          </div>
          {index.personal.map(s => <NavItem key={s.id} page="space" label={s.name} glyph={spaceIcon(s.id)}
            id={s.id} count={index.counts.get(s.id) ?? 0} />)}
        </nav>
        <footer id="tools">
          {data.spacePrefsVersion === 1 && <NavItem page="workspaces" label="空间管理" glyph="space" />}
          <NavItem page="organize" label="整理书签" glyph="folder" />
          <NavItem page="trash" label="回收站" glyph="trash" count={index.trash.length || undefined} />
          <NavItem page="history" label="历史快照" glyph="history" />
          <NavItem page="sync" label="同步设置" glyph="sync" count={errors || undefined} />
          <div className="connection">
            <span className={connectionError ? 'dot off' : 'dot'} />
            {connectionError ? '本地服务已断开' : '本地服务已连接'}
          </div>
        </footer>
      </aside>
    </>
  )
}

type HeaderProps = { dark: boolean; toggleTheme(): void; open(): void }

export function Header({ dark, toggleTheme, open }: HeaderProps) {
  const { connectionError, route, query, setQuery, add } = useWorkspace()
  const search = useRef<HTMLInputElement>(null)
  const label = dark ? '切换为浅色' : '切换为深色'
  useEffect(() => {
    function keydown(e: KeyboardEvent) {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.target === search.current ||
        e.isComposing || document.querySelector('dialog[open]')) return
      e.preventDefault()
      search.current?.focus()
      search.current?.select()
    }
    document.addEventListener('keydown', keydown)
    return () => document.removeEventListener('keydown', keydown)
  }, [])
  return (
    <header>
      <Tool action="nav" label="打开侧栏" icon="menu" className="mobile" onClick={open} />
      <label className="search">
        <Icon name="search" />
        <input ref={search} type="search" id="query" value={query} onChange={e => setQuery(e.target.value)}
          placeholder={route.space ? '在此空间搜索' : '搜索书签、文件夹或网址'} autoComplete="off"
          spellCheck={false} aria-label="搜索书签、文件夹或网址" />
        <kbd>/</kbd>
      </label>
      <Button id="theme" className="icon" data-act="theme" aria-label={label} title={label} onClick={toggleTheme}>
        <Icon name={dark ? 'sun' : 'moon'} />
      </Button>
      <Button id="add" className="primary" data-act="add" aria-label="添加书签"
        disabled={!!connectionError} onClick={() => add('bookmark')}>
        <Icon name="plus" /><span className="desktop">添加书签</span>
      </Button>
    </header>
  )
}

export function Banner({ error, retry }: { error: string; retry(): void }) {
  return (
    <div id="banner" role="status" hidden={!error}>
      {error} <Button data-act="refresh" className="link" onClick={retry}><Icon name="reload" />重试</Button>
    </div>
  )
}
