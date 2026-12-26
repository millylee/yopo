import { useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { browser } from 'wxt/browser'
import { BrandLogo, Button, Icon } from '@yopo/ui'
import { PUBLIC_SPACE, type ManagerRequest, type ManagerResponse, type ManagerState, type MovePreview } from '@yopo/protocol'
import { buildRows, FIXED, selectionInfo } from './tree'
import { EntryTree } from './EntryTree'
import { Preview } from './Preview'
import './style.css'

async function request(message: ManagerRequest) {
  const reply: ManagerResponse | undefined = await browser.runtime.sendMessage(message)
  if (!reply) throw new Error('扩展后台未响应，请刷新重试。')
  if ('error' in reply) throw new Error(reply.error)
  return reply.result
}

function defaultSource(state: ManagerState) {
  if (state.items.some(item => item.spaceId === null)) return FIXED
  return state.spaces.find(s => s.id === state.active)?.id ?? state.spaces[0]?.id ?? FIXED
}

function initialTarget(state: ManagerState, source: string) {
  const choices = state.spaces.filter(s => s.id !== source)
  return choices.find(s => s.id === PUBLIC_SPACE)?.id ??
    choices.find(s => s.id === state.active)?.id ?? choices[0]?.id ?? ''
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
  const sources = [{ id: FIXED, name: '旧固定项' }, ...data.spaces]
  const targets = data.spaces.filter(s => s.id !== source)
  const from = sources.find(s => s.id === source)
  const to = targets.find(s => s.id === destination)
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
    if (canPlan) send({ cmd: 'planMove', stamp: data.stamp, ids: roots.map(row => row.item.id), destination })
  }

  function confirm() {
    if (!canPlan || !plan || plan.destination !== destination) return
    send({ cmd: 'applyMove', token: plan.token, confirmed: true })
  }

  return (
    <>
      {data.blocked && <div className="warning" id="blocked" role="status">
        <strong>当前仅可查看</strong>
        <p>{data.blocked}</p>
        <p>请在扩展弹窗中检查书签来源和同步状态。若有未完成的操作，请先恢复任务，再刷新此页。</p>
      </div>}
      {data.spaces.length > 0 && <div className="workspace">
        <section className="collection panel" aria-labelledby="source-title">
          <div className="bar">
            <label htmlFor="source" id="source-title">来源</label>
            <select id="source" value={source} disabled={busy} onChange={e => chooseSource(e.currentTarget.value)}>
              {sources.map(s => (
                <option key={s.id} value={s.id}>{s.name} · {counts.get(s.id) ?? 0} 项</option>
              ))}
            </select>
          </div>
          <EntryTree key={source} rows={rows} selected={selected} setSelected={setSelected}
            selection={selection} source={source} disabled={busy || readOnly} />
        </section>
        <aside className="panel plan">
          <h2>移动到</h2>
          <select id="destination" aria-label="目标空间" disabled={busy || !targets.length}
            value={destination} onChange={e => setDestination(e.currentTarget.value)}>
            {targets.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <p>{!to ? '需要先接入其他空间。' : destination === PUBLIC_SPACE
            ? '公共空间的书签在切换工作、家庭等空间时始终保留在书签栏。'
            : '这些书签将在切换到所选空间时显示。'}</p>
          <div className="summary" aria-live="polite">
            <strong>已选 {roots.length} 项</strong>
            <small>含 {bookmarks} 个书签、{folders} 个文件夹</small>
          </div>
          {source === FIXED && <p>旧固定项尚未由 Yopo 同步。移动后，所选条目会写入 Yopo，并可能同步到坚果云等远端存储。</p>}
          <p>单选子项会将它移到目标空间的根目录。
            文件夹会带上全部内容，包括搜索结果中未显示的子项。</p>
          <Button id="preview-move" className="primary" disabled={!canPlan} onClick={preview}>
            {pending === 'planMove' ? '正在核对…' : '预览移动'}<Icon name="arrow" />
          </Button>
        </aside>
      </div>}
      {plan && from && to && <Preview key={plan.token} plan={plan} source={from.name}
        destination={to.name} roots={roots} busy={busy} onCancel={cancel} onConfirm={confirm} />}
    </>
  )
}

function Manager() {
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
        if (data.kind !== 'movePreview' || data.destination !== message.destination ||
          !data.token || data.roots !== message.ids.length) {
          throw new Error('预览与当前选择不一致，请刷新后重新选择。')
        }
        setPlan(data)
      } else {
        if (data.kind !== 'manager') throw new Error('读取书签失败，请刷新后重试。')
        setState(data)
        setRevision(value => value + 1)
        setPlan(null)
        setNotice(data.notice || (message.cmd === 'applyMove' ? '已完成移动。' : ''))
      }
    } catch (err) {
      // A failed apply response can follow a successful write. Do not resend.
      setPlan(null)
      setError(err instanceof Error ? err.message : '无法完成操作。')
      if (message.cmd === 'applyMove') setState(null)
    } finally {
      setPending(null)
      writing.current = false
    }
  }

  useEffect(() => { void send({ cmd: 'manager' }) }, [])
  return (
    <>
      <header>
        <div className="wrap top">
          <BrandLogo lightSrc="/icons/yopo.svg" darkSrc="/icons/yopo-dark.svg" width={108} alt="Yopo" />
          <Button id="refresh" disabled={busy} onClick={() => send({ cmd: 'manager' })}>
            <Icon name="reload" />刷新
          </Button>
        </div>
      </header>
      <main className="wrap">
        <h1>管理书签</h1>
        <p className="lead">勾选书签或文件夹，选择目标空间，核对预览后再移动。</p>
        {error && <div id="error" className="warning" role="alert">
          <strong>{error}</strong>
          <p>请检查扩展弹窗。若有未完成的任务，请点击“立即同步”或“重试恢复”，再刷新此页核对结果。</p>
        </div>}
        {notice && <p id="notice" role="status">{notice}</p>}
        {pending === 'manager' && <p role="status" id="loading">正在读取书签…</p>}
        {state && <Workspace key={revision} data={state} busy={busy} pending={pending}
          plan={plan} send={send} cancel={() => setPlan(null)} />}
      </main>
    </>
  )
}

createRoot(document.getElementById('root')!).render(<Manager />)
