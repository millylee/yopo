import { spaceLabel } from '../../presentation';
import { Button, displayBookmarkUrl } from '@yopo/ui';
import { t } from '../../i18n';
import { useState } from 'react';
import type { FolderMatch, PopupRequest, Preview, Scope } from '@yopo/protocol';
import './folderMerge.css';

type Actions = { send: (message: PopupRequest) => void };

export const sourceLabel = (): Record<Scope, string> => ({
  local: t('本机书签', '本機書籤', 'Local bookmarks'),
  account: t('账户书签', '帳戶書籤', 'Account bookmarks'),
  firefox: t('Firefox 书签', 'Firefox 書籤', 'Firefox bookmarks'),
});

const shortLabel = (): Record<Scope, string> => ({
  local: t('本机', '本機', 'Local'),
  account: t('账户', '帳戶', 'Account'),
  firefox: 'Firefox',
});

function MatchDetails({ match }: { match: FolderMatch }) {
  if (!match.details?.length && !match.omitted) return null;
  return (
    <details className="folder-differences">
      <summary>{t('查看差异', '查看差異', 'View differences')} · {match.details.length + match.omitted}</summary>
      <ul>
        {match.details.map((d, i) => {
          const side = d.source === 'browser'
            ? t('浏览器', '瀏覽器', 'Browser')
            : t('空间', '空間', 'Space');
          const label = d.kind === 'conflict' ? t('冲突', '衝突', 'Conflict') + ' · ' + side
            : d.kind === 'order' ? t('顺序不同', '順序不同', 'Order differs')
            : d.source === 'browser' ? t('浏览器新增', '瀏覽器新增', 'Browser only') : t('空间新增', '空間新增', 'Space only');
          return (
            <li key={i} data-source={d.source} data-kind={d.kind}>
              <strong>{label}</strong>{' · '}{d.path}{d.folder && '/'}
            </li>
          );
        })}
      </ul>
      {match.omitted > 0 && <p>{t(
        `另有 ${match.omitted} 项未列出，统计已包含全部差异。`,
        `另有 ${match.omitted} 項未列出，統計已包含所有差異。`,
        `${match.omitted} additional changes are included in the totals but not shown.`,
      )}</p>}
    </details>
  );
}

function describeMatch(match: FolderMatch) {
  switch (match.conflict) {
    case 'shared':
      return t('与公共空间同名，不能合并到公共空间。', '與公共空間同名，無法合併到公共空間。', 'This name overlaps with a shared folder. Sharing is blocked.');
    case 'protected':
      return t('已有其他来源或包含受保护的条目。', '已有其他來源或包含受保護的項目。', 'Already connected elsewhere or contains protected items.');
    case 'unrelated':
      return t('内容不同，将分别保留两个同名目录。', '內容不同，將分別保留兩個同名資料夾。', 'Different contents. Both folders will be kept separately.');
    case 'order':
    case 'ambiguous':
      return t('有重名、路径或标题冲突，无法确认对应关系。', '有同名、路徑或標題衝突，無法確認對應關係。', 'A name or path conflict prevents a reliable match.');
    default:
      return t(
        `复用 ${match.matched} 项，向空间添加 ${match.browserOnly} 项，向浏览器补充 ${match.spaceOnly} 项。`,
        `沿用 ${match.matched} 項，向空間新增 ${match.browserOnly} 項，向瀏覽器補充 ${match.spaceOnly} 項。`,
        `Reuse ${match.matched}, add ${match.browserOnly} to the space and ${match.spaceOnly} to the browser.`,
      );
  }
}

export function Setup({ preview, send }: Actions & { preview: Preview }) {
  const { scope, choices, items, spaces, token, total, joining } = preview;
  const [active, setActive] = useState((joining ? preview.active : spaces[0]?.id) ?? '');
  const [selected, setSelected] = useState(() => new Set<string>());
  const [consent, setConsent] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const eligible = items.filter((item) => item.allowed && !item.protected);
  const protectedCount = items.filter((item) => item.protected).length;
  const all = selected.size === eligible.length;
  const sources = new Set([scope, ...choices.map((choice) => choice.scope)]);
  for (const item of items) if (item.scope) sources.add(item.scope);
  const account = sources.has('account');
  const firefox = sources.has('firefox');
  const titles = new Map(items.map((item) => [item.id, item.title]));
  const matches = (preview.folderMatches ?? []).filter((m) =>
    (m.spaceId === active || m.conflict === 'shared') &&
    !(joining && !selected.has(m.id) && m.conflict === 'protected'));
  const merging = matches.filter((m) => !m.conflict);
  const blocked = matches.some((m) => m.conflict && m.conflict !== 'unrelated');
  const unselected = merging.filter((m) => !selected.has(m.id));
  const canBind =
    !preview.existingStore && !blocked && !unselected.length && (!matches.length || confirmed) &&
    spaces.some((space) => space.id === active) &&
    (!firefox || sources.size === 1) &&
    (!(account || firefox) || consent);
  function toggle(id: string) {
    setConfirmed(false);
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  function bind() {
    if (!canBind) return;
    send({
      cmd: 'bind',
      token,
      active,
      allowAccount: account && consent,
      allowFirefox: firefox && consent,
      ...(matches.length ? { confirmFolderMerge: confirmed } : {}),
      selected: eligible.filter((item) => selected.has(item.id)).map((item) => item.id),
    });
  }
  if (preview.existingStore) return (
    <section id="setup">
      <h1>{t('发现已有的 Yopo 目录', '發現現有的 Yopo 資料夾', 'Existing Yopo folder found')}</h1>
      <p id="summary">{t(
        '为避免重复接入，已保留原目录和书签。请先打开「恢复与迁移」核对原来的绑定。',
        '為避免重複連接，已保留原資料夾和書籤。請先開啟「還原與移轉」核對原來的綁定。',
        'Your folders and bookmarks are unchanged. Open Recovery and migration to verify the previous connection before reconnecting.',
      )}</p>
      <Button id="cancel" onClick={() => send({ cmd: 'status' })}>{t('返回', '返回', 'Back')}</Button>
    </section>
  );
  return (
    <section id="setup">
      <h1>
        {joining
          ? t('接入新增书签', '連接新增書籤', 'Connect additional bookmarks')
          : t('接入书签栏', '連接書籤列', 'Connect toolbar')}
      </h1>
      <label className="scope-row">
        {joining ? t('当前空间', '目前空間', 'Current space') : t('初始空间', '初始空間', 'Initial space')}
        <select id="active" value={active} disabled={joining} onChange={(e) => {
          setConfirmed(false);
          setActive(e.target.value);
        }}>
          {spaces.map((s) => (
            <option key={s.id} value={s.id}>
              {spaceLabel(s)}
            </option>
          ))}
        </select>
      </label>
      <input id="scope" type="hidden" value={scope} />
      <div className="source-counts">
        {choices.map((choice) => (
          <span key={choice.scope} data-source={choice.scope} className="source-badge">
            {sourceLabel()[choice.scope]} · {choice.count} {t('项', '項', (choice.count)===1?'item':'items')}
          </span>
        ))}
      </div>
      <p id="summary">
        {joining ? (
          t(
            '已接入的空间保持不变。请核对新增书签，重叠内容不会重复导入。',
            '已連接的空間保持不變。請核對新增書籤，重疊內容不會重複匯入。',
            'Existing spaces stay connected. Review new bookmarks. Matches will not be imported twice.',
          )
        ) : (
          <>
            {t('将创建 Yopo 目录，接入 ', '將建立 Yopo 目錄，連接 ', 'A Yopo folder will connect ')}
            {spaces.length} {t('个空间的 ', '個空間的 ', 'spaces with ')}
            {total} {t('个条目。', '個項目。', total===1?'item.':'items.')}
          </>
        )}
      </p>
      <div className="row caption">
        <h2>
          {t('导入到', '匯入至', 'Import to ')}
          {joining ? t('当前', '目前', 'current') : t('初始', '初始', 'initial')}
          {t('空间 · ', '空間 · ', ' space · ')}
          {selected.size} {t('项', '項', (selected.size)===1?'item':'items')}
        </h2>
        {eligible.length > 0 && (
          <Button className="text" onClick={() => {
            setConfirmed(false);
            setSelected(new Set(all ? [] : eligible.map((n) => n.id)));
          }}>
            {all ? t('取消全选', '取消全選', 'Clear') : t('全选可导入项', '全選可匯入項目', 'Select eligible')}
          </Button>
        )}
      </div>
      {items.length > 0 ? (
        <p className="entry-note">
          {t(
            '勾选文件夹会导入全部子项，网址内的用户名和密码也会一同保存和同步。未勾选项只固定在栏内，可稍后通过“管理书签”转入。',
            '勾選資料夾會匯入全部子項目，網址內的使用者名稱和密碼也會一同儲存和同步。未勾選項目只固定在列內，可稍後透過「管理書籤」轉入。',
            'Folders include all descendants. Full URLs, including usernames and passwords, are saved and synced. Unchecked items stay pinned. Import them later in Manage bookmarks.',
          )}
        </p>
      ) : (
        <p className="entry-note">
          {t('当前没有需要导入的书签。', '目前沒有需要匯入的書籤。', 'There are no bookmarks to import.')}
        </p>
      )}
      <div id="entries" className="items">
        {items.map((item) => (
          <label
            key={item.id}
            title={displayBookmarkUrl(item.title)}
            data-protected={item.protected || undefined}
          >
            <input
              type="checkbox"
              value={item.id}
              disabled={!item.allowed || item.protected}
              checked={selected.has(item.id)}
              onChange={() => toggle(item.id)}
            />
            {!firefox && (
              <span className="source-badge" data-source={item.scope ?? scope}>
                {shortLabel()[item.scope ?? scope]}
              </span>
            )}
            <span className="entry-title">{displayBookmarkUrl(item.title)}</span>
            {(item.protected || !item.allowed) && (
              <span className="protected">
                {item.protected
                  ? t('疑似副本', '疑似副本', 'Possible copy')
                  : t('仅固定', '僅固定', 'Pinned only')}
              </span>
            )}
          </label>
        ))}
      </div>
      {!!matches.length && (
        <div id="folder-matches" className="notice">
          <h2>{t('核对同名目录', '核對同名資料夾', 'Review matching folder names')}</h2>
          {matches.map((m) => (
            <div key={m.spaceId + '/' + m.id}>
              <p>
                <strong>{displayBookmarkUrl(titles.get(m.id) ?? '') || t('未命名', '未命名', 'Untitled')}</strong>
                {' · '}{describeMatch(m)}
              </p>
              <MatchDetails match={m}/>
            </div>
          ))}
          {blocked || unselected.length ? (
            <>
              <p>{t(
                '要保持本机内容私有，可将冲突目录更名或移到「其他书签」，然后重新预览。',
                '若要保持本機內容私有，可將衝突資料夾重新命名或移到「其他書籤」，然後重新預覽。',
                'To keep items private, rename the conflicting folders or move them to Other bookmarks, then preview again.',
              )}</p>
              {!blocked && <Button className="text" id="select-overlaps" onClick={() => {
                setConfirmed(false);
                setSelected(new Set([...selected, ...unselected.map((m) => m.id)]));
              }}>{t('勾选可合并目录', '勾選可合併的資料夾', 'Select matching folders')}</Button>}
            </>
          ) : (
            <>
              {!!merging.length && <p>{t(
                '合并时保留空间顺序，浏览器独有的条目按原先顺序追加到对应目录末尾。',
                '合併時保留空間順序，瀏覽器獨有的項目依原始順序附加到對應資料夾末尾。',
                'The space keeps its order. Browser-only items are appended to each folder in their original order.',
              )}</p>}
              <label>
                <input id="confirm-folders" type="checkbox" checked={confirmed}
                  onChange={(e) => setConfirmed(e.target.checked)}/>
                {t('我已核对，按上述方式处理同名目录', '我已核對，依上述方式處理同名資料夾', 'I have reviewed and approve these folder changes')}
              </label>
            </>
          )}
        </div>
      )}
      {protectedCount > 0 && (
        <p className="entry-note" id="protected-summary">
          {protectedCount}{' '}
          {t(
            '个条目与已有内容完全相同。Yopo 会保留这些疑似副本，不导入、不上传、不删除。',
            '個項目和現有內容完全相同。Yopo 會保留這些疑似副本，不匯入、不上傳、不刪除。',
            'matching items will stay in place without import, upload or deletion.',
          )}
        </p>
      )}
      {!joining && (
        <p className="entry-note">
          {t(
            '启用后，接入空间会写入浏览器。新书签会加入当前空间。',
            '啟用後，已連接的空間會寫入瀏覽器。新書籤會加入目前空間。',
            'Connected spaces will appear in your browser. New bookmarks go to the active space.',
          )}
        </p>
      )}
      {(account || firefox) && (
        <div className="notice" id={account ? 'account-warning' : 'firefox-warning'}>
          <p>
            {firefox
              ? t(
                  'Yopo 无法识别 Firefox Sync 的状态。若已开启书签同步，所有空间的书签和切换操作都可能同步到其他设备。',
                  'Yopo 無法識別 Firefox Sync 的狀態。若已開啟書籤同步，所有空間的書籤和切換操作都可能同步到其他裝置。',
                  'Yopo cannot detect Firefox Sync. If enabled, bookmarks and switches from all spaces may sync to other devices.',
                )
              : t(
                  '浏览器可能把账户书签和切换操作同步到其他设备。建议只在一台设备接管这套账户书签。',
                  '瀏覽器可能把帳戶書籤和切換操作同步至其他裝置。建議只在一台裝置管理這套帳戶書籤。',
                  'Your browser may sync account bookmarks and toolbar changes. Use one device to manage this account.',
                )}
            {t(
              '设置为仅本地的空间也可能受影响。',
              '設定為僅本機的空間也可能受影響。',
              'Local-only spaces can also be affected.',
            )}
          </p>
          <label>
            <input
              id={account ? 'allow-account' : 'allow-firefox'}
              type="checkbox"
              checked={consent}
              onChange={(e) => setConsent(e.target.checked)}
            />
            {firefox
              ? t(
                  '我同意 Yopo 读写 Firefox 书签',
                  '我同意 Yopo 讀寫 Firefox 書籤',
                  'Allow Yopo to read and write Firefox bookmarks',
                )
              : t(
                  '我同意 Yopo 读写账户书签',
                  '我同意 Yopo 讀寫帳戶書籤',
                  'Allow Yopo to read and write account bookmarks',
                )}
          </label>
        </div>
      )}
      <div className="row actions">
        <Button id="cancel" onClick={() => send({ cmd: 'status' })}>
          {t('取消', '取消', 'Cancel')}
        </Button>
        <Button id="bind" className="primary" disabled={!canBind} onClick={bind}>
          {joining
            ? t('备份并接入', '備份並連接', 'Back up and connect')
            : t('备份并启用', '備份並啟用', 'Back up and enable')}
        </Button>
      </div>
    </section>
  );
}
