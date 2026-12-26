import { t, spaceLabel, systemMessage } from './i18n.ts'
import { useMemo, useState } from 'react'
import { Button, displayBookmarkUrl, Icon } from '@yopo/ui'
import type { LinkReport, NodeRecord } from '@yopo/protocol'
import { Heading, More } from './common'
import { checkable, cleanupSelection, inspectLibrary } from './organizePlan'
import { messageOf } from './useLibrary'
import { useWorkspace } from './workspace'

const tabs = { duplicate:"重复网址",empty:"空文件夹",check:"链接检查" }
const outcome = {ok:"可访问",broken:"可能失效",unknown:"无法判断",skipped:"已跳过"}
type Mode = keyof typeof tabs
type Outcome = LinkReport['results'][number]

function Inspection({mode}:{mode:Mode}) {
  const {index,edit,data,checkLinks,limit,notify,connectionError,busy}=useWorkspace()
  const {groups,empty,links}=useMemo(()=>inspectLibrary(index),[index])
  const [selected,pick]=useState(new Set<string>())
  const [approved,approve]=useState(false)
  const [checking,setChecking]=useState(false)
  const [report,setReport]=useState(new Map<string,Outcome>())
  const [filter,setFilter]=useState('')
  const total=mode==='check'?links.length:mode==='empty'?empty.length:groups.length
  const labels=useMemo(()=>new Map([...index.byId].map(([id,n])=>
    [id,[spaceLabel(index.bySpace.get(n.spaceId)) || n.spaceId,...index.parents(n).map(row=>row.title)].map(displayBookmarkUrl).join(' / ')])),[index])
  const matches=(n:NodeRecord)=>!filter || [displayBookmarkUrl(n.title),displayBookmarkUrl(n.url),labels.get(n.id)].join(' ').toLowerCase().includes(filter.trim().toLowerCase())
  const found = mode==='duplicate' ? groups.filter(g=>g.some(matches)) : (mode==='empty'?empty:links).filter(matches)
  const chosen=[...selected].map(id=>index.byId.get(id)!)
  const blocked=busy||!!connectionError||checking

  function toggle(id:string) {
    approve(false)
    pick(existing=>{
      const next=new Set(existing)
      if (!next.delete(id))next.add(id)
      return next
    })
  }
  function trash() {
    if(mode==='check')return
    try {
      const names=chosen.slice(0,12).map(n=>labels.get(n.id)+' / '+displayBookmarkUrl(n.title||n.url)).join('、')
      edit({kind:'confirm',title:t("移入回收站？"),submit:t("移入回收站"),
        message:t("已选 ")+selected.size+t(" 项。")+names+(chosen.length>12?'…':'')+t("。此操作可能同步到其他设备，可在回收站恢复。"),
        command:cleanupSelection(index,selected,mode),success:t("已移入回收站")})
    }catch(err){notify(messageOf(err))}
  }
  async function check() {
    if(!approved||!selected.size||selected.size>20||blocked)return
    const ids=[...selected]
    setChecking(true)
    approve(false)
    try {
      const {results}=await checkLinks({action:'checkLinks',ids,revision:data.revision,confirmed:true})
      setReport(existing=>new Map([...existing,...results.map(row=>[row.id,row] as const)]))
      notify(t("已完成本次链接检查。"))
    } catch(err){notify(messageOf(err))}
    finally {setChecking(false)}
  }

  function line(n:NodeRecord) {
    const unavailable=mode==='check'&&!checkable(n.url)
    const result=report.get(n.id)
    const label=displayBookmarkUrl(n.title||n.url)||t("未命名")
    return <label className={'inspect-item'+(selected.has(n.id)?' checked':'')} key={n.id}>
      <input type="checkbox" data-id={n.id} checked={selected.has(n.id)}
        disabled={checking || unavailable || (!selected.has(n.id)&&mode==='check'&&selected.size>=20)}
        onChange={()=>toggle(n.id)}/>
      <span><strong>{label}</strong><small>{labels.get(n.id)}</small>
        {n.url && <small>{displayBookmarkUrl(n.url)}</small>}
      </span>
      {unavailable && <small>{t("不支持检查")}</small>}
      {result && <small className={'link-report '+result.status} title={systemMessage(result.reason || '')}>
        {systemMessage(outcome[result.status])} {result.code??''}
      </small>}
    </label>
  }
  return <>
    <p className="hint">{mode==='duplicate'?t("按完整网址分组，仅勾选要移除的副本。地址中的登录信息会隐藏，标题和目录不会用于自动删除。"):
      mode==='empty'?t("仅列出当前没有可见子项的文件夹。没有勾选的目录不会被更改。"):
      t("勾选要检查的公网 HTTP(S) 地址，每次最多 20 项。跳过本机地址、非标准端口和包含登录信息的网址。结果只供核对，不会自动删除书签。")}</p>
    <div className="inspect-tools row">
      <input type="search" value={filter} onChange={e=>setFilter(e.target.value)} placeholder={t("按标题、路径或网址筛选")}/>
      <div className="inline">
        <small>{t("已选")} {selected.size} {t("项")}</small>
        <Button className="link" disabled={!selected.size||checking} onClick={()=>{pick(new Set());approve(false)}}>{t("清空选择")}</Button>
        {mode!=='check'&&<Button data-act="clean-trash" disabled={blocked||!selected.size} onClick={trash}>
          <Icon name="trash"/>{t("移入回收站")}
        </Button>}
      </div>
    </div>
    {mode==='check'&&chosen.length>0&&<section className="panel link-consent">
      <h3>{t("即将访问的地址")}</h3>
      <ul>{chosen.map(n=><li key={n.id}>{n.url}</li>)}</ul>
      <p>{t("本机程序将向这些网站发送 HEAD 请求，不跟随跳转。网站能看到访问来源、路径和查询参数。若含私人信息，请先取消勾选。")}</p>
      <label><input data-act="approve-links" type="checkbox" disabled={checking} checked={approved} onChange={e=>approve(e.target.checked)}/>
        {t("我同意访问上面列出的完整地址")}</label>
      <div><Button className="primary" data-act="check-links" disabled={!approved||blocked} onClick={check}>
        {checking?t("正在检查…"):t("检查所选网址")}</Button></div>
    </section>}
    {!found.length && <p className="empty">{total?t("没有匹配的条目"):t("没有待整理的条目")}</p>}
    {found.slice(0,limit).map(entry=>Array.isArray(entry)?
      <section key={entry[0].id} className="panel duplicate-set">
        <h3>{t("相同网址 ·")} {entry.length} {t("项")}</h3>{entry.map(line)}
      </section>:line(entry))}
    <More total={found.length}/>
  </>
}

export function Organize() {
  const {data}=useWorkspace()
  const [mode,select]=useState<Mode>('duplicate')
  return <>
    <Heading title={t("整理书签")}/>
    <div className="inline organize-tabs">
      {(Object.keys(tabs) as Mode[]).filter(k=>k!=='check'||data.checkLinksVersion===1).map(key=>
        <Button key={key} data-act={'inspect-'+key} aria-pressed={key===mode} onClick={()=>select(key)}>{systemMessage(tabs[key])}</Button>)}
    </div>
    <Inspection mode={mode} key={mode+'-'+data.revision}/>
  </>
}
