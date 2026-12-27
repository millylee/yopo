import { t, spaceLabel, systemMessage, locale } from './i18n.ts'
import { useState } from 'react'
import { Button, Icon } from '@yopo/ui'
import type { Credentials, Space, SpaceSync, StorageKind, SyncConfig, WebCommand } from '@yopo/protocol'
import { Dialog, field, Heading, Tool } from './common'
import { formatTime, storageURL, spaceIcon } from './library'
import { useWorkspace } from './workspace'
import { NavTransfer } from './NavTransfer'

const providers: Record<StorageKind, string> = { webdav: 'WebDAV', s3: 'S3', local: "仅本地" }
const modeLabels = { local: "仅本地", inherit: "跟随默认设置", custom: "独立配置" }
type Provider = StorageKind | 'inherit'

function target(c: SyncConfig) {
  return providers[c.kind] + '　' + c.endpoint + (c.kind === 's3' ? ' · ' + c.bucket : '')
}

function SyncStatus({ config, automatic }: { config: SyncConfig; automatic: boolean }) {
  if (config.kind === 'local') return null
  const pending = config.dirty || !config.lastSync
  const label = config.conflict ? t("等待解决冲突") : config.error ? t("同步异常") :
    !config.lastSync && !automatic ? t("未启动") : pending ? t("待同步") : t("已同步")
  return <span className={config.conflict || config.error || pending ? 'state dirty' : 'state'}>{label}</span>
}

function SyncDetails({ config }: { config: SyncConfig }) {
  return <>
    {config.kind !== 'local' && config.lastSync != null && <p>{t("上次同步")}　{formatTime(config.lastSync)}</p>}
    {config.error && <p className="failure">{systemMessage(config.error)}</p>}
  </>
}

function SharedStorage() {
  const { data: { defaultSync: shared, syncPaused }, index, edit, run, notify } = useWorkspace()
  const enabled = shared.kind !== 'local'
  const nutstoreRoot = shared.kind === 'webdav' && !shared.lastSync &&
    shared.endpoint === 'https://dav.jianguoyun.com/dav/'
  const conflicts = index.inherited.filter(s => index.config(s.id).conflict).length
  const file = shared.kind === 's3' ? 'yopo/v1/yopo.library.json' : 'yopo-library.json'

  function prepareNutstore() {
    edit({
      kind: 'confirm', title: t("使用坚果云 Yopo 文件夹？"), submit: t("使用并同步"),
      message: t("将在 /dav/ 下创建或使用 Yopo 文件夹，并将默认存储改为 /dav/Yopo/。此文件夹可能在其他设备同步。已有书签库会先做合并检查。"),
      command: { action: 'prepareNutstore' }, success: t("已切换到 Yopo 文件夹，正在验证同步。"),
    })
  }
  function sync() {
    notify(t("正在同步默认存储…"))
    void run({ action: 'syncDefault' }, t("已刷新默认同步状态"))
  }
  return (
    <section className="panel default-storage">
      <div className="row">
        <h2><Icon name="sync" />{t("默认存储")}</h2>
        {conflicts > 0 ? <span className="state dirty">{conflicts} {t("个空间待核对")}</span> :
          enabled ? <SyncStatus config={shared} automatic /> : <span className="muted">{t("未开启")}</span>}
      </div>
      <p>{t("配置一次 WebDAV 或 S3，即可自动同步现有和新建的空间。其他设备连接同一位置后会自动发现这些空间。")}</p>
      {enabled && <p className="destination">{target(shared)} · {file}</p>}
      <p>{index.inherited.length} {t("个空间跟随默认设置。仅本地和独立配置的空间不受影响。")}</p>
      <SyncDetails config={shared} />
      {nutstoreRoot && <p>{t("坚果云根目录用于管理同步文件夹。请将书签库放在 Yopo 子目录中。")}</p>}
      <div className="inline">
        {nutstoreRoot && <Button data-act="prepare-nutstore" className="primary" onClick={prepareNutstore}>
          <Icon name="folder" />{t("使用 Yopo 子目录")}
        </Button>}
        <Button data-act="default-config" className={enabled ? '' : 'primary'} onClick={() => edit({ kind: 'storage' })}>
          <Icon name={enabled ? 'edit' : 'plus'} />{enabled ? t("更改默认存储") : t("配置默认存储")}
        </Button>
        {enabled && !nutstoreRoot && <Button data-act="default-sync" disabled={syncPaused} className="primary" onClick={sync}>
          <Icon name="reload" />{t("同步所有默认空间")}
        </Button>}
      </div>
    </section>
  )
}

function SpacePanel({ space }: { space: Space }) {
  const { index, edit, notify, copy, run, data } = useWorkspace()
  const cfg = index.config(space.id)
  const custom = cfg.mode === 'custom'

  function sync() {
    notify(t("正在同步…"))
    void run({ action: 'sync', spaceId: space.id }, t("同步完成"))
  }
  function resolve(choice: 'local' | 'remote') {
    const local = choice === 'local'
    const label = local ? t("采用本地版本") : t("采用远端版本")
    const effect = local ? t("远端的不同内容将被覆盖") : t("本地冲突条目会被远端内容覆盖")
    edit({
      kind: 'confirm', title: label + (locale()==='en'?'?':'？'), submit: label,
      message: t("空间「") + spaceLabel(space) + t("」将以") + (local ? t("本地") : t("远端")) + t("完整版本解决冲突。") + effect +
        t("。请先核对两端并备份，其他设备也会收到此变更。"),
      command: { action: 'sync', spaceId: space.id, revision: data.revision, resolve: choice },
      success: t("已处理冲突"),
    })
  }
  return (
    <section className="panel">
      <div className="row">
        <h3><Icon name={spaceIcon(space.id)} />{spaceLabel(space)}</h3>
        <div className="inline">
          <span className="storage-mode">{systemMessage(modeLabels[cfg.mode])}</span>
          <SyncStatus config={cfg} automatic={!custom} />
        </div>
      </div>
      {custom && <p>{target(cfg)}</p>}
      <SyncDetails config={cfg} />
      <div className="row">
        <div className="inline">
          <Button data-act="config" data-id={space.id} onClick={() => edit({ kind: 'storage', space })}>
            {t("更改设置")}
          </Button>
          {cfg.kind !== 'local' && <Button data-act="sync-now" disabled={data.syncPaused} data-id={space.id} onClick={sync}>
            <Icon name="reload" />{custom && !cfg.lastSync ? t("首次同步") : t("立即同步")}
          </Button>}
          {cfg.conflict && !data.syncPaused && <>
            {data.retention && <Button className="primary" data-act="review-conflict" data-id={space.id}
              onClick={() => edit({kind:'conflict',space})}>{t("逐项核对")}</Button>}
            <Button data-act="resolve-local" data-id={space.id} onClick={() => resolve('local')}>{t("采用本地版本")}</Button>
            <Button data-act="resolve-remote" data-id={space.id} onClick={() => resolve('remote')}>{t("采用远端版本")}</Button>
          </>}
          {!data.syncPaused && data.retention && cfg.mode === 'local' && data.defaultSync.kind !== 'local' &&
            space.id !== index.publicSpace?.id && <Button data-act="remote-copy" data-id={space.id}
              onClick={() => edit({kind:'remoteCopy',space})}>{t("核对远端副本")}</Button>}
        </div>
        <div className="inline muted">
          ID · {space.id}
          <Tool action="copy-space" target={space.id} label={t("复制空间 ID")} icon="copy" onClick={() => copy(space.id)} />
        </div>
      </div>
    </section>
  )
}

export function Storage() {
  const { data, refresh, run, busy } = useWorkspace()
  const pending = data.sync.filter(c=>c.kind!=='local' && (c.dirty || !c.lastSync)).length
  const issues = data.sync.filter(c=>c.error || c.conflict).length
  const last = Math.max(data.defaultSync.lastSync ?? 0, ...data.sync.map(c=>c.lastSync ?? 0))
  return (
    <>
      <Heading title={t("同步设置")}>
        {data.syncPaused !== undefined && <Button data-act="toggle-sync" disabled={busy}
          onClick={()=>run({action:'preferences',syncPaused:!data.syncPaused},
            data.syncPaused ? t("已继续远端同步") : t("已暂停远端同步"))}>
          {data.syncPaused ? t("继续远端同步") : t("暂停远端同步")}
        </Button>}
        <Button data-act="refresh" onClick={() => refresh(true)}><Icon name="reload" />{t("刷新状态")}</Button>
      </Heading>
      <div className="sync-overview">
        <div><small>{t("最近成功同步")}</small><strong>{last?formatTime(last):t("暂无记录")}</strong></div>
        <div><small>{t("待同步空间")}</small><strong>{pending}</strong></div>
        <div><small>{t("异常或冲突")}</small><strong>{issues}</strong></div>
      </div>
      {data.syncPaused && <p className="public-note" role="status">{t("远端同步已暂停。你仍可在本机整理书签，恢复后将继续同步。")}</p>}
      <SharedStorage />
      {data.navigationTransferVersion === 1 && <NavTransfer/>}
      <div className="space-storage-heading">
        <h2>{t("空间设置")}</h2>
        <p className="hint">{t("可将私人空间设为仅本地，或给某个空间单独指定存储。更改设置不会删除旧位置的远端数据。")}</p>
      </div>
      {data.spaces.map(space => <SpacePanel key={space.id} space={space} />)}
    </>
  )
}

type ProviderFieldsProps = {
  kind: Provider
  space?: Space
  current?: SpaceSync
}

function ProviderFields({ kind, space, current }: ProviderFieldsProps) {
  const { data: { defaultSync }, index: { inherited } } = useWorkspace()
  if (kind === 'local') {
    const text = space ? t("此空间不会加入默认同步。此前单独设置的存储连接也会停用。") :
      t("跟随默认设置的空间将停止同步。独立配置的空间不受影响。")
    return <p className="hint">{text}{t("本地和远端现有数据都会保留。")}</p>
  }
  if (kind === 'inherit') {
    return <>
      <p className="hint">{defaultSync.kind === 'local' ? t("默认存储尚未开启。开启后，此空间将自动加入同步。") :
        <>{t("此空间将自动与默认存储同步。")}<br />{target(defaultSync)}</>}</p>
      {current?.mode === 'custom' && <p className="hint">{t("原来的独立连接将被替换，原远端文件仍保留。")}</p>}
    </>
  }

  // An inherited directory is never a standalone file. Do not copy its credentials.
  const source = !space ? defaultSync : current?.mode === 'custom' ? current : undefined
  const saved = kind === source?.kind ? source : undefined
  const s3 = kind === 's3'
  const label = s3 ? t("服务根地址") : space ? t("文件地址") : t("已有目录地址")
  const hint = s3 ? 'https://s3.example.com' :
    space ? 'https://nas.example.com/yopo/' + space.id + '.json' : 'https://nas.example.com/yopo/'
  return (
    <>
      <label>{label}
        <input required type="url" name="endpoint" defaultValue={saved?.endpoint} placeholder={hint} />
        {!s3 && <small>{space ? t("请填独立的 JSON 文件地址，确保父目录已存在。") :
          t("请填已存在的目录，Yopo 将在其中读写 yopo-library.json。")}</small>}
      </label>
      {s3 && <>
        <label>{t("存储桶")}<input required name="bucket" defaultValue={saved?.bucket} />
          <small>{t("对象路径为 yopo/v1/")}{space?.id ?? 'yopo.library'}.json</small>
        </label>
        <label>{t("区域")}<input required name="region" defaultValue={saved?.region || 'us-east-1'} /></label>
      </>}
      <label>{s3 ? 'Access Key ID' : t("用户名")}
        <input required name="username" autoComplete="off" defaultValue={saved?.username} />
      </label>
      <label>{s3 ? 'Secret Access Key' : t("密码")}
        <input name="password" autoComplete="new-password" type="password" required placeholder={t("保存配置时需要重新填写")} />
      </label>
      {space ? <p className="hint">{t("仅此空间使用该存储。保存后手动执行首次同步，再由后台自动同步。更改设置不会删除原远端数据。")}</p> :
        <div className="sync-scope">
          <strong>{inherited.length} {t("个空间将自动同步")}</strong>
          {inherited.length > 0 && <div className="scope-names">{inherited.map(s => spaceLabel(s)).join(locale()==='en'?', ':'、')}</div>}
          <p className="hint">{t("新建空间默认加入。若要排除某个空间，请先在空间设置中选择“仅本地”。已单独配置的空间继续使用原存储。")}</p>
        </div>}
    </>
  )
}

export function StorageEditor({ space }: { space?: Space }) {
  const { data: { defaultSync }, index } = useWorkspace()
  const current = space ? index.config(space.id) : undefined
  const enabled = defaultSync.kind !== 'local'
  const [kind, setKind] = useState<Provider>(() => {
    if (!current) return enabled ? defaultSync.kind : 'webdav'
    return current.mode === 'inherit' ? 'inherit' : current.kind
  })
  const title = space ? t("同步设置 · ") + spaceLabel(space) : t("默认存储")
  const save = kind === 'local' ? (space ? t("仅在本机保存") : t("关闭默认同步")) :
    kind === 'inherit' ? (enabled ? t("加入默认同步") : t("跟随默认设置")) :
      space ? t("保存独立配置") : t("保存并自动同步")
  function prepare(form: FormData) {
    const credentials: Credentials = {
      endpoint: field(form, 'endpoint'), bucket: field(form, 'bucket'), region: field(form, 'region'),
      username: field(form, 'username'), password: String(form.get('password') ?? ''),
    }
    if (kind === 'webdav' || kind === 's3') {
      const url = storageURL(credentials.endpoint ?? '')
      if (!url || url.search || url.hash) throw new Error(t("请使用完整地址，不要附带凭据、查询参数或片段。"))
    }
    let command: WebCommand
    if (space) command = { action: 'configure', spaceId: space.id, kind, ...credentials }
    else {
      if (kind === 'inherit') throw new Error(t("请选择默认存储方式。"))
      command = { action: 'configureDefault', kind, ...credentials }
    }
    const success = kind === 'local' ? (space ? t("此空间仅在本机保存") : t("已关闭默认同步")) :
      kind === 'inherit' ? t("已恢复跟随默认设置") :
        space ? t("独立配置已保存，请点击首次同步。") : t("默认设置已保存，将在后台自动同步。")
    return { command, success }
  }
  return (
    <Dialog title={title} save={save} prepare={prepare}>
      <label>{t("存储方式")}
        <select id="provider-kind" name="kind" value={kind} onChange={e => setKind(e.target.value as Provider)}>
          {space && <option value="inherit">{t("跟随默认设置")}</option>}
          {space && <option value="local">{t("仅本地")}</option>}
          <option value="webdav">{space ? t("独立配置 WebDAV") : 'WebDAV'}</option>
          <option value="s3">{space ? t("独立配置 S3") : t("S3 兼容存储")}</option>
          {!space && <option value="local">{t("关闭默认同步")}</option>}
        </select>
      </label>
      <div id="provider"><ProviderFields key={kind} kind={kind} space={space} current={current} /></div>
    </Dialog>
  )
}
