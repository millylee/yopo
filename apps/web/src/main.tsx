import { t } from './i18n.ts'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { NodeRecord } from '@yopo/protocol'
import { Bookmarks, BookmarkMenu } from './Bookmarks'
import { Editors } from './Editors'
import { History } from './History'
import { Storage } from './Storage'
import { Spaces } from './Spaces'
import { Organize } from './Organize'
import { Navigator } from './Navigator'
import { Banner, Header, Logo, Sidebar } from './Shell'
import { buildIndex, parseRoute } from './library'
import { useLibrary } from './useLibrary'
import { useNavigation, useTheme } from './useNavigation'
import { WorkspaceContext, type Editor, type Menu } from './workspace'
import './styles.css'

function App() {
  const [menu, setMenu] = useState<Menu | null>(null)
  const [editor, setEditor] = useState<Editor | null>(null)
  const [drawer, setDrawer] = useState(false)
  const { dark, toggleTheme } = useTheme()
  const library = useLibrary(Boolean(menu || editor))
  const { data, connectionError, refresh, toast, busy, notify } = library
  const index = useMemo(() => data && buildIndex(data), [data])
  const dismiss = useCallback(() => {
    setDrawer(false)
    setMenu(null)
  }, [])
  const nav = useNavigation(dismiss)
  const hash = nav.hash || (data?.navigationVersion === 1 ? '#nav' : '#all')
  const route = useMemo(() => index && parseRoute(hash, index), [hash, index])

  useEffect(() => {
    document.body.classList.toggle('drawer', drawer)
    return () => document.body.classList.remove('drawer')
  }, [drawer])

  useEffect(() => {
    function keydown(e: KeyboardEvent) {
      if (e.key === 'Escape' && !editor) {
        menu?.anchor.focus({ preventScroll: true })
        dismiss()
      }
    }
    document.addEventListener('keydown', keydown)
    return () => document.removeEventListener('keydown', keydown)
  }, [editor, menu, dismiss])

  const banner = <Banner error={connectionError} retry={() => refresh(true)} />
  if (!index || !data || !route) {
    return <div className="page">
      <div className="brand"><Logo dark={dark} /></div>
      {banner}
      {!connectionError && <div className="empty" role="status">{t("正在连接本地服务…")}</div>}
    </div>
  }

  function edit(next: Editor) {
    if (busy || connectionError) {
      notify(busy ? t("正在处理上一项操作，请稍候。") : t("请先重新连接本地服务。"))
      return
    }
    dismiss()
    setEditor(next)
  }

  const defaultSpace = route.space?.id ?? index.personal[0]?.id ?? index.publicSpace?.id
  const currentParent = route.folder?.id ?? null
  function add(type: NodeRecord['type'], destination?: string) {
    const spaceId = destination || defaultSpace
    if (!spaceId) return edit({ kind: 'space' })
    edit({ kind: 'node', type, spaceId, parentId: destination ? null : currentParent })
  }

  const page = nav.query.trim() ? 'search' : route.page
  return (
    <WorkspaceContext.Provider value={{
      ...library, ...nav, data, index, route, add, edit, setMenu, closeEditor: () => setEditor(null),
    }}>
      {route.page === 'nav' ? <Navigator dark={dark} toggleTheme={toggleTheme} /> : <>
      <Sidebar dark={dark} close={dismiss} />
      <main>
        <Header dark={dark} toggleTheme={toggleTheme} open={() => setDrawer(true)} />
        <div className="page">
          {banner}
          <div id="view" aria-live="polite" className={nav.layout}>
            {page === 'sync' ? <Storage /> : page === 'history' ? <History /> :
              page === 'workspaces' ? <Spaces/> : page === 'organize' ? <Organize/> :
              <Bookmarks key={nav.hash} />}
          </div>
        </div>
      </main>
      </>}
      {menu && <BookmarkMenu menu={menu} />}
      {editor && <Editors editor={editor} />}
      <div id="toast" role="status" hidden={!toast}>{toast}</div>
    </WorkspaceContext.Provider>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
