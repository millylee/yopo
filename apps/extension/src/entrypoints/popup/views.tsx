import { spaceLabel, messageText } from '../../presentation';
import { Button, displayBookmarkUrl, Icon } from '@yopo/ui';
import { t, currentLocale } from '../../i18n';
import { useState } from 'react';
import { sourceLabel } from './Setup';
export { Setup } from './Setup';
import { Capture } from './Capture';
import type { MigrationPreview, PopupRequest, Status } from '@yopo/protocol';

type Actions = { send: (message: PopupRequest) => void };

export function Welcome({ send, hostVersion }: Actions & { hostVersion: string }) {
  return (
    <section id="welcome">
      <div className="hero" aria-hidden="true">
        <img src="/icons/128.png" width="76" height="76" alt="" />
      </div>
      <h1>{t('让书签栏跟着空间切换', '讓書籤列隨空間切換', 'Switch your bookmarks with your space')}</h1>
      <p>
        {t(
          '工作和家庭各有一套书签。切换后，其他空间的书签仍能在浏览器中搜索到。',
          '工作和家庭各有一套書籤。切換後，其他空間的書籤仍能在瀏覽器中搜尋到。',
          'Keep work and home bookmarks separate. Search all spaces in your browser at any time.',
        )}
      </p>
      <Button id="preview" className="primary" onClick={() => send({ cmd: 'preview' })}>
        {t('连接服务并预览', '連接服務並預覽', 'Connect and preview')}
      </Button>
      <small>{t('预览不会修改书签。', '預覽不會修改書籤。', 'Previewing does not change your bookmarks.')}</small>
      <div id="host-check">
        <span role="status">
          {hostVersion
            ? t('已连接本机程序 ', '已連接本機程式 ', 'Connected to Yopo ') + hostVersion
            : t('已安装 Yopo 本机程序？', '已安裝 Yopo 本機程式嗎？', 'Yopo desktop installed?')}
        </span>
        <Button id="check-host" className="text" onClick={() => send({ cmd: 'checkHost' })}>
          {hostVersion ? t('重新检测', '重新檢查', 'Check again') : t('检测连接', '檢查連線', 'Check connection')}
        </Button>
      </div>
    </section>
  );
}

function ExportButton({ onExport }: { onExport: () => void }) {
  return (
    <Button
      id="export"
      title={t(
        '备份可能包含私人网址，请妥善保管',
        '備份可能包含私人網址，請妥善保管',
        'Backups may contain private URLs. Keep them safe.',
      )}
      onClick={onExport}
    >
      {t('导出备份', '匯出備份', 'Export')}
    </Button>
  );
}

type RecoveryActions = Actions & { onExport: () => void };

function ScopeWarning({ issue, send }: Actions & { issue: NonNullable<Status['scopeIssue']> }) {
  const token = issue.reconnectToken;
  function reconnect() {
    if (
      token &&
      window.confirm(
        t(
          '确认这是之前使用的同一 Google 账户？只重新关联目录，不移动或上传书签。关联后仍暂停。',
          '確認這是之前使用的同一 Google 帳戶？只重新關聯目錄，不移動或上傳書籤。關聯後仍暫停。',
          'Is this the same Google account? Folders will be relinked without moving or uploading bookmarks. Sync will remain paused.',
        ),
      )
    ) {
      send({ cmd: 'reconnectAccount', token, confirmed: true });
    }
  }
  return (
    <div className="notice" id="scope-warning" role="alert">
      <h2>{t('书签来源已改变', '書籤來源已變更', 'Bookmark source changed')}</h2>
      <p>{messageText(issue.message)}</p>
      <p>
        {t('本机书签栏有 ', '本機書籤列有 ', 'Local toolbar has ')}
        {issue.localCount}{' '}
        {t('个顶层条目，原绑定有 ', '個頂層項目，原綁定有 ', 'top-level items. Previous binding had ')}
        {issue.fixedCount} {t('个固定项。', '個固定項目。', 'pins.')}
      </p>
      {token ? (
        <p>
          {t(
            '重新出现的账户目录与上次记录的内容、层级及顺序一致。请确认账户身份后再关联。',
            '重新出現的帳戶目錄與上次記錄的內容、層級和順序一致。請確認帳戶身分後再關聯。',
            'The returning account matches the previous content, hierarchy and order. Verify the account before relinking.',
          )}
        </p>
      ) : (
        !issue.canMigrate && (
          <p>
            {t(
              '请先导出备份，检查原账户和书签目录，再重新检查。',
              '請先匯出備份，確認原帳戶和書籤目錄，再重新檢查。',
              'Export a backup and verify the original account and folders before retrying.',
            )}
          </p>
        )
      )}
      <div className="row">
        {token && (
          <Button id="reconnect-account" className="primary" onClick={reconnect}>
            {t('重新关联账户', '重新關聯帳戶', 'Relink account')}
          </Button>
        )}
        {issue.canMigrate && (
          <Button id="migration-preview" className="primary" onClick={() => send({ cmd: 'previewLocal' })}>
            {t('预览迁移到本机', '預覽移轉至本機', 'Preview local migration')}
          </Button>
        )}
        <Button id="recheck" onClick={() => send({ cmd: 'status' })}>
          {t('重新检查', '重新檢查', 'Check again')}
        </Button>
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
        <h1>{t('迁移到本机书签', '移轉至本機書籤', 'Switch to local bookmarks')}</h1>
        <ExportButton onExport={onExport} />
      </div>
      <p>
        {t(
          '请先核对本机目录和备份，再决定是否继续。',
          '請先核對本機目錄和備份，再決定是否繼續。',
          'Review local folders and backups before continuing.',
        )}
      </p>
      <dl className="migration-counts">
        <div>
          <dt>{t('本机书签栏', '本機書籤列', 'Local toolbar')}</dt>
          <dd>
            {localCount} {t('个顶层条目', '個頂層項目', 'top-level items')}
          </dd>
        </div>
        <div>
          <dt>{t('原账户固定项', '原帳戶固定項目', 'Account pins')}</dt>
          <dd>
            {fixedCount} {t('个顶层条目', '個頂層項目', 'top-level items')}
          </dd>
        </div>
        <div>
          <dt>{t('从备份新增', '從備份新增', 'Restore from backup')}</dt>
          <dd>
            {restoreCount} {t('个顶层条目', '個頂層項目', 'top-level items')}
          </dd>
        </div>
        {backupAt != null && (
          <div>
            <dt>{t('备份时间', '備份時間', 'Backup time')}</dt>
            <dd>{new Date(backupAt).toLocaleString(currentLocale())}</dd>
          </div>
        )}
      </dl>
      <p>
        {restoreCount > 0
          ? t(
              '将从本机备份补回固定项及其子项，保留已恢复的内容。',
              '將從本機備份補回固定項目及其子項目，保留已還原的內容。',
              'Restore pins and their descendants from the backup. Previously restored items stay in place.',
            )
          : localCount > 0
            ? t(
                '保留本机现有条目，不重复导入原账户固定项。',
                '保留本機現有項目，不重複匯入原帳戶固定項目。',
                'Keep local bookmarks without reimporting account pins.',
              )
            : t('本次不会新增固定项。', '本次不會新增固定項目。', 'No pins will be added.')}
        {t(
          '固定项只保存在本机，Yopo 不会将其上传到远端存储。',
          '固定項目只保存在本機，Yopo 不會將其上傳至遠端儲存空間。',
          'Yopo will keep these pins local.',
        )}
      </p>
      <p>
        {t(
          '将重建本机 Yopo 目录，迁移后仍暂停。请先核对书签，再点“继续”，从本机服务同步 ',
          '將重建本機 Yopo 目錄，移轉後仍暫停。請先核對書籤，再點「繼續」，從本機服務同步 ',
          'Yopo will rebuild the local folders and stay paused. Verify your bookmarks before resuming to sync ',
        )}
        {spaceCount} {t('个空间的 ', '個空間的 ', 'spaces with ')}
        {managedCount} {t('个托管条目。', '個管理項目。', 'managed items.')}
      </p>
      <div className="notice">
        <p>
          {t(
            '再次开启 Google 书签同步可能产生重复，请先核对本机和账户书签。',
            '再次開啟 Google 書籤同步可能產生重複，請先核對本機和帳戶書籤。',
            'Re-enabling Google bookmark sync can cause duplicates. Verify both stores first.',
          )}
        </p>
        <label>
          <input
            id="allow-migration"
            type="checkbox"
            checked={confirmed}
            onChange={(e) => setConfirmed(e.target.checked)}
          />
          {t(
            '我已核对预览，同意改用本机书签',
            '我已核對預覽，同意改用本機書籤',
            'I verified the preview and agree to switch to local bookmarks',
          )}
        </label>
      </div>
      <div className="row actions">
        <Button id="cancel" onClick={() => send({ cmd: 'status' })}>
          {t('取消', '取消', 'Cancel')}
        </Button>
        <Button id="migrate" className="primary" disabled={!confirmed} onClick={migrate}>
          {t('确认迁移并保持暂停', '確認移轉並保持暫停', 'Migrate and stay paused')}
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

function NativeReviewPanel({
  review,
  locked,
  send,
}: Actions & {
  review: NonNullable<Status['review']>;
  locked: boolean;
}) {
  const [confirmed, setConfirmed] = useState(false);
  const [limit, setLimit] = useState(50);
  const { kind, items, folders, bookmarks, token, reason } = review;
  const misplaced = kind === 'misplaced';
  const [destination, setDestination] = useState(
    review.destinations?.some((s) => s.id === review.active) ? review.active : '',
  );
  const target = review.destinations?.find((s) => s.id === destination);
  const targetPath =
    target && destination !== review.active
      ? spaceLabel(target) +
        (destination === 'public'
          ? t(' / 书签栏', ' / 書籤列', ' / Toolbar')
          : t(' / 根目录', ' / 根目錄', ' / Root'))
      : undefined;
  const canKeep = misplaced && review.canKeep === true;
  const disabled = locked || !token || !items.length;
  const ready = confirmed && !disabled;

  function resolve(choice: 'apply' | 'keep') {
    if (!ready || !(choice === 'apply' ? review.canApply && (!misplaced || destination) : canKeep)) return;
    // A failed reply may follow a successful write. Always ask again on retry.
    setConfirmed(false);
    send({
      cmd: 'resolveNative',
      choice,
      token,
      confirmed: true,
      ...(misplaced && choice === 'apply' ? { destination } : {}),
    });
  }

  return (
    <section id="native-review" data-kind={kind} aria-labelledby="native-review-heading">
      <h2 id="native-review-heading">
        {misplaced
          ? t('有书签存入了管理目录', '有書籤存入了管理目錄', 'Bookmarks in Yopo folders')
          : t('确认跨空间移动', '確認跨空間移動', 'Review a move between spaces')}
      </h2>
      <p id="native-review-count">
        {t('共 ', '共 ', 'Total ')}
        {bookmarks} {t('个书签、', '個書籤、', bookmarks === 1 ? 'bookmark and ' : 'bookmarks and ')}
        {folders} {t('个文件夹', '個資料夾', folders === 1 ? 'folder' : 'folders')}
      </p>
      {misplaced && review.destinations && (
        <select
          id="native-review-target"
          aria-label={t('误存书签的目标空间', '誤存書籤的目標空間', 'Destination space')}
          disabled={disabled || !review.canApply}
          value={destination}
          onChange={(e) => {
            setConfirmed(false);
            setDestination(e.target.value);
          }}
        >
          {!destination && (
            <option value="">{t('请选择目标空间', '請選擇目標空間', 'Choose destination')}</option>
          )}
          {review.destinations.map((s) => (
            <option key={s.id} value={s.id}>
              {spaceLabel(s)}
              {s.id === review.active ? t('（当前空间）', '（目前空間）', ' (current)') : ''}
            </option>
          ))}
        </select>
      )}
      <ul
        id="native-review-list"
        tabIndex={0}
        aria-label={t('待核对条目与移动路径', '待核對項目與移動路徑', 'Items and paths to review')}
      >
        {items.slice(0, limit).map((item, i) => (
          <li key={i}>
            <strong>
              <bdi>{reviewText(item.title) || t('未命名', '未命名', 'Untitled')}</bdi>
            </strong>
            <span>
              <bdi>{reviewText(item.from)}</bdi> → <bdi>{reviewText(targetPath ?? item.to)}</bdi>
            </span>
          </li>
        ))}
        {limit < items.length && (
          <li>
            <Button className="text" onClick={() => setLimit(limit + 50)}>
              {t('显示更多 · 剩余 ', '顯示更多 · 剩餘 ', 'Show more · Remaining ')}
              {items.length - limit} {t('项', '項', (items.length - limit)===1?'item':'items')}
            </Button>
          </li>
        )}
      </ul>
      {misplaced ? (
        <p>
          {t(
            '确认后整批加入所选空间。',
            '確認後整批加入所選空間。',
            'The entire selection will be added to this space.',
          )}
          {canKeep &&
            t(
              '选择「留在本机存档」会移到同一书签来源的「本机存档」，已在存档中的条目保留原位。Yopo 不同步存档。',
              '選擇「留在本機封存」會移至同一書籤來源的「本機封存」，已封存的項目保留原位。Yopo 不會同步封存內容。',
              'Keep local moves items into the archive of the same bookmark source. Archived items remain there. Yopo does not sync the archive.',
            )}
        </p>
      ) : (
        <p>
          {t(
            '确认后将按新位置更新空间。要取消，请在浏览器中移回原处，再点「立即同步」。',
            '確認後將依新位置更新空間。若要取消，請在瀏覽器中移回原處，再點「立即同步」。',
            'Confirm to update ownership. To cancel, move the items back in your browser, then choose Sync now.',
          )}
        </p>
      )}
      <p>
        {t(
          '同步会包含完整网址及其中的用户名和密码。',
          '同步會包含完整網址及其中的使用者名稱與密碼。',
          'Sync includes full URLs and any usernames and passwords in them.',
        )}
        {canKeep
          ? t(
              '即使留在存档，Google 或 Firefox Sync 也可能将它们同步到其他设备。',
              '即使留在封存中，Google 或 Firefox Sync 也可能將它們同步至其他裝置。',
              'Google or Firefox Sync may still copy archived items to other devices.',
            )
          : t(
              '浏览器也可能将改动同步到其他设备。',
              '瀏覽器也可能將變更同步至其他裝置。',
              'Your browser may sync changes to other devices.',
            )}
      </p>
      {reason && (
        <p id="native-review-reason" role="status">
          {reviewText(messageText(reason))}
        </p>
      )}
      <label>
        <input
          id="native-review-confirm"
          type="checkbox"
          checked={confirmed}
          disabled={disabled || (!review.canApply && !canKeep)}
          onChange={(e) => setConfirmed(e.currentTarget.checked)}
        />
        {t(
          '我已核对条目、目标和同步范围',
          '我已核對項目、目標和同步範圍',
          'I verified these items, the destination and sync scope',
        )}
      </label>
      <div className="row">
        {misplaced && (
          <Button id="native-review-keep" disabled={!ready || !canKeep} onClick={() => resolve('keep')}>
            {t('留在本机存档', '留在本機封存', 'Keep local')}
          </Button>
        )}
        <Button
          id="native-review-apply"
          className="primary"
          disabled={!ready || !review.canApply || (misplaced && !destination)}
          onClick={() => resolve('apply')}
        >
          {misplaced
            ? t('加入所选空间', '加入所選空間', 'Add to space')
            : t('确认移动并同步', '確認移動並同步', 'Move and sync')}
        </Button>
      </div>
    </section>
  );
}

export function Manage({
  state,
  send,
  onExport,
  onManage,
  migrated,
}: RecoveryActions & {
  state: Status;
  migrated: boolean;
  onManage: () => void;
}) {
  const {
    spaces = [],
    newSpaces,
    active,
    scope,
    count,
    fixedCount,
    pending,
    job,
    paused,
    missing,
    lastSync,
    scopeIssue,
    review,
  } = state;
  const blocked = Boolean(scopeIssue);
  const reviewLocked = Boolean(blocked || paused || job || pending || state.accountOffline);
  const [capturing, capture] = useState(false);
  const quickDisabled = Boolean(reviewLocked || review || missing.length);
  if (capturing && !quickDisabled) return <Capture close={() => capture(false)} />;
  const choices = [...spaces, ...newSpaces];
  const bound = new Set(spaces.map((s) => s.id));
  function approve() {
    if (
      window.confirm(
        t('确认将这 ', '確認將這 ', 'Move ') +
          missing.length +
          t(
            ' 个缺失节点移入 Yopo 回收站？此操作可能同步到其他设备。',
            ' 個缺少的節點移至 Yopo 資源回收筒？此操作可能同步至其他裝置。',
            ' missing items to Yopo trash? This may sync to other devices.',
          ),
      )
    ) {
      send({ cmd: 'sync', approved: missing.map((n) => n.id) });
    }
  }

  return (
    <section id="manage">
      <div className="row caption">
        <h1>{t('书签栏空间', '書籤列空間', 'Toolbar spaces')}</h1>
        <small id="count">
          {count ?? 0} {t('个托管条目', '個管理項目', 'managed')}
          {fixedCount != null && ' · ' + fixedCount + t(' 个旧固定项', ' 個舊固定項目', ' pins')}
        </small>
      </div>
      <p id="bound-scope">
        {state.unified
          ? t('本机和账户书签', '本機和帳戶書籤', 'Local and account bookmarks')
          : sourceLabel()[scope]}
        {(scope === 'account' || state.unified) &&
          !blocked &&
          !state.accountOffline &&
          t(' · 切换可能同步到其他设备', ' · 切換可能同步至其他裝置', ' · Changes may sync to other devices')}
        {scope === 'firefox' &&
          t(' · 无法识别 Firefox Sync 状态', ' · 無法識別 Firefox Sync 狀態', ' · Firefox Sync status unknown')}
      </p>
      {scopeIssue && <ScopeWarning issue={scopeIssue} send={send} />}
      {!blocked && state.accountOffline && (
        <p id="source-unavailable" role="status">
          {t(
            '账户书签暂不可见，已保留映射和备份，不会复制到本机。仍可切换本机书签，托管内容可在导航页查看。',
            '帳戶書籤暫時無法顯示，已保留對應關係和備份，不會複製到本機。仍可切換本機書籤，管理項目可在導航頁檢視。',
            'Account bookmarks are hidden. Mappings and backups are safe. Switch local spaces or view managed items on the dashboard.',
          )}
        </p>
      )}
      {!blocked && state.additionalSource && (
        <div id="source-available">
          <p>
            {t('检测到', '偵測到', 'Detected ')}
            {sourceLabel()[state.additionalSource]}
            {t('。', '。', '. ')}
            {paused
              ? t('继续后可预览接入。', '繼續後可預覽連接。', 'Resume to preview.')
              : t(
                  '接入后一起切换空间，重叠内容不会重复导入。',
                  '連接後可一起切換空間，重疊內容不會重複匯入。',
                  'Connect to switch both stores together. Existing matches stay separate.',
                )}
          </p>
          <Button
            id="source-preview"
            disabled={paused || Boolean(job || review)}
            onClick={() => send({ cmd: 'previewAdditional' })}
          >
            {t('接入新增书签', '連接新增書籤', 'Connect additional bookmarks')}
          </Button>
        </div>
      )}
      {migrated && scope === 'local' && paused && !blocked && (
        <div id="migration-done" role="status">
          {t(
            '已改用本机书签，仍处于暂停状态。核对书签后，请手动点击“继续”同步托管条目。',
            '已改用本機書籤，仍處於暫停狀態。核對書籤後，請點擊「繼續」同步管理項目。',
            'Using local bookmarks. Sync remains paused. Check your bookmarks, then resume.',
          )}
        </div>
      )}
      {review && (
        <NativeReviewPanel
          key={JSON.stringify([review.token, reviewLocked, review.canApply, review.canKeep])}
          review={review}
          locked={reviewLocked}
          send={send}
        />
      )}
      <div id="management">
        <span id="public-count">
          {state.publicConflict
            ? t('公共空间待核对', '公共空間待核對', 'Check shared space')
            : state.publicCount == null
              ? t('公共空间 · 待连接新版服务', '公共空間 · 待連接新版服務', 'Shared · update required')
              : t('公共空间 · ', '公共空間 · ', 'Shared · ') + state.publicCount + t(' 项', ' 項', ' items')}
        </span>
        <Button id="open-manager" disabled={!!review} onClick={onManage}>
          <Icon name="folder" />
          {t('管理书签', '管理書籤', 'Manage bookmarks')}
        </Button>
      </div>
      <Button
        id="quick"
        disabled={quickDisabled}
        onClick={() => send({ cmd: 'quickPreview' })}
      >
        ＋ {t('收藏当前网页', '收藏目前網頁', 'Save current page')}
      </Button>
      <Button id="capture-open" className="text" disabled={quickDisabled} onClick={() => capture(true)}>
        {t('为已收藏网页截取封面', '為已收藏網頁擷取封面', 'Capture cover for a saved page')}
      </Button>
      {spaces.some((s) => s.id === active && s.archived) && (
        <p className="entry-note">
          {t(
            '当前空间已归档，请切换到其他空间。',
            '目前空間已封存，請切換至其他空間。',
            'The active space was archived. Switch to another space.',
          )}
        </p>
      )}
      {blocked ? (
        <p className="entry-note">
          {t(
            '请先核对原书签来源，确认目录可用后再整理。',
            '請先核對原書籤來源，確認目錄可用後再整理。',
            'Verify the original folders before managing bookmarks.',
          )}
        </p>
      ) : paused ? (
        <p className="entry-note">
          {t(
            '暂停期间可查看书签，继续同步后才能移动。',
            '暫停期間可檢視書籤，繼續同步後才能移動。',
            'Bookmarks are read only while paused.',
          )}
        </p>
      ) : (
        !review &&
        !!fixedCount && (
          <p className="entry-note">
            {t(
              '旧固定项尚未共享。点「管理书签」选择要转入公共空间的内容。',
              '舊固定項目尚未共用。點「管理書籤」選擇要移至公共空間的內容。',
              'Private pins are not shared. Use Manage bookmarks to move them to Shared.',
            )}
          </p>
        )
      )}
      <div id="spaces" className="items">
        {choices.map((s) => {
          const current = active === s.id;
          const attach = !bound.has(s.id);
          return (
            <Button
              key={s.id}
              title={spaceLabel(s)}
              aria-pressed={current}
              disabled={
                blocked || current || paused || Boolean(job || review) || (attach && state.accountOffline)
              }
              onClick={() => send({ cmd: attach ? 'attach' : 'switch', id: s.id })}
            >
              <span>
                {s.color && /^#[0-9a-f]{6}$/i.test(s.color) && (
                  <i className="space-color" style={{ backgroundColor: s.color }} />
                )}
                {s.icon && <bdi>{s.icon} </bdi>}
                {spaceLabel(s)}
              </span>
              <b>
                {attach
                  ? state.accountOffline
                    ? t('等待账户恢复', '等待帳戶恢復', 'Account unavailable')
                    : t('接入 +', '連接 +', 'Connect +')
                  : current
                    ? t('✓ 使用中', '✓ 使用中', '✓ Active')
                    : t('切换 →', '切換 →', 'Switch →')}
              </b>
            </Button>
          );
        })}
      </div>
      {missing.length > 0 && review?.kind !== 'drag' && !paused && !blocked && (
        <div id="missing" className="notice">
          <p id="absent">
            {missing.length}{' '}
            {t(
              '个条目缺失，请核对原生书签和备份。',
              '個項目缺少，請核對原生書籤和備份。',
              'missing items. Check your browser and backups.',
            )}
          </p>
          <ul>
            {missing.map((n) => (
              <li key={n.id}>{displayBookmarkUrl(n.title) || t('未命名', '未命名', 'Untitled')}</li>
            ))}
          </ul>
          <Button id="trash" onClick={approve}>
            {t('核对后移入回收站', '核對後移至資源回收筒', 'Verify and move to trash')}
          </Button>
        </div>
      )}
      <p id="info" role="status">
        {blocked
          ? t('等待核对书签目录', '等待核對書籤目錄', 'Check bookmark folders')
          : paused
            ? t(
                '已暂停，恢复后将核对期间的编辑。',
                '已暫停，繼續後將核對期間的編輯。',
                'Paused. Changes will be reviewed on resume.',
              )
            : review
              ? t(
                  '请先核对书签，再切换空间。',
                  '請先核對書籤，再切換空間。',
                  'Review bookmarks before switching spaces.',
                )
              : lastSync
                ? t('上次本机同步 ', '上次本機同步 ', 'Last local sync ') +
                  new Date(lastSync).toLocaleTimeString(currentLocale())
                : t('等待本机服务', '等待本機服務', 'Waiting for Yopo')}
        {pending > 0 && t(' · 待确认 ', ' · 待確認 ', ' · Pending ') + pending + t(' 批', ' 批', ' batches')}
        {job && t(' · 待恢复 ', ' · 待還原 ', ' · To recover ') + job.done + '/' + job.total}
      </p>
      <div className="row actions">
        <Button id="sync" className="primary" disabled={blocked || paused} onClick={() => send({ cmd: 'sync' })}>
          {job ? t('重试恢复', '重試還原', 'Retry recovery') : t('立即同步', '立即同步', 'Sync now')}
        </Button>
        <Button
          id="pause"
          disabled={blocked && paused}
          onClick={() => send({ cmd: paused ? 'resume' : 'pause' })}
        >
          {paused ? t('继续', '繼續', 'Resume') : t('暂停', '暫停', 'Pause')}
        </Button>
        <ExportButton onExport={onExport} />
      </div>
    </section>
  );
}
