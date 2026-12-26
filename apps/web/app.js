'use strict';

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
})[c]);

const paths = {
  menu:'M3 6h18M3 12h18M3 18h18',
  close:'m6 6 12 12M6 18 18 6',
  search:'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0ZM16 16l5 5',
  plus:'M5 12h14M12 5v14',
  grid:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  all:'M3 4h7v9H3zM14 4h7v5h-7zM3 17h7v3H3zM14 13h7v7h-7z',
  list:'M8 5h13M8 12h13M8 19h13M3 5h.1M3 12h.1M3 19h.1',
  bookmark:'M5 21V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16l-7-5-7 5Z',
  folder:'M3 18V6Q3 4 5 4H9l2.5 3H19q2 0 2 2v9q0 2-2 2H5q-2 0-2-2Z',
  mkdir:'M3 18V6Q3 4 5 4H9l2.5 3H19q2 0 2 2v9q0 2-2 2H5q-2 0-2-2ZM9 13.5h6M12 10.5v6',
  arrow:'m9 6 6 6-6 6',
  home:'M3 10l9-7 9 7v9q0 2-2 2h-4v-8H9v8H5q-2 0-2-2Z',
  work:'M3 9q0-2 2-2h14q2 0 2 2v9q0 2-2 2H5q-2 0-2-2ZM8 7V5q0-2 2-2h4q2 0 2 2v2M3 12q9 3 18 0M12 12v3',
  space:'M3 8l9-5 9 5-9 5-9-5ZM3 12l9 5 9-5M3 16l9 5 9-5',
  dots:'M4 12h.5M12 12h.5M20 12h.5',
  moon:'M20.8 14A9 9 0 0 1 10 3.2 9 9 0 1 0 20.8 14Z',
  sun:'M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0ZM12 1v2m0 18v2M1 12h2m18 0h2M4 4l1.5 1.5m13 13L20 20M4 20l1.5-1.5m13-13L20 4',
  trash:'M3 6h18M5 6l1 13q0 2 2 2h8q2 0 2-2l1-13M9 6V3h6v3M10 10v7m4 0v-7',
  history:'M3 4v6h6M3 10a9 9 0 1 1 2 8M12 7v6l3 2',
  sync:'M5 18a5 5 0 0 1 0-10 7.5 7.5 0 0 1 14 2 4 4 0 0 1 0 8M12 21V12m-4 4 4-4 4 4',
  edit:'m4 16 12-12q1-1 2 0l2 2q1 1 0 2L8 20l-5 1 1-5ZM14 6l4 4',
  copy:'M9 9h11v12H9zM15 5V3H4v12h1',
  up:'M12 20V4m-7 7 7-7 7 7',
  down:'M12 4v16m7-7-7 7-7-7',
  reload:'M3 4v6h6M3 10a9 9 0 0 1 16-4M21 20v-6h-6m6 0a9 9 0 0 1-16 4'
};
const icon = key => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${key === 'dots' ? 3 : 1.8}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[key]}"/></svg>`;
for (const el of document.querySelectorAll('[data-icon]')) el.innerHTML = icon(el.dataset.icon);

const btn = (act, label, glyph='', id='', cls='', disabled=false) =>
  `<button type="button" data-act="${act}" data-id="${esc(id)}" class="${cls}" ${disabled ? 'disabled' : ''}>${glyph ? icon(glyph) : ''}${esc(label)}</button>`;
const tool = (act, label, glyph, id='', cls='') =>
  `<button type="button" data-act="${act}" data-id="${esc(id)}" class="icon ${cls}" title="${esc(label)}" aria-label="${esc(label)}">${icon(glyph)}</button>`;
const option = (id, label, current) => `<option value="${esc(id)}" ${id === current ? 'selected' : ''}>${esc(label)}</option>`;
const date = ms => new Date(ms).toLocaleString('zh-CN', {hour12:false});
const spaceIcon = id => id === 'home' || id === 'work' ? id : 'space';
const safeURL = s => {
  try {
    const u = new URL(s);
    return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password ? u : null;
  } catch { return null; }
};

let state, index, offline = false, busy = false, loading = false, ticket = 0;
let layout = localStorage.getItem('yopo.layout') === 'list' ? 'list' : 'grid';
let limit = 100, toastTimer;
const route = {page:'all', space:'', folder:''};

function setTheme(dark) {
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  $('theme').innerHTML = icon(dark ? 'sun' : 'moon');
  $('theme').title = dark ? '切换为浅色' : '切换为深色';
  $('theme').setAttribute('aria-label', $('theme').title);
}
const systemTheme = matchMedia('(prefers-color-scheme: dark)');
const themePreference = localStorage.getItem('yopo.theme');
setTheme(themePreference ? themePreference === 'dark' : systemTheme.matches);
systemTheme.addEventListener('change', e => {
  if (!localStorage.getItem('yopo.theme')) setTheme(e.matches);
});

function notify(text) {
  clearTimeout(toastTimer);
  $('toast').textContent = text;
  $('toast').hidden = false;
  toastTimer = setTimeout(() => $('toast').hidden = true, 3400);
}

async function request(command) {
  const url = command ? '/api/command' : '/api/state';
  const headers = {'X-Yopo':'1'};
  if (command) headers['Content-Type'] = 'application/json';
  const response = await fetch(url, {
    method: command ? 'POST' : 'GET', headers, cache:'no-store',
    body: command ? JSON.stringify(command) : undefined,
    mode:'same-origin', redirect:'error', signal: AbortSignal.timeout(command ? 120000 : 10000)
  });
  const data = await response.json();
  if (!response.ok || !data.ok) throw new Error(data.error || '操作未完成，请刷新后重试。');
  return data;
}

function networkError(e) {
  if (e.name === 'TimeoutError') return '服务响应超时，请刷新核对操作结果。';
  if (e instanceof TypeError) return '连接本地服务失败，请确认 Yopo 正在运行。';
  return e.message;
}

// Indexes never use a URL or title as a node identity.
function buildIndex({spaces,nodes}) {
  const tree = new Map(), byId = new Map(), children = new Map(), counts = new Map();
  const bySpace = new Map(spaces.map(s => [s.id,s]));
  for (const n of nodes) {
    byId.set(n.id,n);
    if (!children.has(n.parentId)) children.set(n.parentId,[]);
    children.get(n.parentId).push(n);
    if (n.deletedAt != null) continue;
    if (n.type === 'bookmark') counts.set(n.spaceId,(counts.get(n.spaceId) || 0) + 1);
    if (!tree.has(n.spaceId)) tree.set(n.spaceId,new Map());
    const space = tree.get(n.spaceId);
    if (!space.has(n.parentId)) space.set(n.parentId,[]);
    space.get(n.parentId).push(n);
  }
  for (const space of tree.values()) {
    for (const siblings of space.values()) {
      siblings.sort((a,b) => a.sort - b.sort || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    }
  }
  const trash = nodes.filter(n => n.deletedAt != null && byId.get(n.parentId)?.deletedAt !== n.deletedAt);
  trash.sort((a,b) => b.deletedAt - a.deletedAt);
  return {tree,byId,bySpace,children,counts,trash,count:[...counts.values()].reduce((a,b) => a+b,0)};
}
const branch = (space,parent=null) => index.tree.get(space)?.get(parent) || [];
const currentSpace = () => index.bySpace.get(route.space);
const currentFolder = () => index.byId.get(route.folder);
const defaultSync = () => state.defaultSync || {kind:'local'};
const config = id => state.sync.find(s => s.spaceId === id) || {...defaultSync(),spaceId:id,mode:'inherit'};
const syncMode = c => c.mode || (c.kind === 'local' ? 'inherit' : 'custom');
const inheritedSpaces = () => state.spaces.filter(s => syncMode(config(s.id)) === 'inherit');
const providerName = c => c.kind === 'webdav' ? 'WebDAV' : c.kind === 's3' ? 'S3' : '仅本地';

function parents(n) {
  const result = [], seen = new Set();
  for (let p = index.byId.get(n.parentId); p && !seen.has(p.id); p = index.byId.get(p.parentId)) {
    seen.add(p.id);
    result.push(p);
  }
  return result.reverse();
}
function subtree(n) {
  const found = [n];
  for (let i=0; i<found.length; i++) {
    for (const child of index.children.get(found[i].id) || []) {
      if (child.deletedAt === n.deletedAt) found.push(child);
    }
  }
  return found;
}

function parseHash() {
  const [page,sid,fid] = location.hash.slice(1).split('/');
  const space = index.bySpace.get(sid);
  const folder = index.byId.get(fid);
  route.page = page === 'space' && space ? page : ['sync','history','trash'].includes(page) ? page : 'all';
  route.space = route.page === 'space' ? sid : '';
  route.folder = route.space && folder?.spaceId === sid && folder.type === 'folder' && folder.deletedAt == null ? fid : '';
}
function visit(page,space='',folder='') {
  const dst = [page,space,folder].filter(Boolean).join('/');
  if (location.hash !== '#'+dst) location.hash = dst;
  else changeView();
}
function changeView() {
  document.body.classList.remove('drawer');
  $('menu').hidden = true;
  $('query').value = '';
  limit = 100;
  if (!state) return;
  parseHash();
  render();
  window.scrollTo(0,0);
}
window.addEventListener('hashchange', changeView);

async function refresh(force=false) {
  if (!force && (loading || busy || $('modal').open || !$('menu').hidden || document.hidden)) return;
  const t = ++ticket;
  loading = true;
  try {
    const update = await request();
    if (t !== ticket || (!force && ($('modal').open || !$('menu').hidden))) return;
    if (!force && !offline && state && state.revision === update.revision &&
      JSON.stringify(state.defaultSync) === JSON.stringify(update.defaultSync) &&
      JSON.stringify(state.sync) === JSON.stringify(update.sync) &&
      JSON.stringify(state.snapshots) === JSON.stringify(update.snapshots)) return;
    state = update;
    index = buildIndex(update);
    offline = false;
    $('banner').hidden = true;
    parseHash();
    render();
  } catch (e) {
    if (t !== ticket) return;
    offline = true;
    $('banner').innerHTML = `${esc(networkError(e))} ${btn('refresh','重试','reload','','link')}`;
    $('banner').hidden = false;
    if (!state) $('view').innerHTML = '';
    else render();
  } finally {
    if (ticket === t) loading = false;
  }
}
async function run(command, success, after) {
  if (busy) return;
  busy = true;
  ticket++;
  $('error').hidden = true;
  $('save').disabled = true;
  const original = $('save').textContent;
  $('save').textContent = '处理中…';
  try {
    await request(command);
    $('modal').close();
    await refresh(true);
    if (after && !offline) after();
    notify(success);
  } catch (e) {
    if ($('modal').open) {
      $('error').textContent = networkError(e);
      $('error').hidden = false;
    } else {
      notify(networkError(e));
      await refresh(true);
    }
  } finally {
    busy = false;
    loading = false;
    $('save').disabled = false;
    $('save').textContent = original;
  }
}

function navItem(page, label, glyph, count='', id='') {
  const on = route.page === page && route.space === id;
  return `<button type="button" data-act="${page}" data-id="${esc(id)}" class="navitem${on?' active':''}" ${on?'aria-current="page"':''}>
    ${icon(glyph)}<span class="ellipsis">${esc(label)}</span><span class="count">${esc(count)}</span></button>`;
}

function render() {
  const syncErrors = state.sync.filter(s => s.error || s.conflict).length + (defaultSync().error ? 1 : 0);
  $('spaces').innerHTML = navItem('all','全部收藏','all',index.count) +
    `<div class="navcap row">我的空间${tool('new-space','新建空间','plus')}</div>` +
    state.spaces.map(s => navItem('space', s.name, spaceIcon(s.id), index.counts.get(s.id) || 0, s.id)).join('');
  $('tools').innerHTML = navItem('trash','回收站','trash',index.trash.length || '') +
    navItem('history','历史快照','history') + navItem('sync','同步设置','sync',syncErrors || '') +
    `<div class="connection"><span class="dot ${offline?'off':''}"></span>${offline?'本地服务已断开':'本地服务已连接'}</div>`;
  $('add').disabled = offline;
  $('query').placeholder = currentSpace() ? '在此空间搜索' : '搜索书签、文件夹或网址';
  drawView();
}

const head = (title,controls='',count=null) => `<div class="heading row"><div class="inline"><h1>${esc(title)}</h1>${count==null?'':`<span class="count">${count}</span>`}</div><div class="inline">${controls}</div></div>`;
const empty = (label,hint,controls='') => `
  <section class="empty">
    <div class="empty-art" aria-hidden="true"><span class="tile">${icon('bookmark')}</span><span class="tile">${icon('folder')}</span><img src="/brand/yopo-pip.svg" alt=""></div>
    <h2>${esc(label)}</h2><p class="hint">${esc(hint)}</p>
    ${controls?`<div class="inline">${controls}</div>`:''}
  </section>`;
const layoutControl = () => `<div class="layout">${['grid','list'].map(mode =>
  tool('layout',mode==='grid'?'卡片视图':'列表视图',mode,mode,layout===mode?'selected':'')).join('')}</div>`;

function entry(n, contextual=false) {
  const folder = n.type === 'folder';
  const url = folder ? null : safeURL(n.url);
  const host = url?.host?.replace(/^www\./,'') || '';
  const detail = folder ? branch(n.spaceId,n.id).length + ' 项' : host || '无效网址';
  const label = n.title || host || '未命名';
  const initials = Array.from(label)[0].toUpperCase();
  const mark = folder ? `<span class="mark folder">${icon('folder')}</span>` :
    `<span class="mark s${initials.codePointAt(0)%5}">${esc(initials)}</span>`;
  const path = contextual ? [index.bySpace.get(n.spaceId)?.name,...parents(n).map(p=>p.title)].join(' / ') : '';
  const info = n.deletedAt != null ? path+' · '+date(n.deletedAt) : path ? path+' · '+detail : detail;
  const content = `${mark}<span class="detail"><strong class="ellipsis">${esc(label)}</strong><small class="ellipsis" title="${esc(info)}">${esc(info)}</small></span>`;
  let item = `<span class="main">${content}</span>`;
  if (folder && n.deletedAt == null) item = `<button class="main" data-act="folder" data-id="${esc(n.id)}" title="${esc(label)}">${content}</button>`;
  else if (url) item = `<a class="main" href="${esc(url.href)}" target="_blank" rel="noopener noreferrer" title="${esc(label+' · '+url.href)}">${content}</a>`;
  const act = n.deletedAt == null ? tool('menu',label+' 的选项','dots',n.id) : tool('restore-node','恢复 '+label,'history',n.id);
  return `<article class="card">${item}${act}</article>`;
}

function drawView() {
  const view = $('view');
  const query = $('query').value.trim().toLowerCase();
  const {space,folder,page} = route;
  view.className = layout;
  if (!query && page === 'sync') return renderSync(view);
  if (!query && page === 'history') return renderHistory(view);
  const trash = !query && page === 'trash';
  const title = query ? '搜索结果' : trash ? '回收站' : currentFolder()?.title || currentSpace()?.name || '全部收藏';
  document.title = title + ' · Yopo';
  let rows = [];
  if (query) rows = state.nodes.filter(n => n.deletedAt == null && (!space || n.spaceId === space) && (n.title+' '+n.url).toLowerCase().includes(query));
  else if (trash) rows = index.trash;
  else if (space) rows = branch(space,folder||null);
  const controls = query ? btn('clear','清空搜索','close') :
    trash ? '' : `${space&&!folder?tool('rename','重命名空间','edit',space):''}${btn('new-folder','新建文件夹','mkdir')}`;
  const crumbs = folder&&!query ? `<div class="crumbs">${btn('space',currentSpace().name,'',space,'link')}${parents(currentFolder()).map(p=>icon('arrow')+btn('folder',p.title,'',p.id,'link')).join('')}${icon('arrow')}</div>` : '';
  const groups = !query && page === 'all' ? state.spaces.map(s=>({space:s,rows:branch(s.id)})).filter(g=>g.rows.length) : [{rows}];
  const total = groups.reduce((n,g)=>n+g.rows.length,0);
  const count = query || trash || folder ? total+' 项' : (space?index.counts.get(space)||0:index.count)+' 个书签';
  let html = crumbs + head(title,controls+(total?layoutControl():''),total?count:null);
  if (!total) {
    if (query) html += empty('没有匹配的收藏','换个关键词，或在全部收藏中搜索。',space?btn('global-search','在全部收藏中搜索','search'):'');
    else if (trash) html += empty('回收站是空的','移入回收站的书签和文件夹可以在这里恢复。');
    else if (!state.spaces.length) html += empty('创建你的第一个空间','用空间把工作和家庭收藏分开。',btn('new-space','新建空间','plus','','primary'));
    else html += empty(folder?'文件夹还是空的':space?'这个空间还没有收藏':'收藏常用网站，从这里开始',
      folder?'添加书签，或继续建立子文件夹。':'书签保存在本机，工作和生活各有空间。',
      btn('add','添加书签','plus','','primary')+(!folder?btn('new-space','新建空间','space'):''));
  }
  let remaining = limit;
  for (const g of groups) {
    if (remaining<=0 || !g.rows.length) break;
    const s = g.space;
    html += '<section class="group">';
    if (s) html += `<div class="row"><button class="section-link link" data-act="space" data-id="${esc(s.id)}">${icon(spaceIcon(s.id))}<span class="ellipsis">${esc(s.name)}</span>${icon('arrow')}</button>${tool('add','添加到 '+s.name,'plus',s.id)}</div>`;
    html += `<div class="cards">${g.rows.slice(0,remaining).map(n=>entry(n,Boolean(query)||trash)).join('')}</div></section>`;
    remaining -= g.rows.length;
  }
  if (total>limit) html += `<div class="actions">${btn('more','显示更多 · 剩余 '+(total-limit)+' 项','down')}</div>`;
  view.innerHTML = html;
}

function renderHistory(view) {
  document.title = '历史快照 · Yopo';
  view.innerHTML = head('历史快照',btn('snapshot','创建快照','plus')) +
    `<p class="hint">快照保存在本机，包含所有空间里的书签和文件夹。系统会在移入回收站和恢复前自动备份。</p>` +
    (state.snapshots.length ? state.snapshots.slice(0,limit).map(s =>
      `<article class="panel"><div class="row"><div><h3>${esc(s.reason)}</h3><small>${esc(date(s.createdAt))}</small></div>${btn('restore-snapshot','恢复快照','history',s.id)}</div></article>`
    ).join('') : empty('还没有快照','整理书签前，先保存一份当前状态。')) +
    (state.snapshots.length>limit ? btn('more','显示更多','down') : '');
}

function storageTarget(c) {
  return `${providerName(c)}　${esc(c.endpoint)}${c.kind==='s3'?' · '+esc(c.bucket):''}`;
}

function syncStatus(c, automatic) {
  const pending = c.dirty || !c.lastSync;
  if (c.kind === 'local') return '';
  const label = c.conflict ? '等待解决冲突' : c.error ? '同步异常' :
    !c.lastSync && !automatic ? '未启动' : pending ? '待同步' : '已同步';
  return `<span class="state ${c.conflict || c.error || pending ? 'dirty' : ''}">${label}</span>`;
}

function renderSync(view) {
  document.title = '同步设置 · Yopo';
  const shared = defaultSync();
  const enabled = shared.kind !== 'local';
  const included = inheritedSpaces();
  const nutstoreRoot = shared.kind === 'webdav' && !shared.lastSync &&
    shared.endpoint === 'https://dav.jianguoyun.com/dav/';
  const conflicts = included.filter(s=>config(s.id).conflict).length;
  const target = shared.kind === 's3' ? 'yopo/v1/yopo.library.json' : 'yopo-library.json';
  view.innerHTML = head('同步设置',btn('refresh','刷新状态','reload')) +
    `<section class="panel default-storage">
      <div class="row">
        <h2>${icon('sync')}默认存储</h2>
        ${conflicts ? `<span class="state dirty">${conflicts} 个空间待核对</span>` :
          enabled ? syncStatus(shared,true) : '<span class="muted">未开启</span>'}
      </div>
      <p>配置一次 WebDAV 或 S3，即可自动同步现有和新建的空间。其他设备连接同一位置后会自动发现这些空间。</p>
      ${enabled ? `<p class="destination">${storageTarget(shared)} · ${target}</p>` : ''}
      <p>${included.length} 个空间跟随默认设置。仅本地和独立配置的空间不受影响。</p>
      ${enabled && shared.lastSync ? `<p>上次同步　${esc(date(shared.lastSync))}</p>` : ''}
      ${shared.error ? `<p class="failure">${esc(shared.error)}</p>` : ''}
      ${nutstoreRoot ? '<p>坚果云根目录用于管理同步文件夹。请将书签库放在 Yopo 子目录中。</p>' : ''}
      <div class="inline">
        ${nutstoreRoot ? btn('prepare-nutstore','使用 Yopo 子目录','folder','','primary') : ''}
        ${btn('default-config',enabled?'更改默认存储':'配置默认存储',enabled?'edit':'plus','',enabled?'':'primary')}
        ${enabled && !nutstoreRoot ? btn('default-sync','同步所有默认空间','reload','','primary') : ''}
      </div>
    </section>
    <div class="space-storage-heading">
      <h2>空间设置</h2>
      <p class="hint">可将私人空间设为仅本地，或给某个空间单独指定存储。更改设置不会删除旧位置的远端数据。</p>
    </div>` +
    state.spaces.map(s => {
      const c = config(s.id);
      const mode = syncMode(c);
      const custom = mode === 'custom';
      const caption = custom ? '独立配置' : mode === 'local' ? '仅本地' : '跟随默认设置';
      const network = c.kind !== 'local';
      return `<section class="panel">
        <div class="row">
          <h3>${icon(spaceIcon(s.id))}${esc(s.name)}</h3>
          <div class="inline"><span class="storage-mode">${caption}</span>${syncStatus(c,!custom)}</div>
        </div>
        ${custom?`<p>${storageTarget(c)}</p>`:''}
        ${c.lastSync && network ? `<p>上次同步　${esc(date(c.lastSync))}</p>` : ''}
        ${c.error?`<p class="failure">${esc(c.error)}</p>`:''}
        <div class="row">
          <div class="inline">
            ${btn('config','更改设置','',s.id)}
            ${network?btn('sync-now',custom&&!c.lastSync?'首次同步':'立即同步','reload',s.id):''}
            ${c.conflict?btn('resolve-local','采用本地版本','',s.id)+btn('resolve-remote','采用远端版本','',s.id):''}
          </div>
          <div class="inline muted">ID · ${esc(s.id)} ${tool('copy-space','复制空间 ID','copy',s.id)}</div>
        </div>
      </section>`;
    }).join('');
}

function showDialog(title,content,submit,callback,destructive=false) {
  $('dialog-title').textContent = title;
  $('fields').innerHTML = content;
  $('error').hidden = true;
  $('save').textContent = submit;
  $('save').classList.toggle('destructive',destructive);
  $('editor').onsubmit = e => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(e.currentTarget));
    try {
      callback(data);
    } catch (err) {
      $('error').textContent = err.message;
      $('error').hidden = false;
    }
  };
  $('modal').showModal();
  $('fields').querySelector('input,select')?.focus();
}
$('modal').addEventListener('close', () => {
  $('fields').replaceChildren();
  $('editor').onsubmit = null;
});
$('modal').addEventListener('cancel', e => {
  if (busy) e.preventDefault();
});
function confirmChange(title,message,submit,callback) {
  showDialog(title,`<p>${esc(message)}</p>`,submit,callback,true);
}

function editSpace(space) {
  const spaceId = space?.id || crypto.randomUUID();
  const remote = defaultSync().kind !== 'local';
  const extra = space ? `<small>空间 ID　${esc(spaceId)}</small>` :
    `<div>
       <label class="private-option"><input type="checkbox" name="localOnly">仅在本机保存</label>
       <small>${remote?'默认自动加入 '+providerName(defaultSync())+' 同步。':'以后配置默认存储时，新空间也会加入同步。'}勾选后始终排除在默认同步范围外。</small>
     </div>
     <details><summary>连接以前单独配置的空间</summary>
       <label>空间 ID<input name="spaceId" pattern="[A-Za-z0-9_\\-]{1,128}" maxlength="128" placeholder="留空自动生成"></label>
       <small>默认存储中的空间会自动出现。若要恢复独立存储，请复制原空间 ID，先仅在本机创建，再单独配置存储。</small>
     </details>`;
  showDialog(space?'重命名空间':'新建空间',
    `<label>空间名称<input required name="name" maxlength="80" placeholder="例如 学习" value="${esc(space?.name)}"></label>${extra}`,
    space?'保存':'创建空间',({name,spaceId:custom,localOnly})=>{
      const id = custom?.trim() || spaceId;
      if (!name.trim()) throw new Error('请输入空间名称。');
      if (!space && index.bySpace.has(id)) throw new Error('此 ID 已存在，请在同步设置中选择对应空间。');
      const command = {action:'space',space:{id,name:name.trim()}};
      if (!space && (localOnly || custom)) command.localOnly = true;
      run(command,space?'空间已重命名':custom?'已在本机创建，请单独配置存储。':'空间已创建',()=>visit('space',id));
    });
}

// Depth-first order matches the browser, while excluding the node's entire subtree.
function folderOptions(space, selected, exclude) {
  const out = [option('', '空间根目录', selected)];
  const stack = branch(space).slice().reverse().map(n=>[n,0]);
  while (stack.length) {
    const [n,depth] = stack.pop();
    if (n.type !== 'folder' || n.id === exclude) continue;
    out.push(option(n.id, '　'.repeat(Math.min(depth,12)) + '└ ' + (n.title||'未命名'),selected));
    const children = branch(space,n.id);
    for (let i=children.length-1;i>=0;i--) stack.push([children[i],depth+1]);
  }
  return out.join('');
}

const apply = (changes,message,after,id=crypto.randomUUID()) =>
  run({action:'apply',clientId:'web',id,changes},message,after);
function editNode(before, type=before?.type, destination='') {
  if (!state.spaces.length) return editSpace();
  const isFolder = type === 'folder';
  const entity = isFolder ? '文件夹' : '书签';
  const initial = before?.spaceId || destination || route.space || state.spaces[0].id;
  const nodeId = before?.id || crypto.randomUUID();
  const target = before ? `<p class="hint">所属空间　${esc(index.bySpace.get(initial)?.name)}</p>` :
    `<label>空间<select name="spaceId" id="target-space">${state.spaces.map(s=>option(s.id,s.name,initial)).join('')}</select></label>`;
  const url = isFolder ? '' : `<label>网址<input name="url" inputmode="url" spellcheck="false" placeholder="https://example.com" value="${esc(before?.url)}" maxlength="16384" required></label>`;
  const name = `<label>${isFolder?'文件夹名称':'标题'}<input name="title" ${isFolder?'required':''} maxlength="4096" value="${esc(before?.title)}" placeholder="${isFolder?'例如 开发工具':'留空使用域名'}"></label>`;
  const location = `<label>放入<select id="target-folder" name="parentId">${folderOptions(initial,before?before.parentId:route.folder,before?.id)}</select></label>`;
  showDialog((before?'编辑':isFolder?'新建':'添加')+entity,url+name+target+location,before?'保存':isFolder?'新建文件夹':'添加书签',data=>{
    const spaceId = data.spaceId || initial;
    const parentId = data.parentId || null;
    const text = data.url?.trim() || '';
    const url = safeURL(/^[a-z]+:\/\//i.test(text) ? text : 'https://'+text);
    if (!isFolder && (!url || !text || (/^[a-z]+:/i.test(text) && !/^(https?:\/\/|[^:]+:\d+)/i.test(text)))) throw new Error('请填写有效的 HTTP 或 HTTPS 网址，且不包含登录凭据。');
    if (isFolder && !data.title.trim()) throw new Error('请输入文件夹名称。');
    const peers = branch(spaceId,parentId);
    const sort = before?.parentId === parentId ? before.sort : (peers.at(-1)?.sort || 0)+1;
    const after = {
      id:nodeId,spaceId,parentId,type,sort,title:data.title.trim()||url.hostname,
      url:isFolder?'':text===before?.url?text:url.href,deletedAt:null
    };
    apply([{before:before||null,after}],entity+(before?'已更新':'已添加'),()=>{
      if (!before) visit('space',spaceId,parentId);
    });
  });
  if (!before) $('target-space').onchange = e => {
    $('target-folder').innerHTML = folderOptions(e.target.value,'');
  };
}

function reorder(n, offset) {
  const siblings = branch(n.spaceId,n.parentId);
  const pos = siblings.indexOf(n);
  const other = siblings[pos+offset];
  if (!other) return;
  // Tied sort keys can occur after two clients insert concurrently.
  const ordered = siblings.slice();
  ordered[pos] = other;
  ordered[pos+offset] = n;
  const low = Math.min(pos,pos+offset), high = low+1;
  const duplicates = (siblings[low-1]?.sort === siblings[low].sort ||
    siblings[low].sort === siblings[high].sort || siblings[high].sort === siblings[high+1]?.sort);
  const changes = ordered.flatMap((before,i) => {
    const sort = duplicates ? i+1 : siblings[i].sort;
    return sort === before.sort ? [] : [{before,after:{...before,sort}}];
  });
  apply(changes,'顺序已更新');
}

function trashNode(node) {
  const group = subtree(node);
  const message = group.length>1 ?
    `「${node.title}」及其中的 ${group.length-1} 个子项都会移入回收站。可在回收站中恢复。` :
    `「${node.title || node.url}」将从此空间移除，可在回收站中恢复。`;
  confirmChange('移入回收站？',message,'移入回收站',()=>{
    const deletedAt = Date.now();
    apply(group.map(before=>({before,after:{...before,deletedAt}})),'已移入回收站');
  });
}
function restoreNode(node) {
  const group = subtree(node);
  const reroot = index.byId.get(node.parentId)?.deletedAt != null;
  const changes = group.map(before=>({
    before,after:{...before,parentId:before===node&&reroot?null:before.parentId,deletedAt:null}
  }));
  apply(changes,reroot?'原文件夹在回收站，已恢复到空间根目录':'已恢复');
}

function configure(id) {
  const shared = id === undefined;
  const c = shared ? defaultSync() : config(id);
  const initial = shared ? (c.kind==='local' ? 'webdav' : c.kind) :
    syncMode(c)==='inherit' ? 'inherit' : c.kind;
  const modes = shared ?
    [['webdav','WebDAV'],['s3','S3 兼容存储'],['local','关闭默认同步']] :
    [['inherit','跟随默认设置'],['local','仅本地'],['webdav','独立配置 WebDAV'],['s3','独立配置 S3']];
  const title = shared ? '默认存储' : '同步设置 · '+index.bySpace.get(id).name;
  showDialog(title,
    `<label>存储方式<select id="provider-kind" name="kind">${modes.map(([k,label])=>option(k,label,initial)).join('')}</select></label><div id="provider"></div>`,
    '保存设置',data=>{
      const body = shared ? {action:'configureDefault',kind:data.kind} : {action:'configure',spaceId:id,kind:data.kind};
      for (const key of ['endpoint','username','password','bucket','region']) {
        body[key] = key==='password' ? data[key]||'' : data[key]?.trim()||'';
      }
      if (['webdav','s3'].includes(data.kind)) {
        const url = safeURL(body.endpoint);
        if (!url || url.search || url.hash) throw new Error('请使用完整地址，不要附带凭据、查询参数或片段。');
      }
      const message = data.kind === 'local' ? (shared?'已关闭默认同步':'此空间仅在本机保存') :
        data.kind === 'inherit' ? '已恢复跟随默认设置' :
        shared ? '默认设置已保存，将在后台自动同步。' : '独立配置已保存，请点击首次同步。';
      run(body,message,()=>{
        if (shared || data.kind==='inherit') setTimeout(()=>refresh(),3500);
      });
    });
  const fields = () => {
    const kind = $('provider-kind').value;
    const defaultEnabled = defaultSync().kind !== 'local';
    if (kind==='local') {
      const text = shared ? '跟随默认设置的空间将停止同步。独立配置的空间不受影响。' :
        '此空间不会加入默认同步。此前单独设置的存储连接也会停用。';
      $('provider').innerHTML = `<p class="hint">${text}本地和远端现有数据都会保留。</p>`;
      $('save').textContent = shared?'关闭默认同步':'仅在本机保存';
      return;
    }
    if (kind==='inherit') {
      const destination = defaultEnabled ?
        `此空间将自动与默认存储同步。<br>${storageTarget(defaultSync())}` :
        '默认存储尚未开启。开启后，此空间将自动加入同步。';
      const previous = syncMode(c)==='custom' ? '原来的独立连接将被替换，原远端文件仍保留。' : '';
      $('provider').innerHTML = `<p class="hint">${destination}</p>${previous?`<p class="hint">${previous}</p>`:''}`;
      $('save').textContent = defaultEnabled?'加入默认同步':'跟随默认设置';
      return;
    }
    const s3 = kind==='s3';
    // Never prefill a custom WebDAV file with the shared library's directory or credentials.
    const saved = kind===c.kind && (shared || syncMode(c)==='custom') ? c : {};
    const label = s3 ? '服务根地址' : shared ? '已有目录地址' : '文件地址';
    const hint = s3 ? 'https://s3.example.com' : shared ? 'https://nas.example.com/yopo/' :
      'https://nas.example.com/yopo/'+id+'.json';
    const path = s3 ? '对象路径为 yopo/v1/'+(shared?'yopo.library':id)+'.json。' :
      shared ? '请填已存在的目录，Yopo 将在其中读写 yopo-library.json。' :
      '请填独立的 JSON 文件地址，确保父目录已存在。';
    const scope = inheritedSpaces();
    $('save').textContent = shared ? '保存并自动同步' : '保存独立配置';
    $('provider').innerHTML = `
      <label>${label}<input required type="url" name="endpoint" value="${esc(saved.endpoint)}" placeholder="${esc(hint)}">
        ${s3?'':`<small>${esc(path)}</small>`}
      </label>
      ${s3?`<label>存储桶<input required name="bucket" value="${esc(saved.bucket)}"><small>${esc(path)}</small></label>
      <label>区域<input required name="region" value="${esc(saved.region||'us-east-1')}"></label>`:''}
      <label>${s3?'Access Key ID':'用户名'}<input required name="username" autocomplete="off" value="${esc(saved.username)}"></label>
      <label>${s3?'Secret Access Key':'密码'}<input name="password" autocomplete="new-password" type="password" required placeholder="保存配置时需要重新填写"></label>
      ${shared?`<div class="sync-scope">
        <strong>${scope.length} 个空间将自动同步</strong>
        ${scope.length?`<div class="scope-names">${scope.map(s=>esc(s.name)).join('、')}</div>`:''}
        <p class="hint">新建空间默认加入。若要排除某个空间，请先在空间设置中选择“仅本地”。已单独配置的空间继续使用原存储。</p>
      </div>`:'<p class="hint">仅此空间使用该存储。保存后手动执行首次同步，再由后台自动同步。更改设置不会删除原远端数据。</p>'}`;
  };
  $('provider-kind').onchange = fields;
  fields();
}

function resolveSync(id, choice) {
  const title = index.bySpace.get(id).name;
  const local = choice === 'local';
  const text = local?'采用本地版本':'采用远端版本';
  const message = `空间「${title}」将以${local?'本地':'远端'}完整版本解决冲突。${local?'远端的不同内容将被覆盖':'本地冲突条目会被远端内容覆盖'}。请先核对两端并备份，其他设备也会收到此变更。`;
  confirmChange(text+'？',message,text,()=>run({action:'sync',spaceId:id,revision:state.revision,resolve:choice},'已处理冲突'));
}

function showMenu(target,n) {
  const siblings = branch(n.spaceId,n.parentId);
  const pos = siblings.indexOf(n);
  const menu = $('menu');
  menu.innerHTML = btn('edit','编辑与移动','edit',n.id) +
    (n.type==='bookmark'?btn('copy-url','复制网址','copy',n.id):'') +
    btn('up','上移','up',n.id,'',pos<=0) + btn('down','下移','down',n.id,'',pos+1>=siblings.length) +
    btn('delete','移入回收站','trash',n.id,'red');
  menu.hidden = false;
  const r = target.getBoundingClientRect();
  const top = r.bottom+6+menu.offsetHeight<innerHeight ? r.bottom+6 : Math.max(8,r.top-menu.offsetHeight-6);
  menu.style.top = top+'px';
  menu.style.left = Math.max(8,Math.min(innerWidth-8,r.right)-menu.offsetWidth)+'px';
  menu.querySelector('button').focus({preventScroll:true});
}

async function copy(value) {
  try {
    await navigator.clipboard.writeText(value);
    notify('已复制');
  } catch {
    notify('无法访问剪贴板，请手动复制。');
  }
}

document.addEventListener('click',e=>{
  const button = e.target.closest('[data-act]');
  $('menu').hidden = true;
  if (!button) return;
  e.preventDefault();
  const {act,id} = button.dataset;
  if (act==='nav' || act==='close-nav') {
    document.body.classList.toggle('drawer',act==='nav');
    return;
  }
  if (act==='theme') {
    setTheme(document.documentElement.dataset.theme!=='dark');
    localStorage.setItem('yopo.theme',document.documentElement.dataset.theme);
    return;
  }
  if (act==='refresh') return refresh(true);
  if (act==='cancel') {
    if (!busy) $('modal').close();
    return;
  }
  if (!state) return;
  const n = index.byId.get(id);
  switch (act) {
    case 'all': case 'space': case 'history': case 'sync': case 'trash': return visit(act,id);
    case 'folder': return visit('space',n.spaceId,id);
    case 'layout':
      layout = id;
      localStorage.setItem('yopo.layout',layout);
      return drawView();
    case 'more':
      limit += 100;
      return drawView();
    case 'clear':
      $('query').value = '';
      return drawView();
    case 'global-search':
      history.pushState(null,'','#all');
      parseHash();
      return render();
    case 'copy-url': return copy(n.url);
    case 'copy-space': return copy(id);
    case 'menu': return showMenu(button,n);
  }
  if (busy || offline) return notify(busy?'正在处理上一项操作，请稍候。':'请先重新连接本地服务。');
  document.body.classList.remove('drawer');
  switch (act) {
    case 'add': return editNode(null,'bookmark',id);
    case 'new-folder': return editNode(null,'folder');
    case 'new-space': return editSpace();
    case 'rename': return editSpace(index.bySpace.get(id));
    case 'edit': return editNode(n);
    case 'delete': return trashNode(n);
    case 'restore-node': return restoreNode(n);
    case 'up': return reorder(n,-1);
    case 'down': return reorder(n,1);
    case 'config': return configure(id);
    case 'default-config': return configure();
    case 'prepare-nutstore':
      return confirmChange('使用坚果云 Yopo 文件夹？',
        '将在 /dav/ 下创建或使用 Yopo 文件夹，并将默认存储改为 /dav/Yopo/。此文件夹可能在其他设备同步。已有书签库会先做合并检查。',
        '使用并同步',()=>run({action:'prepareNutstore'},'已切换到 Yopo 文件夹，正在验证同步。',()=>setTimeout(()=>refresh(),5000)));
    case 'default-sync':
      notify('正在同步默认存储…');
      return run({action:'syncDefault'},'已刷新默认同步状态');
    case 'sync-now':
      notify('正在同步…');
      return run({action:'sync',spaceId:id},'同步完成');
    case 'resolve-local': return resolveSync(id,'local');
    case 'resolve-remote': return resolveSync(id,'remote');
    case 'snapshot': return run({action:'snapshot'},'已创建本地快照');
    case 'restore-snapshot': {
      const snap = state.snapshots.find(s=>s.id===id);
      const message = `所有空间的书签将恢复到 ${date(snap.createdAt)} 的版本。之后添加的书签会移入回收站，当前状态会先保存为快照。`;
      return confirmChange('恢复整个书签库？',message,'恢复快照',()=>
        run({action:'restore',snapshotId:id,revision:state.revision},'已恢复快照'));
    }
  }
});

$('query').addEventListener('input',()=>{
  limit = 100;
  if (state) drawView();
});
document.addEventListener('keydown',e=>{
  if ($('modal').open) return;
  if (e.key === 'Escape') {
    $('menu').hidden = true;
    document.body.classList.remove('drawer');
  }
  if (e.key==='/' && e.target!==$('query') && !e.metaKey && !e.ctrlKey) {
    e.preventDefault();
    $('query').select();
    $('query').focus();
  }
});
window.addEventListener('scroll',()=> $('menu').hidden = true);
window.addEventListener('resize',()=> $('menu').hidden = true);
document.addEventListener('visibilitychange',()=>refresh());
setInterval(()=>refresh(),15000);
refresh(true);
