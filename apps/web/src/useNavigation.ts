import { useCallback, useEffect, useLayoutEffect, useState } from 'react'
import type { Layout } from './library'
import type { Visit } from './workspace'

const pageSize = 100

export function useNavigation(onNavigate: () => void) {
  const [hash, setHash] = useState(location.hash)
  const [query, updateQuery] = useState('')
  const [limit, setLimit] = useState(pageSize)
  const [layout, updateLayout] = useState<Layout>(() =>
    localStorage.getItem('yopo.layout') === 'list' ? 'list' : 'grid')

  function setQuery(value: string) {
    setLimit(pageSize)
    updateQuery(value)
  }

  const changeView = useCallback(() => {
    setHash(location.hash)
    updateQuery('')
    setLimit(pageSize)
    onNavigate()
    window.scrollTo(0, 0)
  }, [onNavigate])

  useEffect(() => {
    window.addEventListener('hashchange', changeView)
    return () => window.removeEventListener('hashchange', changeView)
  }, [changeView])

  const visit: Visit = (page, spaceId, folderId) => {
    const next = '#' + [page, spaceId, folderId].filter(Boolean).join('/')
    if (location.hash === next) changeView()
    else location.hash = next
  }

  function globalSearch() {
    history.pushState(null, '', '#all')
    setHash('#all')
    setLimit(pageSize)
    onNavigate()
  }

  function setLayout(mode: Layout) {
    updateLayout(mode)
    localStorage.setItem('yopo.layout', mode)
  }

  return { hash, visit, query, setQuery, globalSearch, layout, setLayout, limit, more: () => setLimit(n => n + pageSize) }
}

const media = matchMedia('(prefers-color-scheme: dark)')

export function useTheme() {
  const [dark, setDark] = useState(() => {
    const preference = localStorage.getItem('yopo.theme')
    return preference ? preference === 'dark' : media.matches
  })

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  }, [dark])

  useEffect(() => {
    const onChange = (event: MediaQueryListEvent) => {
      if (!localStorage.getItem('yopo.theme')) setDark(event.matches)
    }
    media.addEventListener('change', onChange)
    return () => media.removeEventListener('change', onChange)
  }, [])

  function toggleTheme() {
    setDark(!dark)
    localStorage.setItem('yopo.theme', dark ? 'light' : 'dark')
  }
  return { dark, toggleTheme }
}
