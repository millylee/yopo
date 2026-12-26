import { t } from './i18n.ts'
import type { NodeRecord, Space, WebCommand } from '@yopo/protocol'
import { apply, bookmarkLink, type Index } from './library.ts'

export function nextOrder(spaces:Space[],id:string,offset:-1|1,publicId?:string) {
  const items = spaces.filter(s=>s.id !== publicId)
  const visible = items.filter(s=>!s.archived)
  const pos = visible.findIndex(s=>s.id===id)
  const other = visible[pos+offset]
  if (pos<0 || !other) throw new Error(t("空间已变化，请刷新后重试。"))
  return items.map(s=>s.id===id?other.id:s.id===other.id?id:s.id)
}

export function inspectLibrary(index:Index) {
  const duplicates = new Map<string, NodeRecord[]>()
  const empty: NodeRecord[]=[]
  const links: NodeRecord[]=[]
  for(const node of index.byId.values()){
    if(node.deletedAt!==null || index.bySpace.get(node.spaceId)?.archived) continue
    if(node.type==='folder'){
      if(index.branch(node.spaceId,node.id).length===0)empty.push(node)
      continue
    }
    links.push(node)
    // Preserve the whole address, including login information, fragment and
    // query. Identical display labels are never a basis for deleting copies.
    const key=bookmarkLink(node.url)?.href
    if(!key)continue
    const group=duplicates.get(key)??[]
    group.push(node)
    duplicates.set(key,group)
  }
  const groups=[...duplicates.values()].filter(group=>group.length>1)
  return {links,empty,groups}
}

export function cleanupSelection(index:Index, picked: ReadonlySet<string>, mode:'duplicate'|'empty',
  at=Date.now()):WebCommand {
  if(!picked.size)throw new Error(t("请选择要移入回收站的条目。"))
  const {groups,empty}=inspectLibrary(index)
  if(mode==='duplicate'&&groups.some(group=>group.every(n=>picked.has(n.id))))
    throw new Error(t("每组重复网址请至少保留一份。"))
  const allowed=(mode==='duplicate'?groups.flat():empty).filter(n=>picked.has(n.id))
  if(allowed.length!==picked.size)throw new Error(t("书签已经变化，请重新核对。"))
  return apply(allowed.map(before=>({before,after:{...before,deletedAt:at}})))
}

// Client-side eligibility is only a convenience. The daemon must check all
// resolved IPs, enforce port restrictions, and never follow redirects.
export function checkable(value:string) {
  const url=bookmarkLink(value)
  if(!url || url.username || url.password || url.port) return false
  const host=url.hostname.toLowerCase().replace(/\.$/,'')
  if(url.hostname.endsWith('.') || !host.includes('.') || host.includes(':') || /^\d+\.\d+\.\d+\.\d+$/.test(host)) return false
  return !/(^|\.)(localhost|local|internal|home|lan|invalid|test|onion|arpa|example)$/.test(host)
}
