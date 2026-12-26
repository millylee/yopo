import { t, spaceLabel, systemMessage } from './i18n.ts'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Button, displayBookmarkUrl } from '@yopo/ui'
import type { CleanupPreview, NodeRecord, PreviewCommand, PreviewResult, Resolution, SnapshotInfo, Space } from '@yopo/protocol'
import { Dialog } from './common'
import { formatTime } from './library'
import { cleanupCommand, recordPath, recoveryStats, resolutionCommand, retentionDays } from './recoveryPlan'
import { useWorkspace } from './workspace'
import { messageOf } from './useLibrary'

function usePreview<C extends PreviewCommand>(command: C) {
  const { preview, data } = useWorkspace()
  const [attempt, reset] = useState(0)
  const [result, setResult] = useState<PreviewResult<C>>()
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    preview(command).then(value => {
      if (!live) return
      if (value.revision !== data.revision) setError(t("书签库已变化，请关闭窗口并刷新后重试。"))
      else setResult(value)
    }, err => { if (live) setError(messageOf(err)) })
    return () => { live = false }
  }, [command, attempt, data.revision, preview])
  const loading = error ? <div className="move-error" role="alert">{error}
    <Button onClick={() => { setError(''); reset(n=>n+1) }}>{t("重试")}</Button></div> :
    !result ? <p className="hint" role="status">{t("正在读取差异…")}</p> : null
  return { result, loading }
}

function Paged<T>({ items, children }: {items: T[]; children: (item: T) => ReactNode}) {
  const [limit, setLimit] = useState(40)
  return items.length === 0 ? null : <div className="diff-list">
    {items.slice(0, limit).map(children)}
    {items.length > limit && <Button onClick={() => setLimit(n=>n+40)}>{t("显示更多 · 剩余")} {items.length - limit} {t("项")}</Button>}
  </div>
}

function RecordView({ node, tree, space }: {
  node: NodeRecord | null; tree: ReadonlyMap<string, NodeRecord>; space: string
}) {
  if (!node) return <span className="muted">{t("此版本中没有该项")}</span>
  return <div className="diff-record">
    <small>{[space,...recordPath(node, tree)].map(displayBookmarkUrl).join(' / ')}</small>
    <strong>{displayBookmarkUrl(node.title || node.url) || t("未命名")}</strong>
    {node.url && <small>{displayBookmarkUrl(node.url)}</small>}
    <small>{node.deletedAt !== null ? t("回收站") : node.type === 'folder' ? t("文件夹") : t("书签")} {t("· 排序值")} {node.sort}</small>
  </div>
}

function patched(tree: Map<string, NodeRecord>, records: {id:string; value:NodeRecord|null}[]) {
  const result = new Map(tree)
  for (const {id,value} of records) {
    if (value) result.set(id,value)
    else result.delete(id)
  }
  return result
}

export function RestoreEditor({ snapshot }: {snapshot: SnapshotInfo}) {
  const { index } = useWorkspace()
  const request = useMemo(() => ({action:'previewRestore' as const,snapshotId:snapshot.id}),[snapshot.id])
  const {result,loading} = usePreview(request)
  const stats = result && recoveryStats(result)
  const updated = useMemo(() => patched(index.byId,result?.changes.map(n=>({id:n.id,value:n.after})) ?? []),[index,result])
  const name = (id:string) => spaceLabel(index.bySpace.get(id)) || id
  const nextNames = new Map(result?.spaces.map(s=>[s.id,s.after]))
  return <Dialog title={t("恢复整个书签库？")} save={t("恢复快照")} destructive disabled={!result}
    prepare={() => {
      if (!result) throw new Error(t("请先核对恢复范围。"))
      return {command:{action:'restore', snapshotId:snapshot.id, revision:result.revision}, success:t("已恢复快照")}
    }}>
    <p>{t("将恢复到")} {formatTime(snapshot.createdAt)} {t("的版本。之后添加的书签会进入回收站，恢复前会先保存当前快照。更改可能同步到其他设备。")}</p>
    {loading}
    {result && stats && <div className="diff-grid">
      <p className="diff-summary" data-testid="restore-counts">{t("恢复")} {stats.restored} {t("· 更新")} {stats.updated} {t("· 移入回收站")} {stats.trashed} {t("· 空间改名")} {stats.renamed}</p>
      {!result.changes.length && !result.spaces.length && <p>{t("与当前书签库内容一致。")}</p>}
      {result.spaces.map(s => <p key={s.id}>{s.before} → {s.after}</p>)}
      <Paged items={result.changes}>{c => <div className="diff-pair" key={c.id}>
        <div><b>{t("当前")}</b><RecordView node={c.before} tree={index.byId} space={c.before ? name(c.before.spaceId) : ''}/></div>
        <div><b>{t("恢复后")}</b><RecordView node={c.after} tree={updated} space={nextNames.get(c.after.spaceId) ?? name(c.after.spaceId)}/></div>
      </div>}</Paged>
    </div>}
  </Dialog>
}

export function CleanupEditor({ initial }: {initial: number}) {
  const {preview} = useWorkspace()
  const [input,setInput] = useState(String(initial))
  const [result,setResult] = useState<CleanupPreview>()
  const [approved,setApproved] = useState(false)
  const [loading,setLoading] = useState(false)
  const [error,setError] = useState('')
  async function check() {
    if (loading) return
    setError('')
    setResult(undefined)
    setApproved(false)
    setLoading(true)
    try { setResult(await preview({action:'previewCleanup',days:retentionDays(input)})) }
    catch(err){setError(messageOf(err))}
    finally{setLoading(false)}
  }
  return <Dialog title={t("备份与清理")} save={result?.days===0?t("停用清理"):t("保存并清理")}
    destructive disabled={!result || loading || !approved}
    prepare={() => {
      if(!result) throw new Error(t("请先预览。"))
      return {command:cleanupCommand(result,input,approved), success:t("已更新保留策略")}
    }}>
    <label>{t("保留天数")}
      <input name="days" type="number" inputMode="numeric" min={0} max={3650} required disabled={loading}
        value={input} onChange={e=>{setInput(e.target.value);setResult(undefined);setApproved(false);setError('')}} />
    </label>
    <p className="hint">{t("填 0 停用按天清理，自动快照仍保留最近 30 份。开启后保留全部初次备份、每个配置文件最近的切换备份、手动快照和最新自动快照。压缩日志正文后仍保留版本号与去重摘要。")}</p>
    <Button data-act="preview-cleanup" disabled={loading} onClick={check}>{loading?t("正在读取…"):t("预览清理范围")}</Button>
    {error && <p role="alert" className="move-error">{error}</p>}
    {result && <>
      <p className="diff-summary">{t("将移除")} {result.backups} {t("份原生备份和")} {result.snapshots} {t("份自动快照，压缩")} {result.operations} {t("条操作日志。")}</p>
      <label className="private-option"><input name="approved" type="checkbox" checked={approved}
        onChange={e=>setApproved(e.target.checked)}/>{t("已核对范围，确认更改保留策略")}</label>
    </>}
  </Dialog>
}

function VersionChoice({value, onChoose, left, right}:{
  value?:Resolution; onChoose:(choice:Resolution)=>void; left:ReactNode; right:ReactNode
}) {
  return <div className="diff-pair">
    {(['local','remote'] as const).map(choice=><Button key={choice} aria-pressed={value===choice}
      data-choice={choice} onClick={()=>onChoose(choice)}>
      <b>{choice==='local'?t("本地"):t("远端")}{value===choice && ' ✓'}</b>
      {choice==='local'?left:right}
    </Button>)}
  </div>
}

export function ConflictEditor({ space }: {space: Space}) {
  const {index}=useWorkspace()
  const request=useMemo(()=>({action:'previewConflict' as const,spaceId:space.id}),[space.id])
  const {result,loading}=usePreview(request)
  const [choices,setChoices]=useState(new Map<string,Resolution>())
  const [name,setName]=useState<Resolution>()
  const remote=useMemo(()=>patched(index.byId,result?.items.map(c=>({id:c.id,value:c.remote}))??[]),[index,result])
  const rename=result && result.localName!==result.remoteName
  const remaining=(result?.items.length??0)-choices.size+Number(!!rename&&!name)
  return <Dialog title={t("逐项核对 · ")+spaceLabel(space)} save={t("合并并同步")} disabled={!result || remaining>0}
    prepare={()=>{
      if(!result)throw new Error(t("请先核对差异。"))
      return {command:resolutionCommand(space.id,result,choices,name),success:t("已合并并同步")}
    }}>
    <p>{t("点击每项要保留的版本。选择缺失项会将对应的另一份移到回收站。确认前请核对父目录与子项是否一致，结果将同步到其他设备。")}</p>
    {loading}
    {result && <div className="diff-grid">
      <div className="row">
        <strong role="status">{t("还需选择")} {remaining} {t("项")}</strong>
        <div className="inline">
          {(['local','remote'] as const).map(c=><Button key={c} onClick={()=>{
            setName(c); setChoices(new Map(result.items.map(i=>[i.id,c])))
          }}>{c==='local'?t("全选本地"):t("全选远端")}</Button>)}
        </div>
      </div>
      {rename && <VersionChoice value={name} onChoose={setName} left={result.localName} right={result.remoteName}/>}
      <Paged items={result.items}>{item=><VersionChoice key={item.id} value={choices.get(item.id)}
        onChoose={choice=>setChoices(old=>new Map(old).set(item.id,choice))}
        left={<RecordView node={item.local} tree={index.byId} space={result.localName}/>}
        right={<RecordView node={item.remote} tree={remote} space={result.remoteName}/>}/>}</Paged>
    </div>}
  </Dialog>
}

export function RemoteCopyEditor({ space }: {space: Space}) {
  const request=useMemo(()=>({action:'previewRemoteCopy' as const,spaceId:space.id}),[space.id])
  const {result,loading}=usePreview(request)
  const [approved,setApproved]=useState(false)
  const tree=useMemo(()=>new Map(result?.nodes.map(n=>[n.id,n])),[result])
  return <Dialog title={t("核对远端副本 · ")+spaceLabel(space)} save={t("移除远端副本")} destructive disabled={!result?.canRemove || !approved}
    prepare={()=>{
      if(!result?.canRemove||!approved)throw new Error(t("请先核对远端副本。"))
      return {command:{action:'removeRemoteCopy',spaceId:space.id,revision:result.revision,token:result.token,confirmed:true},success:t("已移除默认库中的远端副本")}
    }}>
    <p>{t("请先将其他设备上的此空间也改为仅本地，否则可能暂停同步或再次上传。本操作仅移除默认库中此空间的内容，保留本机书签、独立文件和存储服务的历史版本。")}</p>
    {loading}
    {result && <div className="diff-grid">
      <p>{result.location}</p>
      {result.lastSync!==null&&<small>{t("上次同步")}　{formatTime(result.lastSync)}</small>}
      <p className="diff-summary">{result.name} · {result.bookmarks} {t("个书签 ·")} {result.folders} {t("个文件夹 · 回收站")} {result.trashed} {t("项")}</p>
      {result.reason&&<p role="status">{systemMessage(result.reason)}</p>}
      <Paged items={result.nodes}>{n=><RecordView key={n.id} node={n} tree={tree} space={result.name}/>}</Paged>
      {result.canRemove&&<label className="private-option"><input name="approved" type="checkbox" checked={approved}
        onChange={e=>setApproved(e.target.checked)}/>{t("已核对其他设备和远端副本，确认移除")}</label>}
    </div>}
  </Dialog>
}
