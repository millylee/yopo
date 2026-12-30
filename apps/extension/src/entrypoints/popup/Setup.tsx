import { spaceLabel } from '../../presentation';
import { Button, displayBookmarkUrl } from '@yopo/ui';
import { t } from '../../i18n';
import { useState } from 'react';
import type { PopupRequest, Preview, Scope } from '@yopo/protocol';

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

export function Setup({ preview, send }: Actions & { preview: Preview }) {
  const { scope, choices, items, spaces, token, total, joining } = preview;
  const [active, setActive] = useState((joining ? preview.active : spaces[0]?.id) ?? '');
  const [selected, setSelected] = useState(() => new Set<string>());
  const [consent, setConsent] = useState(false);
  const eligible = items.filter((item) => item.allowed && !item.protected);
  const protectedCount = items.filter((item) => item.protected).length;
  const all = selected.size === eligible.length;
  const sources = new Set([scope, ...choices.map((choice) => choice.scope)]);
  for (const item of items) if (item.scope) sources.add(item.scope);
  const account = sources.has('account');
  const firefox = sources.has('firefox');
  const canBind =
    spaces.some((space) => space.id === active) &&
    (!firefox || sources.size === 1) &&
    (!(account || firefox) || consent);
  function toggle(id: string) {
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
      selected: eligible.filter((item) => selected.has(item.id)).map((item) => item.id),
    });
  }
  return (
    <section id="setup">
      <h1>
        {joining
          ? t('接入新增书签', '連接新增書籤', 'Connect additional bookmarks')
          : t('接入书签栏', '連接書籤列', 'Connect toolbar')}
      </h1>
      <label className="scope-row">
        {joining ? t('当前空间', '目前空間', 'Current space') : t('初始空间', '初始空間', 'Initial space')}
        <select id="active" value={active} disabled={joining} onChange={(e) => setActive(e.target.value)}>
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
          <Button className="text" onClick={() => setSelected(new Set(all ? [] : eligible.map((n) => n.id)))}>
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
