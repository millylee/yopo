import { useState } from 'react'
import type { Space } from '@yopo/protocol'
import { Button, Icon } from '@yopo/ui'
import { Heading, Tool } from './common'
import { spaceIcon } from './library'
import { nextOrder } from './organizePlan'
import { useWorkspace } from './workspace'

export function SpaceMark({space}:{space:Space}) {
  const {index}=useWorkspace()
  const shared = index.publicSpace?.id===space.id
  const tint = space.color ? {color:space.color} : undefined
  return <span className="space-mark" style={tint} aria-hidden="true">
    {space.icon || <Icon name={shared?'bookmark':spaceIcon(space.id)}/>}
    {space.color && <i/>}
  </span>
}

export function Appearance({space}:{space?:Space}){
  const [color,setColor]=useState(space?.color??'')
  const [icon,setIcon]=useState(space?.icon??'')
  return <div className="appearance">
    <label>图标
      <input name="icon" placeholder="输入简短文字或表情符号" value={icon} maxLength={32}
        onChange={e=>setIcon(e.target.value)}/>
    </label>
    <div className="inline">
      {['💼','🏠','🔖','📚','🧭','🎧','🌿'].map(symbol=><Button key={symbol}
        aria-pressed={symbol===icon} onClick={()=>setIcon(symbol)}>{symbol}</Button>)}
      <Button className="link" onClick={()=>setIcon('')}>默认图标</Button>
    </div>
    <div>颜色</div>
    <input type="hidden" name="color" value={color}/>
    <div className="inline">
      {['#6c43dd','#21826f','#1979c6','#c64f23','#bf4081','#765b3f'].map(hex=>
        <Button key={hex} className="swatch" aria-label={hex} onClick={()=>setColor(hex)}
          aria-pressed={color===hex} style={{backgroundColor:hex}}/>)}
      <input type="color" value={color || '#6c43dd'} aria-label="自定义颜色" onChange={e=>setColor(e.target.value)}/>
      <Button className="link" onClick={()=>setColor('')}>默认颜色</Button>
    </div>
    <small>名称随书签库同步，颜色和图标仅保存在本机。</small>
  </div>
}

function SpaceRow({space,position}:{space:Space;position:number}) {
  const { index, data, visit, edit, run, busy }=useWorkspace()
  const fixed=index.publicSpace?.id===space.id
  const last = index.personal.length <= 1
  const count=index.counts.get(space.id)??0
  const update={action:'spacePrefs' as const,spaceId:space.id,revision:data.revision}
  function shift(offset:-1|1){
    void run({...update,order:nextOrder(data.spaces,space.id,offset,index.publicSpace?.id)},'已更新空间顺序')
  }
  function archive(){
    edit({
      kind:'confirm',title:'从常用空间移除？',submit:'移入归档',
      message:'「'+space.name+'」的 '+count+' 条书签将保留。本机列表和搜索会隐藏此空间，已接入的原生目录和同步设置仍保留，可随时从归档恢复。',
      command:{...update,archived:true,confirmed:true},success:'已归档空间',
    })
  }
  return <section className="panel spaces-panel" data-space={space.id}>
    <div className="row">
      <div className="inline">
        <SpaceMark space={space}/>
        <h3>{space.name}</h3>
        <small>{count} 个书签</small>
      </div>
      {fixed ? <small>内置常显</small> : space.archived ?
        <Button data-act="unarchive" disabled={busy} onClick={()=>run({...update,archived:false},'已恢复空间')}>恢复空间</Button> :
        <div className="inline">
          <Button className="icon" aria-label="上移" data-act="space-up" disabled={busy || !position}
            onClick={()=>shift(-1)}><Icon name="up"/></Button>
          <Button className="icon" aria-label="下移" data-act="space-down"
            disabled={busy || position===index.personal.length-1} onClick={()=>shift(1)}><Icon name="down"/></Button>
          <Tool action="edit-space" label="编辑空间" icon="edit" onClick={()=>edit({kind:'space',before:space})}/>
          <Button data-act="archive" title={last?'至少保留一个常用空间':undefined}
            disabled={busy||last} onClick={archive}>归档</Button>
        </div>}
    </div>
    {!space.archived && <div><Button className="link" onClick={()=>visit('space',space.id)}>查看收藏<Icon name="arrow"/></Button></div>}
  </section>
}

export function Spaces() {
  const {index,edit,data}=useWorkspace()
  return <>
    <Heading title="空间管理">
      <Button data-act="new-space" className="primary" onClick={()=>edit({kind:'space'})}><Icon name="plus"/>新建空间</Button>
    </Heading>
    {data.spacePrefsVersion!==1 ? <p>请先升级本地服务。</p> : <>
      <p className="hint">顺序和归档状态仅在本机生效。至少保留一个常用空间。</p>
      {index.publicSpace && <SpaceRow space={index.publicSpace} position={0}/>}
      {index.personal.map((s,i)=><SpaceRow key={s.id} space={s} position={i}/>)}
      {!!index.archived.length && <div className="space-storage-heading">
        <h2>已归档</h2>
        <p className="hint">归档不会删除书签、停止同步或清除远端副本。</p>
        {index.archived.map((s,i)=><SpaceRow key={s.id} space={s} position={i}/>)}
      </div>}
    </>}
  </>
}
