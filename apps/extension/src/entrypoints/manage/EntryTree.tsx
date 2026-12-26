import { useEffect, useMemo, useRef, useState } from 'react'
import { Button, Icon, displayBookmarkUrl } from '@yopo/ui'
import { FIXED, findRows, selectBatch, toggleSelection, type Row, type selectionInfo } from './tree'

type SelectionInfo = ReturnType<typeof selectionInfo>

interface TreeProps {
  rows: Row[]
  source: string
  selected: Set<string>
  setSelected(value: Set<string>): void
  selection: SelectionInfo
  disabled: boolean
}

const labels = { local: '本机', account: '账户', firefox: 'Firefox' }
const pageSize = 200

function Entry({ row, inherited, partial, checked, disabled, folded, toggle, expand }: {
  row: Row
  inherited: boolean
  partial: boolean
  checked: boolean
  disabled: boolean
  folded: boolean
  toggle(): void
  expand?(): void
}) {
  const { item, depth, index, end } = row
  const checkbox = useRef<HTMLInputElement>(null)
  const folder = item.type === 'folder'
  const url = displayBookmarkUrl(item.url)
  const title = displayBookmarkUrl(item.title) || url || '未命名'
  const expandable = folder && end > index + 1 && expand
  useEffect(() => {
    if (checkbox.current) checkbox.current.indeterminate = partial
  }, [partial])
  const note = inherited ? '随文件夹移动' : item.note ||
    (!row.movable ? '只能整组移动或保留在原处' : '')
  const detail = folder ? end - index - 1 + ' 个子项' : url
  return (
    <li className={'tree-row' + (checked ? ' checked' : '')}>
      <span className="indent" style={{ width: Math.min(depth, 8) * 18 }} aria-hidden="true" />
      {expandable
        ? <Button className="fold" aria-label={(folded ? '展开 ' : '收起 ') + title}
            aria-expanded={!folded} onClick={expand}><Icon name="arrow" /></Button>
        : <span className="fold" />}
      <label>
        <input value={item.id} data-id={item.id} type="checkbox" ref={checkbox}
          disabled={disabled || !row.movable || inherited}
          checked={checked} onChange={toggle} aria-label={title} />
        <span className={folder ? 'folder icon' : 'icon'}><Icon name={folder ? 'folder' : 'bookmark'} /></span>
        <span className="node-label">
          <span className="node-title" title={title}>{title}</span>
          <small title={detail}>{detail}</small>
          {note && <small className="annotation">{note}</small>}
        </span>
        {item.scope && <span className="origin">{labels[item.scope]}</span>}
      </label>
    </li>
  )
}

export function EntryTree({ rows, source, selected, setSelected, selection, disabled }: TreeProps) {
  const [search, setSearch] = useState('')
  const [collapsed, setCollapsed] = useState(new Set<string>())
  const [limit, setLimit] = useState(pageSize)
  const { matched, display, searching } = useMemo(
    () => findRows(rows, search, collapsed), [rows, search, collapsed])
  const canSelect = !disabled && rows.some(row =>
    row.movable && matched[row.index] && !selection.covered.has(row.index))
  const matches = searching ? matched.filter(Boolean).length : rows.length
  const list = useRef<HTMLUListElement>(null)
  const toggleGroup = (id: string) => {
    const next = new Set(collapsed)
    if (!next.delete(id)) next.add(id)
    setCollapsed(next)
  }
  return (
    <>
      <label className="search"><Icon name="search" />
        <input type="search" id="search" placeholder="搜索书签、文件夹或网址"
          autoComplete="off" spellCheck={false} value={search} aria-label="搜索书签、文件夹或网址"
          onChange={e => {
            setSearch(e.target.value)
            setLimit(pageSize)
            list.current?.scrollTo({ top: 0 })
          }} />
      </label>
      <div className="toolbar">
        <small>{searching ? '匹配 ' : '共 '}{matches} 项</small>
        <Button id="select-all" disabled={!canSelect}
          onClick={() => setSelected(selectBatch(rows, selected, matched, false))}>
          {searching ? '全选匹配项' : '全选'}
        </Button>
        <Button id="invert" disabled={!canSelect}
          onClick={() => setSelected(selectBatch(rows, selected, matched, true))}>
          {searching ? '反选匹配项' : '反选'}
        </Button>
        <Button id="clear" disabled={disabled || selected.size === 0}
          onClick={() => setSelected(new Set())}>清空选择</Button>
      </div>
      <ul id="tree" ref={list} aria-label="书签和文件夹">
        {display.slice(0, limit).map(row => (
          <Entry key={row.item.id} row={row}
            inherited={selection.covered.has(row.index)}
            partial={selection.partial.has(row.index)}
            checked={selected.has(row.item.id) || selection.covered.has(row.index)}
            disabled={disabled} folded={!searching && collapsed.has(row.item.id)}
            toggle={() => setSelected(toggleSelection(row, rows, selected))}
            expand={searching ? undefined : () => toggleGroup(row.item.id)} />
        ))}
        {limit < display.length && <li className="more">
          <Button onClick={() => setLimit(n => n + pageSize)}>显示更多 · 剩余 {display.length - limit} 项</Button>
        </li>}
        {display.length === 0 && <li className="empty">
          <img src="/icons/128.png" width="58" height="58" alt="" />
          <strong>{searching ? '没有匹配的书签' : source === FIXED ? '没有旧固定项' : '这个空间还没有书签'}</strong>
          <small>{searching ? '请试试其他关键词。' : '可以在上方选择其他来源。'}</small>
        </li>}
      </ul>
    </>
  )
}
