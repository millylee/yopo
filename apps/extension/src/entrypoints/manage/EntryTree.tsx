import { t } from '../../i18n'
import { messageText } from '../../presentation'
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

const labels = () => ({
  local: t('本机', '本機', 'Local'),
  account: t('账户', '帳戶', 'Account'),
  firefox: 'Firefox',
})
const pageSize = 200

function Entry({
  row,
  inherited,
  partial,
  checked,
  disabled,
  folded,
  toggle,
  expand,
}: {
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
  const title = displayBookmarkUrl(item.title) || url || t('未命名', '未命名', 'Untitled')
  const expandable = folder && end > index + 1 && expand
  useEffect(() => {
    if (checkbox.current) checkbox.current.indeterminate = partial
  }, [partial])
  const note = inherited
    ? t('随文件夹移动', '隨資料夾移動', 'Moves with its folder')
    : item.note ||
      (!row.movable
        ? t('只能整组移动或保留在原处', '只能整組移動或保留在原處', 'Move the entire group or leave it in place')
        : '')
  const detail = folder ? end - index - 1 + t(' 个子项', ' 個子項目', end - index === 2 ? ' descendant' : ' descendants') : url
  return (
    <li className={'tree-row' + (checked ? ' checked' : '')}>
      <span className="indent" style={{ width: Math.min(depth, 8) * 18 }} aria-hidden="true" />
      {expandable ? (
        <Button
          className="fold"
          aria-label={(folded ? t('展开 ', '展開 ', 'Expand ') : t('收起 ', '收合 ', 'Collapse ')) + title}
          aria-expanded={!folded}
          onClick={expand}
        >
          <Icon name="arrow" />
        </Button>
      ) : (
        <span className="fold" />
      )}
      <label>
        <input
          value={item.id}
          data-id={item.id}
          type="checkbox"
          ref={checkbox}
          disabled={disabled || !row.movable || inherited}
          checked={checked}
          onChange={toggle}
          aria-label={title}
        />
        <span className={folder ? 'folder icon' : 'icon'}>
          <Icon name={folder ? 'folder' : 'bookmark'} />
        </span>
        <span className="node-label">
          <span className="node-title" title={title}>
            {title}
          </span>
          <small title={detail}>{detail}</small>
          {note && <small className="annotation">{messageText(note)}</small>}
        </span>
        {item.scope && <span className="origin">{labels()[item.scope]}</span>}
      </label>
    </li>
  )
}

export function EntryTree({ rows, source, selected, setSelected, selection, disabled }: TreeProps) {
  const [search, setSearch] = useState('')
  const [collapsed, setCollapsed] = useState(new Set<string>())
  const [limit, setLimit] = useState(pageSize)
  const { matched, display, searching } = useMemo(
    () => findRows(rows, search, collapsed),
    [rows, search, collapsed],
  )
  const canSelect =
    !disabled && rows.some((row) => row.movable && matched[row.index] && !selection.covered.has(row.index))
  const matches = searching ? matched.filter(Boolean).length : rows.length
  const list = useRef<HTMLUListElement>(null)
  const toggleGroup = (id: string) => {
    const next = new Set(collapsed)
    if (!next.delete(id)) next.add(id)
    setCollapsed(next)
  }
  return (
    <>
      <label className="search">
        <Icon name="search" />
        <input
          type="search"
          id="search"
          placeholder={t('搜索书签、文件夹或网址', '搜尋書籤、資料夾或網址', 'Search bookmarks, folders or URLs')}
          autoComplete="off"
          spellCheck={false}
          value={search}
          aria-label={t('搜索书签、文件夹或网址', '搜尋書籤、資料夾或網址', 'Search bookmarks, folders or URLs')}
          onChange={(e) => {
            setSearch(e.target.value)
            setLimit(pageSize)
            list.current?.scrollTo({ top: 0 })
          }}
        />
      </label>
      <div className="toolbar">
        <small>
          {searching ? t('匹配 ', '符合 ', 'Matches ') : t('共 ', '共 ', 'Total ')}
          {matches} {t('项', '項', (matches)===1?'item':'items')}
        </small>
        <Button
          id="select-all"
          disabled={!canSelect}
          onClick={() => setSelected(selectBatch(rows, selected, matched, false))}
        >
          {searching ? t('全选匹配项', '全選符合項目', 'Select matches') : t('全选', '全選', 'Select all')}
        </Button>
        <Button
          id="invert"
          disabled={!canSelect}
          onClick={() => setSelected(selectBatch(rows, selected, matched, true))}
        >
          {searching ? t('反选匹配项', '反選符合項目', 'Invert matches') : t('反选', '反選', 'Invert')}
        </Button>
        <Button id="clear" disabled={disabled || selected.size === 0} onClick={() => setSelected(new Set())}>
          {t('清空选择', '清除選取', 'Clear')}
        </Button>
      </div>
      <ul id="tree" ref={list} aria-label={t('书签和文件夹', '書籤與資料夾', 'Bookmarks and folders')}>
        {display.slice(0, limit).map((row) => (
          <Entry
            key={row.item.id}
            row={row}
            inherited={selection.covered.has(row.index)}
            partial={selection.partial.has(row.index)}
            checked={selected.has(row.item.id) || selection.covered.has(row.index)}
            disabled={disabled}
            folded={!searching && collapsed.has(row.item.id)}
            toggle={() => setSelected(toggleSelection(row, rows, selected))}
            expand={searching ? undefined : () => toggleGroup(row.item.id)}
          />
        ))}
        {limit < display.length && (
          <li className="more">
            <Button onClick={() => setLimit((n) => n + pageSize)}>
              {t('显示更多 · 剩余 ', '顯示更多 · 剩餘 ', 'Show more · Remaining ')}
              {display.length - limit} {t('项', '項', (display.length - limit)===1?'item':'items')}
            </Button>
          </li>
        )}
        {display.length === 0 && (
          <li className="empty">
            <img src="/icons/128.png" width="58" height="58" alt="" />
            <strong>
              {searching
                ? t('没有匹配的书签', '沒有符合的書籤', 'No matching bookmarks')
                : source === FIXED
                  ? t('没有旧固定项', '沒有舊固定項目', 'No private pins')
                  : t('这个空间还没有书签', '這個空間尚無書籤', 'No bookmarks in this space')}
            </strong>
            <small>
              {searching
                ? t('请试试其他关键词。', '請試試其他關鍵字。', 'Try another keyword.')
                : t('可以在上方选择其他来源。', '可以在上方選擇其他來源。', 'Choose a different source above.')}
            </small>
          </li>
        )}
      </ul>
    </>
  )
}
