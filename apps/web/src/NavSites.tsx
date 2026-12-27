import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Button, Icon } from '@yopo/ui'
import type { NavigationMeta, NavigationSiteResult, NodeRecord } from '@yopo/protocol'
import { spaceLabel, t } from './i18n'
import { catalog, directories } from './navigationPlan'
import { iconPlan, siteTarget } from './sitePlan'
import { messageOf, client } from './useLibrary'
import { useWorkspace } from './workspace'

type Status = { ok: number; skipped: number; failed: number }
const empty: Status = { ok: 0, skipped: 0, failed: 0 }
const pageSize = 100

export function IconTools({ meta }: { meta: NavigationMeta }) {
  const { data, index, route, closeEditor, refresh, notify } = useWorkspace()
  const [spaceId, setSpace] = useState(route.space?.id ?? index.personal[0]?.id ?? index.publicSpace?.id)
  const [folderId, setFolder] = useState(route.folder?.id ?? '')
  const [offset, setOffset] = useState(0)
  const [consent, setConsent] = useState(false)
  const [running, setRunning] = useState(false)
  const [counts, setCounts] = useState(empty)
  const [error, setError] = useState('')
  const [clearing, setClearing] = useState(false)
  const stop = useRef(false)
  const ref = useRef<HTMLDialogElement>(null)
  const done = counts.ok + counts.skipped + counts.failed
  const started = running || done > 0
  const folders = useMemo(() => spaceId ? index.folders(spaceId) : [], [spaceId, index])
  const plan = useMemo(() => {
    const space = index.bySpace.get(spaceId)
    if (!space) return iconPlan([])
    const scope = { page: 'nav' as const, space, folder: index.byId.get(folderId) }
    // A composed public section is not part of a personal space's request scope.
    const groups = directories(index, scope).filter(group => group.space.id === spaceId)
    return iconPlan(catalog(groups, scope, meta).rows)
  }, [meta, index, spaceId, folderId])
  const total = plan.targets.length
  useLayoutEffect(() => {
    const modal = ref.current!
    modal.showModal()
    return () => {
      stop.current = true
      modal.close()
    }
  }, [])

  function close() {
    stop.current = true
    closeEditor()
    if (started || error || clearing) void refresh(true)
  }

  async function start() {
    if (!consent || running || done >= total) return
    stop.current = false
    setRunning(true)
    setError('')
    try {
      for (let i = done; i < total && !stop.current; i++) {
        const { status } = await client.navigationSite({
          action: 'navigationSite', revision: meta.revision, kind: 'icon', id: plan.targets[i].id, confirmed: true,
        })
        setCounts(old => ({ ...old, [status]: old[status] + 1 }))
      }
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setRunning(false)
    }
  }

  async function clearCache() {
    if (!clearing || running) return
    setRunning(true)
    try {
      await client.navigationClearCache({ action: 'navigationClearCache',
        revision: meta.revision, navigationRevision: meta.navigationRevision })
      notify(t("图标缓存已清除"))
      close()
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setRunning(false)
    }
  }

  return <dialog ref={ref} aria-labelledby="sites-title" className="nav-sites"
    onCancel={e => { e.preventDefault(); if (!running) close() }}>
    <div className="row">
      <h2 id="sites-title">{clearing ? t("清除图标缓存？") : t("补齐缺失图标")}</h2>
      <Button aria-label={t("关闭")} disabled={running} className="icon" onClick={close}><Icon name="close"/></Button>
    </div>
    {clearing ? <>
      <p>{t("清除本机所有空间的自动图标。自选图片、描述和常用排序都会保留。")}</p>
      <div className="inline">
        <Button disabled={running} onClick={() => { setClearing(false); setError('') }}>{t("取消")}</Button>
        <Button disabled={running} className="primary destructive" onClick={clearCache}>{t("确认清除")}</Button>
      </div>
    </> : <>
      <label>{t("空间")}
        <select name="siteSpace" value={spaceId} disabled={started}
          onChange={e => { setSpace(e.target.value); setFolder(''); setOffset(0); setConsent(false); setError('') }}>
          {index.visible.map(space => <option key={space.id} value={space.id}>{spaceLabel(space)}</option>)}
        </select>
      </label>
      <label>{t("文件夹")}
        <select name="siteFolder" value={folderId} disabled={started}
          onChange={e => { setFolder(e.target.value); setOffset(0); setConsent(false); setError('') }}>
          <option value="">{t("整个空间")}</option>
          {folders.map(f => <option key={f.id} value={f.id}>{f.label}</option>)}
        </select>
      </label>
      <div className="move-summary">
        <strong>{t("访问站点")} · {total}　{t("涉及书签")} · {plan.eligible}</strong>
        {!!total && <ul key={offset}>{plan.targets.slice(offset, offset + pageSize).map(site =>
          <li key={site.host}>{site.host} · {site.count}</li>)}</ul>}
        {total > pageSize && <div className="row">
          <Button disabled={!offset} onClick={() => setOffset(offset - pageSize)}>{t("上一页")}</Button>
          <small aria-live="polite">{offset + 1}–{Math.min(offset + pageSize, total)} / {total}</small>
          <Button disabled={offset + pageSize >= total} onClick={() => setOffset(offset + pageSize)}>{t("下一页")}</Button>
        </div>}
        {!!plan.skipped.size && <small>{t("已跳过")} · {[...plan.skipped].map(([reason,n]) => reason + ' × ' + n).join(' · ')}</small>}
      </div>
      <small>{t("仅请求各站的 /favicon.ico，不发送书签路径和参数。网站可看到你的网络地址。相同站点的其他书签也能使用缓存的图标。")}</small>
      {started && <div role="status">
        <progress value={done} max={total}/> {done} / {total}
        <div>{t("已获取")} {counts.ok} · {t("已跳过")} {counts.skipped} · {t("失败")} {counts.failed}</div>
      </div>}
      {!started && !!total && <label className="private-option">
        <input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)}/>
        {t("我同意访问列出的站点获取图标")} ({total})
      </label>}
      <div className="row">
        {!started && <Button className="link" onClick={() => { setClearing(true); setError('') }}>{t("清除图标缓存")}</Button>}
        {!started && data.navigationTransferVersion === 1 &&
          <a href="#sync/navigation" className="link" onClick={close}>{t("导航资料")}</a>}
        {started && !running && <Button onClick={close}>{t("关闭")}</Button>}
        {running ? <Button className="primary" onClick={() => { stop.current = true }}>{t("当前请求后暂停")}</Button> :
          total > done && <Button className="primary" disabled={!consent} onClick={start}>{done ? t("继续") : t("开始获取")}</Button>}
      </div>
    </>}
    {error && <p className="move-error" role="alert">{error}</p>}
  </dialog>
}

export function PagePreview({ node, revision, useDescription, useCover }: {
  node: NodeRecord; revision: number; useDescription(text: string): void; useCover(data: string): void
}) {
  const { reason, url } = siteTarget(node.url)
  const [consent, setConsent] = useState(false)
  const [loading, setLoading] = useState(false)
  const [result, setResult] = useState<NavigationSiteResult>()
  const [error, setError] = useState('')
  async function fetchPreview() {
    if (!url || !consent || loading) return
    setLoading(true)
    setError('')
    try {
      const response = await client.navigationSite({ action: 'navigationSite',
        id: node.id, revision, kind: 'page', confirmed: true })
      if (response.status === 'ok' && (response.description || response.cover)) setResult(response)
      else setError(t("未获取到简介或封面。原有内容保持不变。"))
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setLoading(false)
    }
  }
  return <details className="page-preview">
    <summary>{t("读取网页简介和封面")}</summary>
    {result ? <>
      {result.description && <div>
        <p>{result.description}</p>
        <Button onClick={() => useDescription(result.description!)}>{t("采用简介")}</Button>
      </div>}
      {result.cover && <div>
        <img src={result.cover} alt={t("封面")}/>
        <Button onClick={() => useCover(result.cover!)}>{t("采用封面")}</Button>
      </div>}
      <small>{t("采用后点击保存才会更新卡片。")}</small>
    </> : !url ? <small>{reason}</small> : <>
      <small>{t("将访问以下网页和同源分享图，网站可看到你的网络地址和网页路径。")}</small>
      <p>{url.href}</p>
      <label className="private-option">
        <input type="checkbox" checked={consent} disabled={loading} onChange={e => setConsent(e.target.checked)}/>
        {t("我同意访问上面列出的完整地址")}
      </label>
      <Button disabled={!consent || loading} onClick={fetchPreview}>{loading ? t("处理中…") : t("获取预览")}</Button>
    </>}
    {error && <p role="alert" className="move-error">{error}</p>}
  </details>
}
