import type { Binding, NativeNode, NodeRecord, RootPair, SourceSnapshot, StorageState } from './types.ts'
import type { ScopeIssue } from '@yopo/protocol'
import { boardFrom, childrenOf, equal, requireSafe, rootOptions } from './tree.ts'

export const primary = (b: Binding): Binding => {
  const { peer: _peer, accountOffline: _offline, ...single } = b
  return single
}

export function additionalPair(tree: NativeNode[], b: Binding) {
  if (b.peer || b.scope === 'firefox') return
  const other = b.scope === 'account' ? 'local' : 'account'
  return rootOptions(tree).choices.find(c=>c.scope===other)
}

// Equality is intentionally strict and hierarchical. Never identify a bookmark
// by URL alone, and never delete the user's second copy.
export function signature(node: NativeNode): string {
  function content(n:NativeNode):unknown {
    return [n.title.replaceAll('&#x27;',"'"),n.children?n.children.map(content):n.url]
  }
  return JSON.stringify(content(node))
}

export function overlap(existing: NativeNode[], incoming: NativeNode[]): Set<string> {
  const counts=new Map<string,number>()
  for (const n of existing) {
    const key=signature(n)
    counts.set(key,(counts.get(key)??0)+1)
  }
  const protectedIds=new Set<string>()
  for (const n of incoming) {
    const key=signature(n)
    const count=counts.get(key)??0
    if (count>0) {
      counts.set(key,count-1)
      protectedIds.add(n.id)
    }
  }
  return protectedIds
}

export function managedRoots(board:NativeNode[],b:Binding):NativeNode[] {
  return [b.bar,...b.spaces.map(s=>s.folder)].flatMap(id=>childrenOf(board,id))
}

// During an account change a copied subtree often has new native IDs. Leave
// such additions in place and outside the upload queue. Already mapped nodes
// retain their identities even when the user changes their title or URL.
export function protectCopies(board:NativeNode[],b:Binding):Binding {
  const peer=b.peer!
  if (b.accountOffline) return b
  const known=(s:Binding)=>new Set([...s.fixed,...s.links.map(l=>l.native)])
  const first=known(b),second=known(peer)
  const local=managedRoots(board,b),account=managedRoots(board,peer)
  function verify(nodes:NativeNode[],foreign:Set<string>){
    for(const n of nodes){
      requireSafe(!foreign.has(n.id),'检测到跨来源移动，已停止写入。')
      if(n.children)verify(n.children,foreign)
    }
  }
  verify(local,second)
  verify(account,first)
  function protect(s:Binding,other:NativeNode[],seen:Set<string>) {
    const incoming=childrenOf(board,s.bar).filter(n=>!seen.has(n.id))
    if(!incoming.length)return s
    const duplicates=overlap(other,incoming)
    return duplicates.size ? {...s,fixed:[...s.fixed,...duplicates]} : s
  }
  // For simultaneous new copies keep the local item as the canonical one.
  const main=protect(b,account.filter(n=>second.has(n.id)),first)
  return {...main,peer:protect(peer,local,second)}
}

// Route each logical tree exactly once. New roots belong on the local side;
// new children inherit their parent's physical store, even while it is hidden.
export function partition(b:Binding,rows:NodeRecord[]){
  const byId=new Map(rows.map(n=>[n.id,n]))
  requireSafe(byId.size===rows.length,'服务端书签 ID 重复。')
  const owners=new Map<string,'local'|'account'>()
  for(const link of b.links)owners.set(link.node.id,'local')
  for(const link of b.peer!.links){
    requireSafe(!owners.has(link.node.id),'书签来源映射冲突。')
    owners.set(link.node.id,'account')
  }
  const memo=new Map<string,'local'|'account'>()
  function owner(n:NodeRecord,depth=0):'local'|'account'{
    if(memo.has(n.id))return memo.get(n.id)!
    requireSafe(depth<=128,'书签树层级异常。')
    const stored=owners.get(n.id)
    let result=stored??'local'
    if(n.parentId && n.deletedAt===null){
      const parent=byId.get(n.parentId)
      requireSafe(parent && parent.spaceId===n.spaceId && parent.type==='folder' && parent.deletedAt===null,
        '书签父目录无效。')
      const inherited=owner(parent,depth+1)
      requireSafe(!stored || stored===inherited,'目标文件夹属于另一种书签来源，已停止跨来源写入。')
      result=inherited
    }
    memo.set(n.id,result)
    return result
  }
  const result:{local:NodeRecord[];account:NodeRecord[]}={local:[],account:[]}
  for(const row of rows)result[owner(row)].push(row)
  return result
}

export function snapshotSources(b:Binding,board:NativeNode[],previous?:SourceSnapshot):SourceSnapshot {
  const cut=b.spaces.length+2
  const account=b.accountOffline?previous?.account:board.slice(cut)
  requireSafe(account?.length===cut,'账户书签快照缺失，已停止写入。')
  return {clientId:b.clientId,at:Date.now(),local:board.slice(0,cut),account}
}

export type Presence={issue?:ScopeIssue;offline?:boolean}

// No inference from the Chrome sign-in preference. Treat a partial pair, an
// account replacement, and a clean loss of both account roots differently.
export function inspectUnified(tree:NativeNode[],b:Binding,state:StorageState):Presence {
  const account=b.peer!
  const {choices}=rootOptions(tree)
  const local=choices.find(c=>c.scope==='local')
  const cloud=choices.find(c=>c.scope==='account')
  const issue=(message:string):Presence=>({issue:{
    message,canMigrate:false,localCount:local?.bar.children.length??0,
    fixedCount:b.fixed.length+account.fixed.length,
  }})
  function matches(pair:RootPair | undefined,source:Binding) {
    return pair && pair.bar.id===source.bar && pair.other.id===source.other
  }
  if (!matches(local,b)) return issue('本机目录已改变。已保留两边的映射，恢复原目录后再核对。')
  const visible=tree[0]?.children?.some(n=>n.syncing===true &&
    (n.folderType==='bookmarks-bar'||n.folderType==='other'))
  if (visible && !matches(cloud,account)) return issue('账户目录不完整或身份已改变，已暂停。请核对原账户，避免重复导入。')
  const offline=!visible
  const transition=offline!==Boolean(b.accountOffline)
  const previous=state.sourceSnapshot
  if (transition && (state.job || state.progress || state.missing?.length || state.outbox?.length ||
    previous?.clientId!==b.clientId)) return issue('来源在任务期间改变。已保留任务、快照和离线队列，请先恢复之前的书签来源。')
  try {
    const board=boardFrom(tree,{...b,accountOffline:offline})
    if (transition && previous) {
      const actual=offline?board.slice(0,b.spaces.length+2):board.slice(b.spaces.length+2)
      if (!equal(actual,offline?previous.local:previous.account))
        return issue('来源改变时发现目录或书签变化，已暂停。不会猜测新旧节点的对应关系。')
    }
    if (offline && previous) {
      const known=new Set([...b.fixed,...b.links.map(l=>l.native)])
      const incoming=managedRoots(board,b).filter(n=>!known.has(n.id))
      if (incoming.length && overlap(managedRoots(previous.account,account),incoming).size)
        return issue('本机出现疑似账户书签副本。已保留原件并暂停同步，请先核对。')
    }
    return {offline}
  } catch(error) {
    return issue(error instanceof Error?error.message:'书签目录暂时不可用，已暂停。')
  }
}
