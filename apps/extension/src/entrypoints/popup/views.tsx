import { Button, displayBookmarkUrl, Icon } from '@yopo/ui';
import { t } from '../../i18n'
import { useState } from 'react';
import type { MigrationPreview, PopupRequest, Preview, Scope, Status } from '@yopo/protocol';

type Actions = { send: (message: PopupRequest) => void };

const sourceLabel: Record<Scope, string> = {
  local: '本机书签',
  account: '账户书签',
  firefox: 'Firefox 书签',
};

const shortLabel: Record<Scope, string> = {
  local: '本机',
  account: '账户',
  firefox: 'Firefox',
};

export function Welcome({ send, hostVersion }: Actions & { hostVersion: string }) {
  return (
    <section id="welcome">
      <div className="hero" aria-hidden="true">
        <img src="/icons/128.png" width="76" height="76" alt="" />
      </div>
      <h1>让书签栏跟着空间切换</h1>
      <p>工作和家庭各有一套书签。切换后，其他空间的书签仍能在浏览器中搜索到。</p>
      <Button id="preview" className="primary" onClick={() => send({ cmd: 'preview' })}>
        连接服务并预览
      </Button>
      <small>预览不会修改书签。</small>
      <div id="host-check">
        <span role="status">{hostVersion ? '已连接本机程序 ' + hostVersion : '已安装 Yopo 本机程序？'}</span>
        <Button id="check-host" className="text" onClick={() => send({ cmd: 'checkHost' })}>
          {hostVersion ? '重新检测' : '检测连接'}
        </Button>
      </div>
    </section>
  );
}

export function Setup({ preview, send }: Actions & { preview: Preview }) {
  const { scope, choices, items, spaces, token, total, joining } = preview;
  const [active, setActive] = useState((joining ? preview.active : spaces[0]?.id) ?? '');
  const [selected, setSelected] = useState(() => new Set<string>());
  const [consent, setConsent] = useState(false);
  const eligible = items.filter(item => item.allowed && !item.protected);
  const protectedCount = items.filter(item => item.protected).length;
  const all = selected.size === eligible.length;
  const sources = new Set([scope, ...choices.map(choice => choice.scope)]);
  for (const item of items) if (item.scope) sources.add(item.scope);
  const account = sources.has('account');
  const firefox = sources.has('firefox');
  const canBind = spaces.some(space => space.id === active) && (!firefox || sources.size === 1) &&
    (!(account || firefox) || consent);
  function toggle(id: string) {
    setSelected(previous => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  function bind() {
    if (!canBind) return;
    send({
      cmd: 'bind', token, active,
      allowAccount: account && consent,
      allowFirefox: firefox && consent,
      selected: eligible.filter(item => selected.has(item.id)).map(item => item.id),
    });
  }
  return (
    <section id="setup">
      <h1>{joining ? '接入新增书签' : '接入书签栏'}</h1>
      <label className="scope-row">{joining ? '当前空间' : '初始空间'}
        <select id="active" value={active} disabled={joining} onChange={e => setActive(e.target.value)}>
          {spaces.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </label>
      <input id="scope" type="hidden" value={scope} />
      <div className="source-counts">
        {choices.map(choice => (
          <span key={choice.scope} data-source={choice.scope} className="source-badge">
            {sourceLabel[choice.scope]} · {choice.count} 项
          </span>
        ))}
      </div>
      <p id="summary">{joining
        ? '已接入的空间保持不变。请核对新增书签，重叠内容不会重复导入。'
        : <>将创建 Yopo 目录，接入 {spaces.length} 个空间的 {total} 个条目。</>}</p>
      <div className="row caption">
        <h2>导入到{joining ? '当前' : '初始'}空间 · {selected.size} 项</h2>
        {eligible.length > 0 &&
          <Button className="text" onClick={() => setSelected(new Set(all ? [] : eligible.map(n => n.id)))}>
            {all ? '取消全选' : '全选可导入项'}
          </Button>}
      </div>
      {items.length > 0
        ? <p className="entry-note">勾选文件夹会导入全部子项，网址内的用户名和密码也会一同保存和同步。未勾选项只固定在栏内，可稍后通过“管理书签”转入。</p>
        : <p className="entry-note">当前没有需要导入的书签。</p>}
      <div id="entries" className="items">
        {items.map(item => (
          <label key={item.id} title={displayBookmarkUrl(item.title)} data-protected={item.protected || undefined}>
            <input type="checkbox" value={item.id} disabled={!item.allowed || item.protected}
              checked={selected.has(item.id)} onChange={() => toggle(item.id)} />
            {!firefox && <span className="source-badge" data-source={item.scope ?? scope}>
              {shortLabel[item.scope ?? scope]}
            </span>}
            <span className="entry-title">{displayBookmarkUrl(item.title)}</span>
            {(item.protected || !item.allowed) && <span className="protected">
              {item.protected ? '疑似副本' : '仅固定'}
            </span>}
          </label>
        ))}
      </div>
      {protectedCount > 0 && <p className="entry-note" id="protected-summary">
        {protectedCount} 个条目与已有内容完全相同。Yopo 会保留这些疑似副本，不导入、不上传、不删除。
      </p>}
      {!joining && <p className="entry-note">启用后，接入空间会写入浏览器。新书签会加入当前空间。</p>}
      {(account || firefox) && (
        <div className="notice" id={account ? 'account-warning' : 'firefox-warning'}>
          <p>{firefox
            ? 'Yopo 无法识别 Firefox Sync 的状态。若已开启书签同步，所有空间的书签和切换操作都可能同步到其他设备。'
            : '浏览器可能把账户书签和切换操作同步到其他设备。建议只在一台设备接管这套账户书签。'}
            设置为仅本地的空间也可能受影响。
          </p>
          <label>
            <input id={account ? 'allow-account' : 'allow-firefox'} type="checkbox" checked={consent}
              onChange={e => setConsent(e.target.checked)} />
            {firefox ? '我同意 Yopo 读写 Firefox 书签' : '我同意 Yopo 读写账户书签'}
          </label>
        </div>
      )}
      <div className="row actions">
        <Button id="cancel" onClick={() => send({ cmd: 'status' })}>取消</Button>
        <Button id="bind" className="primary" disabled={!canBind} onClick={bind}>
          {joining ? '备份并接入' : '备份并启用'}
        </Button>
      </div>
    </section>
  );
}

function ExportButton({ onExport }: { onExport: () => void }) {
  return (
    <Button id="export" title="备份可能包含私人网址，请妥善保管" onClick={onExport}>
      导出备份
    </Button>
  );
}

type RecoveryActions = Actions & { onExport: () => void };

function ScopeWarning({ issue, send }: Actions & { issue: NonNullable<Status['scopeIssue']> }) {
  const token = issue.reconnectToken;
  function reconnect() {
    if (token && window.confirm('确认这是之前使用的同一 Google 账户？只重新关联目录，不移动或上传书签。关联后仍暂停。')) {
      send({ cmd:'reconnectAccount', token, confirmed:true });
    }
  }
  return (
    <div className="notice" id="scope-warning" role="alert">
      <h2>书签来源已改变</h2>
      <p>{issue.message}</p>
      <p>本机书签栏有 {issue.localCount} 个顶层条目，原绑定有 {issue.fixedCount} 个固定项。</p>
      {token ? <p>重新出现的账户目录与上次记录的内容、层级及顺序一致。请确认账户身份后再关联。</p> :
        !issue.canMigrate && <p>请先导出备份，检查原账户和书签目录，再重新检查。</p>}
      <div className="row">
        {token && <Button id="reconnect-account" className="primary" onClick={reconnect}>重新关联账户</Button>}
        {issue.canMigrate && (
          <Button id="migration-preview" className="primary" onClick={() => send({ cmd: 'previewLocal' })}>
            预览迁移到本机
          </Button>
        )}
        <Button id="recheck" onClick={() => send({ cmd: 'status' })}>重新检查</Button>
      </div>
    </div>
  );
}

export function LocalMigration({ preview, send, onExport }: RecoveryActions & { preview: MigrationPreview }) {
  const [confirmed, setConfirmed] = useState(false);
  const { localCount, fixedCount, restoreCount, managedCount, spaceCount, backupAt } = preview;
  function migrate() {
    if (confirmed) send({ cmd: 'migrateLocal', token: preview.token, confirmed: true });
  }
  return (
    <section id="migration">
      <div className="row caption">
        <h1>迁移到本机书签</h1>
        <ExportButton onExport={onExport} />
      </div>
      <p>请先核对本机目录和备份，再决定是否继续。</p>
      <dl className="migration-counts">
        <div><dt>本机书签栏</dt><dd>{localCount} 个顶层条目</dd></div>
        <div><dt>原账户固定项</dt><dd>{fixedCount} 个顶层条目</dd></div>
        <div><dt>从备份新增</dt><dd>{restoreCount} 个顶层条目</dd></div>
        {backupAt != null && <div><dt>备份时间</dt><dd>{new Date(backupAt).toLocaleString('zh-CN')}</dd></div>}
      </dl>
      <p>{restoreCount > 0
        ? '将从本机备份补回固定项及其子项，保留已恢复的内容。'
        : localCount > 0 ? '保留本机现有条目，不重复导入原账户固定项。' : '本次不会新增固定项。'}
        固定项只保存在本机，Yopo 不会将其上传到远端存储。
      </p>
      <p>将重建本机 Yopo 目录，迁移后仍暂停。请先核对书签，再点“继续”，从本机服务同步 {spaceCount} 个空间的 {managedCount} 个托管条目。</p>
      <div className="notice">
        <p>再次开启 Google 书签同步可能产生重复，请先核对本机和账户书签。</p>
        <label>
          <input id="allow-migration" type="checkbox" checked={confirmed}
            onChange={e => setConfirmed(e.target.checked)} />
          我已核对预览，同意改用本机书签
        </label>
      </div>
      <div className="row actions">
        <Button id="cancel" onClick={() => send({ cmd: 'status' })}>取消</Button>
        <Button id="migrate" className="primary" disabled={!confirmed} onClick={migrate}>
          确认迁移并保持暂停
        </Button>
      </div>
    </section>
  );
}

// Folder labels can themselves contain a URL. Keep userinfo out of visible
// paths and tooltips, including when the URL follows a space or folder name.
function reviewText(value: string) {
  return value.replace(/https?:\/\/\S+/gi, displayBookmarkUrl);
}

function NativeReviewPanel({ review, locked, send }: Actions & {
  review: NonNullable<Status['review']>; locked: boolean;
}) {
  const [confirmed, setConfirmed] = useState(false);
  const [limit, setLimit] = useState(50);
  const { kind, items, folders, bookmarks, token, reason } = review;
  const misplaced = kind === 'misplaced';
  const [destination, setDestination] = useState(review.destinations?.some(s=>s.id===review.active)?review.active:'');
  const target = review.destinations?.find(s => s.id === destination);
  const targetPath = target && destination !== review.active
    ? target.name + (destination === 'public' ? ' / 书签栏' : ' / 根目录') : undefined;
  const canKeep = misplaced && review.canKeep === true;
  const disabled = locked || !token || !items.length;
  const ready = confirmed && !disabled;

  function resolve(choice: 'apply' | 'keep') {
    if (!ready || !(choice === 'apply' ? review.canApply && (!misplaced || destination) : canKeep)) return;
    // A failed reply may follow a successful write. Always ask again on retry.
    setConfirmed(false);
    send({ cmd: 'resolveNative', choice, token, confirmed: true,
      ...(misplaced && choice === 'apply' ? {destination} : {}) });
  }

  return (
    <section id="native-review" data-kind={kind} aria-labelledby="native-review-heading">
      <h2 id="native-review-heading">{misplaced ? '有书签存入了管理目录' : '确认跨空间移动'}</h2>
      <p id="native-review-count">共 {bookmarks} 个书签、{folders} 个文件夹</p>
      {misplaced && review.destinations && <select id="native-review-target" aria-label="误存书签的目标空间"
        disabled={disabled || !review.canApply} value={destination}
        onChange={e => { setConfirmed(false); setDestination(e.target.value); }}>
        {!destination && <option value="">{t('请选择目标空间','請選擇目標空間','Choose destination')}</option>}
        {review.destinations.map(s => <option key={s.id} value={s.id}>
          {s.name}{s.id === review.active ? '（当前空间）' : ''}
        </option>)}
      </select>}
      <ul id="native-review-list" tabIndex={0} aria-label="待核对条目与移动路径">
        {items.slice(0, limit).map((item, i) => (
          <li key={i}>
            <strong><bdi>{reviewText(item.title) || '未命名'}</bdi></strong>
            <span><bdi>{reviewText(item.from)}</bdi> → <bdi>{reviewText(targetPath ?? item.to)}</bdi></span>
          </li>
        ))}
        {limit < items.length && (
          <li><Button className="text" onClick={() => setLimit(limit + 50)}>
            显示更多 · 剩余 {items.length - limit} 项
          </Button></li>
        )}
      </ul>
      {misplaced ? (
        <p>确认后整批加入所选空间。{canKeep &&
          '选择「留在本机存档」会移到同一书签来源的「本机存档」，已在存档中的条目保留原位。Yopo 不同步存档。'}</p>
      ) : (
        <p>确认后将按新位置更新空间。要取消，请在浏览器中移回原处，再点「立即同步」。</p>
      )}
      <p>同步会包含完整网址及其中的用户名和密码。
        {canKeep ? '即使留在存档，Google 或 Firefox Sync 也可能将它们同步到其他设备。'
          : '浏览器也可能将改动同步到其他设备。'}</p>
      {reason && <p id="native-review-reason" role="status">{reviewText(reason)}</p>}
      <label>
        <input id="native-review-confirm" type="checkbox" checked={confirmed}
          disabled={disabled || (!review.canApply && !canKeep)}
          onChange={e => setConfirmed(e.currentTarget.checked)} />
        我已核对条目、目标和同步范围
      </label>
      <div className="row">
        {misplaced && <Button id="native-review-keep" disabled={!ready || !canKeep}
          onClick={() => resolve('keep')}>留在本机存档</Button>}
        <Button id="native-review-apply" className="primary" disabled={!ready || !review.canApply || (misplaced && !destination)}
          onClick={() => resolve('apply')}>{misplaced ? '加入所选空间' : '确认移动并同步'}</Button>
      </div>
    </section>
  );
}

export function Manage({ state, send, onExport, onManage, migrated }: RecoveryActions & {
  state: Status; migrated: boolean; onManage: () => void;
}) {
  const { spaces = [], newSpaces, active, scope, count, fixedCount, pending, job, paused, missing, lastSync, scopeIssue, review } = state;
  const blocked = Boolean(scopeIssue);
  const reviewLocked = Boolean(blocked || paused || job || pending || state.accountOffline);
  const choices = [...spaces, ...newSpaces];
  const bound = new Set(spaces.map(s => s.id));
  function approve() {
    if (window.confirm('确认将这 ' + missing.length + ' 个缺失节点移入 Yopo 回收站？此操作可能同步到其他设备。')) {
      send({ cmd: 'sync', approved: missing.map(n => n.id) });
    }
  }

  return (
    <section id="manage">
      <div className="row caption">
        <h1>书签栏空间</h1>
        <small id="count">{count ?? 0} 个托管条目{fixedCount != null && ' · ' + fixedCount + ' 个旧固定项'}</small>
      </div>
      <p id="bound-scope">{state.unified ? '本机和账户书签' : sourceLabel[scope]}
        {(scope === 'account' || state.unified) && !blocked && !state.accountOffline && ' · 切换可能同步到其他设备'}
        {scope === 'firefox' && ' · 无法识别 Firefox Sync 状态'}
      </p>
      {scopeIssue && <ScopeWarning issue={scopeIssue} send={send} />}
      {!blocked && state.accountOffline && (
        <p id="source-unavailable" role="status">
          账户书签暂不可见，已保留映射和备份，不会复制到本机。仍可切换本机书签，托管内容可在导航页查看。
        </p>
      )}
      {!blocked && state.additionalSource && (
        <div id="source-available">
          <p>检测到{sourceLabel[state.additionalSource]}。{paused ? '继续后可预览接入。' :
            '接入后一起切换空间，重叠内容不会重复导入。'}</p>
          <Button id="source-preview" disabled={paused || Boolean(job || review)} onClick={() => send({ cmd: 'previewAdditional' })}>
            接入新增书签
          </Button>
        </div>
      )}
      {migrated && scope === 'local' && paused && !blocked && (
        <div id="migration-done" role="status">
          已改用本机书签，仍处于暂停状态。核对书签后，请手动点击“继续”同步托管条目。
        </div>
      )}
      {review && <NativeReviewPanel
        key={JSON.stringify([review.token, reviewLocked, review.canApply, review.canKeep])}
        review={review} locked={reviewLocked} send={send}
      />}
      <div id="management">
        <span id="public-count">{state.publicConflict ? '公共空间待核对' :
          state.publicCount == null ? '公共空间 · 待连接新版服务' : '公共空间 · ' + state.publicCount + ' 项'}</span>
        <Button id="open-manager" disabled={!!review} onClick={onManage}><Icon name="folder" />管理书签</Button>
      </div>
      <Button id="quick" disabled={blocked || paused || !!(review || job || pending || missing.length || state.accountOffline)}
        onClick={()=>send({cmd:'quickPreview'})}>＋ {t('收藏当前网页','收藏目前網頁','Save current page')}</Button>
      {spaces.some(s=>s.id===active&&s.archived)&&
        <p className="entry-note">{t('当前空间已归档，请切换到其他空间。','目前空間已封存，請切換至其他空間。','The active space was archived. Switch to another space.')}</p>}
      {blocked
        ? <p className="entry-note">请先核对原书签来源，确认目录可用后再整理。</p>
        : paused ? <p className="entry-note">暂停期间可查看书签，继续同步后才能移动。</p>
        : !review && !!fixedCount && <p className="entry-note">旧固定项尚未共享。点「管理书签」选择要转入公共空间的内容。</p>}
      <div id="spaces" className="items">
        {choices.map(s => {
          const current = active === s.id;
          const attach = !bound.has(s.id);
          return (
            <Button key={s.id} title={s.name} aria-pressed={current}
              disabled={blocked || current || paused || Boolean(job || review) || (attach && state.accountOffline)}
              onClick={() => send({ cmd: attach ? 'attach' : 'switch', id: s.id })}>
              <span>{s.color&&/^#[0-9a-f]{6}$/i.test(s.color)&&<i className="space-color" style={{backgroundColor:s.color}}/>}{s.icon&&<bdi>{s.icon} </bdi>}{s.name}</span>
              <b>{attach ? (state.accountOffline ? '等待账户恢复' : '接入 +') : current ? '✓ 使用中' : '切换 →'}</b>
            </Button>
          );
        })}
      </div>
      {missing.length > 0 && review?.kind !== 'drag' && !paused && !blocked && (
        <div id="missing" className="notice">
          <p id="absent">{missing.length} 个条目缺失，请核对原生书签和备份。</p>
          <ul>{missing.map(n => <li key={n.id}>{displayBookmarkUrl(n.title) || '未命名'}</li>)}</ul>
          <Button id="trash" onClick={approve}>核对后移入回收站</Button>
        </div>
      )}
      <p id="info" role="status">
        {blocked ? '等待核对书签目录' : paused ? '已暂停，恢复后将核对期间的编辑。' :
          review ? '请先核对书签，再切换空间。' :
          lastSync ? '上次本机同步 ' + new Date(lastSync).toLocaleTimeString() : '等待本机服务'}
        {pending > 0 && ' · 待确认 ' + pending + ' 批'}
        {job && ' · 待恢复 ' + job.done + '/' + job.total}
      </p>
      <div className="row actions">
        <Button id="sync" className="primary" disabled={blocked || paused} onClick={() => send({ cmd: 'sync' })}>
          {job ? '重试恢复' : '立即同步'}
        </Button>
        <Button id="pause" disabled={blocked && paused} onClick={() => send({ cmd: paused ? 'resume' : 'pause' })}>
          {paused ? '继续' : '暂停'}
        </Button>
        <ExportButton onExport={onExport} />
      </div>
    </section>
  );
}
