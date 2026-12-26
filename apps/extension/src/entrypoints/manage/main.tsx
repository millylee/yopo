import { initializeLocale, t } from '../../i18n'
import { spaceLabel, messageText, usePageLocale } from '../../presentation'
import { useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { browser } from 'wxt/browser'
import { BrandLogo, Button, Icon } from '@yopo/ui'
import {
  PUBLIC_SPACE,
  type ManagerRequest,
  type ManagerResponse,
  type ManagerState,
  type MovePreview,
} from '@yopo/protocol'
import { buildRows, FIXED, selectionInfo } from './tree'
import { EntryTree } from './EntryTree'
import { Preview } from './Preview'
import './style.css'

async function request(message: ManagerRequest) {
  const reply: ManagerResponse | undefined = await browser.runtime.sendMessage(message)
  if (!reply)
    throw new Error(
      t(
        '扩展后台未响应，请刷新重试。',
        '擴充功能背景程序沒有回應，請重新整理。',
        'The extension did not respond. Refresh and retry.',
      ),
    )
  if ('error' in reply) throw new Error(reply.error)
  return reply.result
}

function defaultSource(state: ManagerState) {
  if (state.items.some((item) => item.spaceId === null)) return FIXED
  return state.spaces.find((s) => s.id === state.active)?.id ?? state.spaces[0]?.id ?? FIXED
}

function initialTarget(state: ManagerState, source: string) {
  const choices = state.spaces.filter((s) => s.id !== source)
  return (
    choices.find((s) => s.id === PUBLIC_SPACE)?.id ??
    choices.find((s) => s.id === state.active)?.id ??
    choices[0]?.id ??
    ''
  )
}

interface WorkspaceProps {
  data: ManagerState
  busy: boolean
  pending: ManagerRequest['cmd'] | null
  plan: MovePreview | null
  cancel(): void
  send(message: ManagerRequest): void
}

function Workspace({ data, busy, pending, plan, cancel, send }: WorkspaceProps) {
  const [source, setSource] = useState(() => defaultSource(data))
  const [destination, setDestination] = useState(() => initialTarget(data, source))
  const [selected, setSelected] = useState(new Set<string>())
  const rows = useMemo(() => buildRows(data.items, source), [data.items, source])
  const selection = useMemo(() => selectionInfo(rows, selected), [rows, selected])
  const sources = [{ id: FIXED, name: t('旧固定项', '舊固定項目', 'Private pins') }, ...data.spaces]
  const targets = data.spaces.filter((s) => s.id !== source)
  const from = sources.find((s) => s.id === source)
  const to = targets.find((s) => s.id === destination)
  const { roots, bookmarks, folders } = selection
  const readOnly = Boolean(data.blocked)
  const canPlan = to && roots.length > 0 && !readOnly && !busy
  const counts = useMemo(() => {
    const totals = new Map<string, number>()
    for (const item of data.items) {
      const key = item.spaceId ?? FIXED
      totals.set(key, (totals.get(key) ?? 0) + 1)
    }
    return totals
  }, [data.items])

  function chooseSource(id: string) {
    setSource(id)
    setSelected(new Set())
    setDestination(initialTarget(data, id))
  }

  function preview() {
    // The worker validates against a fresh tree. Submit only explicitly chosen
    // roots, never their implicit descendants or any unselected legacy pins.
    if (canPlan) send({ cmd: 'planMove', stamp: data.stamp, ids: roots.map((row) => row.item.id), destination })
  }

  function confirm() {
    if (!canPlan || !plan || plan.destination !== destination) return
    send({ cmd: 'applyMove', token: plan.token, confirmed: true })
  }

  return (
    <>
      {data.blocked && (
        <div className="warning" id="blocked" role="status">
          <strong>{t('当前仅可查看', '目前僅供檢視', 'Read only')}</strong>
          <p>{messageText(data.blocked)}</p>
          <p>
            {t(
              '请在扩展弹窗中检查书签来源和同步状态。若有未完成的操作，请先恢复任务，再刷新此页。',
              '請在擴充功能中檢查書籤來源與同步狀態。若有未完成的操作，請先還原工作，再重新整理此頁。',
              'Check the bookmark source and sync status in the popup. Resume any pending operation, then refresh this page.',
            )}
          </p>
        </div>
      )}
      {data.spaces.length > 0 && (
        <div className="workspace">
          <section className="collection panel" aria-labelledby="source-title">
            <div className="bar">
              <label htmlFor="source" id="source-title">
                {t('来源', '來源', 'Source')}
              </label>
              <select
                id="source"
                value={source}
                disabled={busy}
                onChange={(e) => chooseSource(e.currentTarget.value)}
              >
                {sources.map((s) => (
                  <option key={s.id} value={s.id}>
                    {spaceLabel(s)} · {counts.get(s.id) ?? 0} {t('项', '項', (counts.get(s.id) ?? 0)===1?'item':'items')}
                  </option>
                ))}
              </select>
            </div>
            <EntryTree
              key={source}
              rows={rows}
              selected={selected}
              setSelected={setSelected}
              selection={selection}
              source={source}
              disabled={busy || readOnly}
            />
          </section>
          <aside className="panel plan">
            <h2>{t('移动到', '移動至', 'Move to')}</h2>
            <select
              id="destination"
              aria-label={t('目标空间', '目標空間', 'Destination')}
              disabled={busy || !targets.length}
              value={destination}
              onChange={(e) => setDestination(e.currentTarget.value)}
            >
              {targets.map((s) => (
                <option key={s.id} value={s.id}>
                  {spaceLabel(s)}
                </option>
              ))}
            </select>
            <p>
              {!to
                ? t('需要先接入其他空间。', '需要先連接其他空間。', 'Connect another space first.')
                : destination === PUBLIC_SPACE
                  ? t(
                      '公共空间的书签在切换工作、家庭等空间时始终保留在书签栏。',
                      '公共空間的書籤在切換工作、家庭等空間時始終保留在書籤列。',
                      'Shared bookmarks stay on the toolbar when you switch spaces.',
                    )
                  : t(
                      '这些书签将在切换到所选空间时显示。',
                      '這些書籤會在切換至所選空間時顯示。',
                      'These bookmarks appear when you switch to the selected space.',
                    )}
            </p>
            <div className="summary" aria-live="polite">
              <strong>
                {t('已选 ', '已選擇 ', 'Selected ')}
                {roots.length} {t('项', '項', (roots.length)===1?'item':'items')}
              </strong>
              <small>
                {t('含 ', '含 ', 'Includes ')}
                {bookmarks} {t('个书签、', '個書籤、', bookmarks === 1 ? 'bookmark and ' : 'bookmarks and ')}
                {folders} {t('个文件夹', '個資料夾', folders === 1 ? 'folder' : 'folders')}
              </small>
            </div>
            {source === FIXED && (
              <p>
                {t(
                  '旧固定项尚未由 Yopo 同步。移动后，所选条目会写入 Yopo，并可能同步到坚果云等远端存储。',
                  '舊固定項目尚未由 Yopo 同步。移動後，所選項目會寫入 Yopo，並可能同步到堅果雲等遠端儲存空間。',
                  'These private pins have not been synced. Moving them adds them to Yopo and may sync them to Nutstore or another provider.',
                )}
              </p>
            )}
            <p>
              {t(
                '单选子项会将它移到目标空间的根目录。 文件夹会带上全部内容，包括搜索结果中未显示的子项。',
                '單選子項目會將它移至目標空間的根目錄。資料夾會帶上全部內容，包括搜尋結果中未顯示的子項目。',
                'Selecting a child moves it to the destination root. Folders include all descendants, even those hidden by the search.',
              )}
            </p>
            <Button id="preview-move" className="primary" disabled={!canPlan} onClick={preview}>
              {pending === 'planMove'
                ? t('正在核对…', '正在核對…', 'Checking…')
                : t('预览移动', '預覽移動', 'Preview move')}
              <Icon name="arrow" />
            </Button>
          </aside>
        </div>
      )}
      {plan && from && to && (
        <Preview
          key={plan.token}
          plan={plan}
          source={spaceLabel(from)}
          destination={spaceLabel(to)}
          roots={roots}
          busy={busy}
          onCancel={cancel}
          onConfirm={confirm}
        />
      )}
    </>
  )
}

function Manager() {
  usePageLocale(() => t('管理书签', '管理書籤', 'Manage bookmarks'))
  const [state, setState] = useState<ManagerState | null>(null)
  const [revision, setRevision] = useState(0)
  const [plan, setPlan] = useState<MovePreview | null>(null)
  const [pending, setPending] = useState<ManagerRequest['cmd'] | null>('manager')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const writing = useRef(false)
  const busy = pending !== null

  async function send(message: ManagerRequest) {
    if (writing.current) return
    writing.current = true
    setPending(message.cmd)
    setError('')
    setNotice('')
    try {
      const data = await request(message)
      if (message.cmd === 'planMove') {
        if (
          data.kind !== 'movePreview' ||
          data.destination !== message.destination ||
          !data.token ||
          data.roots !== message.ids.length
        ) {
          throw new Error(
            t(
              '预览与当前选择不一致，请刷新后重新选择。',
              '預覽與目前選擇不一致，請重新整理後再選。',
              'Selection changed. Refresh and select again.',
            ),
          )
        }
        setPlan(data)
      } else {
        if (data.kind !== 'manager')
          throw new Error(
            t(
              '读取书签失败，请刷新后重试。',
              '無法讀取書籤，請重新整理後再試。',
              'Cannot read bookmarks. Refresh and retry.',
            ),
          )
        setState(data)
        setRevision((value) => value + 1)
        setPlan(null)
        setNotice(
          data.notice || (message.cmd === 'applyMove' ? t('已完成移动。', '已完成移動。', 'Move complete.') : ''),
        )
      }
    } catch (err) {
      // A failed apply response can follow a successful write. Do not resend.
      setPlan(null)
      setError(
        err instanceof Error
          ? err.message
          : t('无法完成操作。', '無法完成操作。', 'Could not complete this action.'),
      )
      if (message.cmd === 'applyMove') setState(null)
    } finally {
      setPending(null)
      writing.current = false
    }
  }

  useEffect(() => {
    void send({ cmd: 'manager' })
  }, [])
  return (
    <>
      <header>
        <div className="wrap top">
          <BrandLogo lightSrc="/icons/yopo.svg" darkSrc="/icons/yopo-dark.svg" width={108} alt="Yopo" />
          <Button id="refresh" disabled={busy} onClick={() => send({ cmd: 'manager' })}>
            <Icon name="reload" />
            {t('刷新', '重新整理', 'Refresh')}
          </Button>
        </div>
      </header>
      <main className="wrap">
        <h1>{t('管理书签', '管理書籤', 'Manage bookmarks')}</h1>
        <p className="lead">
          {t(
            '勾选书签或文件夹，选择目标空间，核对预览后再移动。',
            '勾選書籤或資料夾，選擇目標空間，核對預覽後再移動。',
            'Choose bookmarks or folders, select a space and review before moving.',
          )}
        </p>
        {error && (
          <div id="error" className="warning" role="alert">
            <strong>{messageText(error)}</strong>
            <p>
              {t(
                '请检查扩展弹窗。若有未完成的任务，请点击“立即同步”或“重试恢复”，再刷新此页核对结果。',
                '請檢查擴充功能。若有未完成的工作，請點擊「立即同步」或「重試還原」，再重新整理此頁。',
                'In the popup, choose Sync now or Retry recovery, then refresh this page.',
              )}
            </p>
          </div>
        )}
        {notice && (
          <p id="notice" role="status">
            {notice}
          </p>
        )}
        {pending === 'manager' && (
          <p role="status" id="loading">
            {t('正在读取书签…', '正在讀取書籤…', 'Loading bookmarks…')}
          </p>
        )}
        {state && (
          <Workspace
            key={revision}
            data={state}
            busy={busy}
            pending={pending}
            plan={plan}
            send={send}
            cancel={() => setPlan(null)}
          />
        )}
      </main>
    </>
  )
}

initializeLocale().then(() => createRoot(document.getElementById('root')!).render(<Manager />))
