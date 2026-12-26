import { Button } from '@yopo/ui';
import { useState } from 'react';
import type { PopupRequest, Preview, Scope, Status } from '@yopo/protocol';

type Actions = { send: (message: PopupRequest) => void };

const sourceLabel: Record<Scope, string> = {
  local: '本机书签',
  account: '账户书签',
  firefox: 'Firefox 书签',
};

export function Welcome({ send }: Actions) {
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
      <small>首次使用需注册本机 Yopo 服务。预览不会修改书签。</small>
    </section>
  );
}

export function Setup({ preview, send }: Actions & { preview: Preview }) {
  const { scope, choices, items, spaces, token, total } = preview;
  const [active, setActive] = useState(spaces[0]?.id ?? '');
  const [selected, setSelected] = useState(() => new Set<string>());
  const [consent, setConsent] = useState(false);
  const eligible = items.filter(item => item.allowed);
  const all = selected.size === eligible.length;
  const account = scope === 'account';
  const firefox = scope === 'firefox';
  const canBind = Boolean(active) && (scope === 'local' || ((account || firefox) && consent));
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
      <h1>接入书签栏</h1>
      <div className="scope-row">
        <label>书签来源
          <select id="scope" value={scope} disabled={choices.length === 1}
            onChange={e => send({ cmd: 'preview', scope: e.target.value as Scope })}>
            {choices.map(choice =>
              <option key={choice.scope} value={choice.scope}>
                {sourceLabel[choice.scope]} · {choice.count} 项
              </option>
            )}
          </select>
        </label>
        <label>初始空间
          <select id="active" value={active} onChange={e => setActive(e.target.value)}>
            {spaces.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
      </div>
      <p id="summary">将创建 Yopo 目录，接入 {spaces.length} 个空间的 {total} 个条目。</p>
      <div className="row caption">
        <h2>导入到初始空间 · {selected.size} 项</h2>
        {eligible.length > 0 &&
          <Button className="text" onClick={() => setSelected(new Set(all ? [] : eligible.map(n => n.id)))}>
            {all ? '取消全选' : '全选可导入项'}
          </Button>}
      </div>
      {items.length > 0
        ? <p>不勾选的条目将固定在栏内。勾选文件夹会导入全部子项。</p>
        : <p>当前书签栏为空，无需导入。</p>}
      <div id="entries" className="items">
        {items.map(item => (
          <label key={item.id} title={item.title}>
            <input type="checkbox" value={item.id} disabled={!item.allowed}
              checked={selected.has(item.id)} onChange={() => toggle(item.id)} />
            <span>{item.allowed ? '' : '仅固定 · '}{item.title}</span>
          </label>
        ))}
      </div>
      <p>所有接入空间都会写入浏览器书签目录。新书签会加入当前空间。</p>
      {(account || firefox) && (
        <div className="notice" id={account ? 'account-warning' : 'firefox-warning'}>
          <p>{firefox
            ? 'Yopo 无法识别 Firefox Sync 的状态。若已开启书签同步，所有空间的书签和切换操作都可能同步到其他设备。'
            : '浏览器可能把所有空间的书签和切换操作同步到同一账户的其他设备。建议仅在一台设备接管这套账户书签。'}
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
        <Button id="bind" className="primary" disabled={!canBind} onClick={bind}>备份并启用</Button>
      </div>
    </section>
  );
}

export function Manage({ state, send, onExport }: Actions & { state: Status; onExport: () => void }) {
  const { spaces = [], newSpaces, active, scope, count, pending, job, paused, missing, lastSync } = state;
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
        <small id="count">{count} 个条目</small>
      </div>
      <p id="bound-scope">{sourceLabel[scope]}
        {scope === 'account' && ' · 切换可能同步到其他设备'}
        {scope === 'firefox' && ' · 无法识别 Firefox Sync 状态'}
      </p>
      <div id="spaces" className="items">
        {choices.map(s => {
          const current = active === s.id;
          const attach = !bound.has(s.id);
          return (
            <Button key={s.id} title={s.name} aria-pressed={current}
              disabled={current || paused || Boolean(job)}
              onClick={() => send({ cmd: attach ? 'attach' : 'switch', id: s.id })}>
              <span>{s.name}</span>
              <b>{attach ? '接入 +' : current ? '✓ 使用中' : '切换 →'}</b>
            </Button>
          );
        })}
      </div>
      {missing.length > 0 && !paused && (
        <div id="missing" className="notice">
          <p id="absent">{missing.length} 个条目缺失，请核对原生书签和备份。</p>
          <ul>{missing.map(n => <li key={n.id}>{n.title || '未命名'}</li>)}</ul>
          <Button id="trash" onClick={approve}>核对后移入回收站</Button>
        </div>
      )}
      <p id="info" role="status">
        {paused ? '已暂停，恢复后将核对期间的编辑。' :
          lastSync ? '上次本机同步 ' + new Date(lastSync).toLocaleTimeString() : '等待本机服务'}
        {pending > 0 && ' · 待确认 ' + pending + ' 批'}
        {job && ' · 待恢复 ' + job.done + '/' + job.total}
      </p>
      <div className="row actions">
        <Button id="sync" className="primary" disabled={paused} onClick={() => send({ cmd: 'sync' })}>
          {job ? '重试恢复' : '立即同步'}
        </Button>
        <Button id="pause" onClick={() => send({ cmd: paused ? 'resume' : 'pause' })}>
          {paused ? '继续' : '暂停'}
        </Button>
        <Button id="export" title="备份可能包含私人网址，请妥善保管" onClick={onExport}>导出备份</Button>
      </div>
    </section>
  );
}
