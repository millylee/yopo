import { useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { browser } from 'wxt/browser'
import { BrandLogo, Icon, displayBookmarkUrl } from '@yopo/ui'
import { orderedForest } from '@yopo/sdk'
import type { Binding, NodeRecord, Space } from '@yopo/protocol'
import { currentLocale, initializeLocale, t } from '../../i18n'
import './surface.css'

type Snapshot = {
  binding?: Binding
  available?: Space[]
  lastSync?: number
  paused?: boolean
  job?: unknown
  transferVersion?: number
  publicConflict?: boolean
  dashboardPublic?: boolean
  dashboardNewTab?: boolean
}
const fields: (keyof Snapshot)[] = [
  'binding',
  'available',
  'lastSync',
  'paused',
  'job',
  'transferVersion',
  'publicConflict',
  'dashboardPublic',
  'dashboardNewTab',
]
async function read() {
  return (await browser.storage.local.get(fields)) as Snapshot
}

function indexOf(state: Snapshot) {
  const b = state.binding
  if (!b) return
  const shared =
    state.transferVersion === 1 && !state.publicConflict && !b.spaces.some((s) => s.id === 'public')
  const meta = state.available ?? b.spaces
  const spaces = meta.filter((s) => b.spaces.some((p) => s.id === p.id) && !s.archived)
  const visible = new Set(spaces.map((s) => s.id))
  if (shared && state.dashboardPublic !== false) visible.add('public')
  // This page never reads the browser tree, calls the host, or requests favicons.
  const links = b.links.concat(b.accountOffline ? [] : (b.peer?.links ?? []))
  const tree = orderedForest(links.map((l) => l.node).filter((n) => visible.has(n.spaceId)))
  return { tree, spaces, active: visible.has(b.active) ? b.active : spaces[0]?.id, shared }
}

function Shelf({ state }: { state: Snapshot }) {
  const [query, search] = useState('')
  const [selected, choose] = useState('')
  const [folder, enter] = useState('')
  const [page, more] = useState(80)
  const [hide, hideAll] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const view = useMemo(() => {
    try {
      return indexOf(state)
    } catch {
      return null
    }
  }, [state])
  const space = view?.spaces.find((s) => s.id === (selected || view.active)) ?? view?.spaces[0]
  const tree = view?.tree
  const current = tree?.byId.get(folder)
  const trail: NodeRecord[] = []
  for (let n = current; n; n = n.parentId ? tree?.byId.get(n.parentId) : undefined) trail.unshift(n)
  const term = query.trim().toLowerCase()
  function jump(id = '') {
    enter(id)
    search('')
    more(80)
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.isComposing || e.ctrlKey || e.altKey || e.metaKey) return
      if (e.key === '/' && e.target !== input.current) {
        e.preventDefault()
        input.current?.focus()
      }
      if (e.key === 'Escape') {
        if (query) search('')
        else if (current) jump(current.parentId ?? '')
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [current, query])
  const groups: { title: string; items: NodeRecord[] }[] = []
  const publicName = t('公共空间', '共用空間', 'Shared')
  if (tree && space) {
    if (term) {
      groups.push({
        title: t('搜索结果', '搜尋結果', 'Results'),
        items: tree.rows.filter(
          (n) =>
            (n.spaceId === space.id || n.spaceId === 'public') &&
            [n.title, displayBookmarkUrl(n.url)].some((s) => s.toLowerCase().includes(term)),
        ),
      })
    } else if (current) {
      groups.push({ title: current.title, items: tree.children.get(current.id) ?? [] })
    } else {
      const shared = tree.spaces.get('public')
      if (view?.shared && shared?.length) groups.push({ title: publicName, items: shared })
      groups.push({ title: space.name, items: tree.spaces.get(space.id) ?? [] })
    }
  }
  function card(n: NodeRecord) {
    const label = displayBookmarkUrl(n.title || n.url) || t('未命名', '未命名', 'Untitled')
    if (n.type === 'folder')
      return (
        <button key={n.id} className="tile" onClick={() => jump(n.id)}>
          <span className="glyph">
            <Icon name="folder" />
          </span>
          <span className="name">
            <b>{label}</b>
            <small>
              {tree?.children.get(n.id)?.length ?? 0} {t('项', '項', (tree?.children.get(n.id)?.length ?? 0)===1?'item':'items')}
            </small>
          </span>
        </button>
      )
    let url: URL
    try {
      url = new URL(n.url)
    } catch {
      return null
    }
    if (!['https:', 'http:'].includes(url.protocol)) return null
    return (
      <a
        className="tile"
        key={n.id}
        href={url.href}
        target={state.dashboardNewTab ? '_blank' : '_self'}
        rel="noopener noreferrer"
        title={label + ' · ' + displayBookmarkUrl(n.url)}
      >
        <span className="glyph letter">
          {Array.from(url.hostname.replace(/^www\./, ''))
            .at(0)
            ?.toUpperCase()}
        </span>
        <span className="name">
          <b>{label}</b>
          <small>{url.host}</small>
        </span>
      </a>
    )
  }
  return (
    <main className="shelf">
      <header>
        <BrandLogo lightSrc="/icons/yopo.svg" darkSrc="/icons/yopo-dark.svg" alt="Yopo" width={119} />
        <div className="tools">
          <button className="plain" id="hide" onClick={() => hideAll(!hide)}>
            {hide ? t('显示', '顯示', 'Show') : t('隐藏', '隱藏', 'Hide')}
          </button>
          <a href="options.html">{t('设置', '設定', 'Settings')}</a>
        </div>
      </header>
      {!hide && (
        <>
          <div className="searchbox">
            <Icon name="search" />
            <input
              autoFocus
              id="query"
              type="search"
              ref={input}
              value={query}
              placeholder={t(
                '在当前空间和公共收藏中搜索',
                '搜尋目前空間與共用書籤',
                'Search this space and shared bookmarks',
              )}
              onChange={(e) => {
                search(e.target.value)
                more(80)
              }}
            />
            <kbd>/</kbd>
          </div>
          <nav>
            {view?.spaces.map((s) => (
              <button
                key={s.id}
                className="pill"
                aria-pressed={s.id === space?.id}
                onClick={() => {
                  choose(s.id)
                  jump()
                }}
              >
                {s.icon && <span>{s.icon} </span>}
                {s.name}
              </button>
            ))}
          </nav>
          {!!trail.length && !term && (
            <div className="crumbs">
              <button className="plain" onClick={() => jump()}>
                {current?.spaceId === 'public' ? publicName : space?.name}
              </button>
              {trail.map((n) => (
                <span key={n.id}>
                  {' '}
                  /{' '}
                  <button className="plain" onClick={() => jump(n.id)}>
                    {displayBookmarkUrl(n.title)}
                  </button>
                </span>
              ))}
            </div>
          )}
          {!view || !space ? (
            <article className="empty">
              <img src="/icons/128.png" width="76" height="76" alt="" />
              <h1>{t('离线导航', '離線導覽', 'Offline bookmarks')}</h1>
              <p>
                {view === null
                  ? t(
                      '本机记录暂不可用，请打开扩展核对。',
                      '本機紀錄暫時無法使用，請開啟擴充功能確認。',
                      'Local data is unavailable. Check the extension.',
                    )
                  : t(
                      '在 Yopo 扩展中接入书签空间后，就可以在这里离线浏览。',
                      '請先在 Yopo 擴充功能連接書籤空間，即可離線瀏覽。',
                      'Connect a space in the Yopo extension to browse it here.',
                    )}
              </p>
            </article>
          ) : (
            groups.map((group, i) => (
              <section key={i}>
                <h2>
                  {displayBookmarkUrl(group.title)} <small>{group.items.length}</small>
                </h2>
                <div className="tiles">{group.items.slice(0, page).map(card)}</div>
                {!group.items.length && (
                  <p className="muted">
                    {term
                      ? t('没有匹配的收藏', '找不到符合的書籤', 'No matches')
                      : t('这里还没有收藏', '這裡還沒有書籤', 'No bookmarks here yet')}
                  </p>
                )}
                {group.items.length > page && (
                  <button className="plain" onClick={() => more(page + 80)}>
                    {t('显示更多', '顯示更多', 'Show more')}
                  </button>
                )}
              </section>
            ))
          )}
        </>
      )}
      <footer>
        {t('本配置文件的本地记录', '此設定檔的本機紀錄', 'Local profile data')}
        {state.lastSync && ' · ' + new Date(state.lastSync).toLocaleString(currentLocale())}
        {state.paused
          ? ' · ' + t('已暂停', '已暫停', 'Paused')
          : state.job
            ? ' · ' + t('操作中', '處理中', 'In progress')
            : ''}
        <span> · </span>
        {t(
          '此处切换不改变书签栏',
          '在此切換不會變更書籤列',
          'Switching here leaves your bookmarks bar unchanged',
        )}
      </footer>
    </main>
  )
}

async function start() {
  await initializeLocale()
  document.title = t('书签空间', '書籤空間', 'Bookmark spaces') + ' · Yopo'
  const root = createRoot(document.getElementById('root')!)
  const render = async () => root.render(<Shelf state={await read()} />)
  await render()
  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return
    if ('locale' in changes) location.reload()
    else if (fields.some((key) => key in changes)) void render()
  })
}
void start()
