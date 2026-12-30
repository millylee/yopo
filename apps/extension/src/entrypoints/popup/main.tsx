import { messageText, usePageLocale } from '../../presentation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { browser } from 'wxt/browser';
import { BrandLogo, Button } from '@yopo/ui';
import type {
  MigrationPreview,
  PopupRequest,
  PopupResponse,
  PopupResult,
  Preview,
  QuickOptions,
  Status,
} from '@yopo/protocol';
import { LocalMigration, Manage, Setup, Welcome } from './views';
import { Quick } from './Quick';
import { initializeLocale, t } from '../../i18n';
import './style.css';

type Screen =
  | { kind: 'welcome'; orphaned?: boolean }
  | { kind: 'setup'; preview: Preview }
  | { kind: 'quick'; options: QuickOptions; url: string; title: string }
  | { kind: 'manage'; state: Status };

async function readStatus(): Promise<PopupResponse | undefined> {
  // On an unpacked extension upgrade Chromium may still be replacing the worker.
  // Bound this read-only handshake. Mutations must never be replayed by the UI.
  for (const timeout of [1800, 5000]) {
    let timer: number | undefined;
    try {
      const response = await Promise.race([
        browser.runtime.sendMessage({ cmd: 'status' }).catch(() => undefined),
        new Promise<undefined>((done) => {
          timer = window.setTimeout(done, timeout);
        }),
      ]);
      if (response) return response;
    } finally {
      window.clearTimeout(timer);
    }
  }
}

async function request(message: PopupRequest): Promise<PopupResult> {
  const reply: PopupResponse | undefined =
    message.cmd === 'status' ? await readStatus() : await browser.runtime.sendMessage(message);
  if (!reply)
    throw new Error(
      t(
        '扩展后台未响应，请重新打开 Yopo。',
        '擴充功能沒有回應，請重新開啟 Yopo。',
        'The extension did not respond. Reopen Yopo.',
      ),
    );
  if ('error' in reply) throw new Error(reply.error);
  return reply.result;
}

function isPreview(data: PopupResult): data is Preview {
  return 'token' in data && typeof data.token === 'string' && 'choices' in data && Array.isArray(data.choices);
}

function isMigrationPreview(data: PopupResult): data is MigrationPreview {
  if (!('kind' in data) || data.kind !== 'localMigration' || !data.token) return false;
  const counts = [data.localCount, data.fixedCount, data.restoreCount, data.managedCount, data.spaceCount];
  return (
    typeof data.token === 'string' &&
    counts.every((n) => Number.isSafeInteger(n) && n >= 0) &&
    data.localCount + data.restoreCount === data.fixedCount
  );
}

function isStatus(data: PopupResult): data is Status {
  return 'pending' in data && Array.isArray(data.missing);
}

function statusScreen(data: PopupResult): Screen {
  if (!isStatus(data))
    throw new Error(t('无法读取书签状态。', '無法讀取書籤狀態。', 'Cannot read bookmark status.'));
  return data.active || data.scopeIssue
    ? { kind: 'manage', state: data }
    : { kind: 'welcome', orphaned: data.health?.orphaned };
}

function errorText(error: unknown) {
  return error instanceof Error
    ? error.message
    : t('操作未完成，请重试。', '操作未完成，請重試。', 'Could not complete the action. Try again.');
}

async function exportBackup() {
  // Keep the existing profile export format. No data leaves the browser.
  const backup = await browser.storage.local.get([
    'initialBackup',
    'switchBackup',
    'projectionBackup',
    'binding',
    'outbox',
    'job',
    'progress',
    'migrationBackup',
    'migrationJob',
    'fixedBackup',
    'transferBackup',
    'transferJob',
    'unifiedBackup',
    'sourceBackup',
    'joinJob',
    'attachJob',
    'sourceSnapshot',
    'privateIndex',
    'nativeInput',
    'nativeReviewBackup',
    'misplacedIndex',
    'restoreJob',
    'restoreProgress',
    'restoreBackup',
  ]);
  const link = document.createElement('a');
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
  link.href = URL.createObjectURL(blob);
  link.download = 'yopo-profile-' + Date.now() + '.json';
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 5000);
}

function App() {
  usePageLocale(() => t('书签空间', '書籤空間', 'Bookmark spaces'));
  const [screen, setScreen] = useState<Screen>({ kind: 'welcome' });
  const [migration, setMigration] = useState<MigrationPreview | null>(null);
  const [migrated, setMigrated] = useState(false);
  const [pending, setPending] = useState<PopupRequest['cmd'] | null>('status');
  const [problem, setProblem] = useState('');
  const [hostVersion, setHostVersion] = useState('');
  const [saved, setSaved] = useState(false);
  const inFlight = useRef(false);

  const send = useCallback(async (message: PopupRequest) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(message.cmd);
    setProblem('');
    setSaved(false);
    if (message.cmd === 'checkHost') setHostVersion('');
    // Never reuse approval after a cancelled, failed or interrupted migration.
    if (message.cmd === 'status' || message.cmd === 'migrateLocal') setMigration(null);
    try {
      const tab =
        message.cmd === 'quickPreview'
          ? (await browser.tabs.query({ active: true, currentWindow: true }).catch(() => []))[0]
          : undefined;
      const data = await request(message);
      if (message.cmd === 'quickPreview' && 'kind' in data && data.kind === 'quick') {
        const url = tab?.url && /^https?:\/\//i.test(tab.url) ? tab.url : '';
        setScreen({ kind: 'quick', options: data, url, title: url ? (tab?.title ?? '') : '' });
        return;
      }
      if (message.cmd === 'checkHost') {
        if (!('hostVersion' in data) || !data.hostVersion)
          throw new Error(
            t('本机程序未返回版本号。', '本機程式未傳回版本號。', 'No version received from the desktop app.'),
          );
        setHostVersion(data.hostVersion);
        return;
      }
      if (message.cmd === 'open') return;
      if (message.cmd === 'previewLocal') {
        if (!isMigrationPreview(data))
          throw new Error(
            t(
              '迁移预览已失效，请重新检查书签目录。',
              '移轉預覽已失效，請重新檢查書籤目錄。',
              'Migration preview expired. Check your folders again.',
            ),
          );
        setMigration(data);
      } else if (message.cmd === 'preview' || message.cmd === 'previewAdditional') {
        if (!isPreview(data) || Boolean(data.joining) !== (message.cmd === 'previewAdditional')) {
          throw new Error(
            t('预览已失效，请重新连接。', '預覽已失效，請重新連線。', 'Preview expired. Reconnect to continue.'),
          );
        }
        setScreen({ kind: 'setup', preview: data });
      } else {
        setScreen(statusScreen(data));
        if (message.cmd === 'quickSave' && isStatus(data) && !data.paused && !data.job) setSaved(true);
        setMigrated(message.cmd === 'migrateLocal');
      }
    } catch (error) {
      // A failed command may still have recorded an outbox entry or a switch job.
      if (!['status', 'open', 'checkHost'].includes(message.cmd)) {
        const latest = await request({ cmd: 'status' })
          .then(statusScreen)
          .catch(() => null);
        if (latest) setScreen(latest);
      }
      setProblem(
        message.cmd === 'checkHost'
          ? t(
              '未能连接新版 Yopo。请检查安装时是否选中了此浏览器，旧版用户请按升级说明核对注册路径。',
              '無法連接新版 Yopo。請檢查安裝時是否選取此瀏覽器，舊版使用者請參考升級說明核對註冊路徑。',
              'Cannot connect to Yopo. Check that this browser was selected during setup and verify the registered path.',
            )
          : errorText(error),
      );
    } finally {
      setPending(null);
      inFlight.current = false;
    }
  }, []);

  useEffect(() => {
    void send({ cmd: 'status' });
  }, [send]);

  // Reflect local queue updates while the user keeps this popup open. Never
  // replace an import preview or interrupt an in-progress interactive request.
  useEffect(() => {
    if ((screen.kind !== 'manage' && screen.kind !== 'welcome') || pending || migration) return;
    let live = true;
    let timer: number | undefined;
    const changed = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(async () => {
        try {
          const next = statusScreen(await request({ cmd: 'status' }));
          if (live && !inFlight.current) setScreen(next);
        } catch (error) {
          if (live && !inFlight.current) setProblem(errorText(error));
        }
      }, 200);
    };
    // A read-only watch can refresh the remote checkpoint without changing
    // bookmarks. A short-lived popup needs no persistent background polling.
    const clock = screen.kind === 'manage' ? window.setInterval(changed, 25_000) : undefined;
    browser.storage.onChanged.addListener(changed);
    return () => {
      live = false;
      window.clearInterval(clock);
      window.clearTimeout(timer);
      browser.storage.onChanged.removeListener(changed);
    };
  }, [screen.kind, pending, migration]);

  const state = screen.kind === 'manage' ? screen.state : undefined;
  const message = problem || (!state?.scopeIssue && state?.problem);
  const error = message && message !== state?.review?.reason ? message : null;
  const onExport = () => exportBackup().catch((e) => setProblem(errorText(e)));
  const onRestore = () => {
    const url = new URL('/restore.html', browser.runtime.getURL('/')).href;
    void browser.tabs.create({ url }).catch((e) => setProblem(errorText(e)));
  };
  const onManage = () => {
    const url = new URL('/manage.html', browser.runtime.getURL('/')).href;
    void browser.tabs.create({ url }).catch((e) => setProblem(errorText(e)));
  };
  return (
    <>
      <header inert={pending !== null}>
        <BrandLogo lightSrc="/icons/yopo.svg" darkSrc="/icons/yopo-dark.svg" width="99" alt="Yopo" />
        <Button id="open" className="text" onClick={() => send({ cmd: 'open' })}>
          {t('打开导航页 ', '開啟導航頁 ', 'Open dashboard ')}
          <span aria-hidden="true">↗</span>
        </Button>
      </header>
      <main>
        <div id="error" role="alert" hidden={!error}>
          {messageText(error ?? '')}
          {error && state?.paused && (
            <Button id="review-paused" className="text" onClick={onRestore} disabled={!!pending}>
              {t('打开恢复与迁移', '開啟還原與移轉', 'Open recovery and migration')}
            </Button>
          )}
        </div>
        {saved && (
          <p id="quick-saved" role="status">
            {t('收藏成功。', '已加入書籤。', 'Bookmark saved.')}
          </p>
        )}
        <div id="loading" role="status" hidden={pending === null}>
          {pending === 'status'
            ? t('读取中…', '讀取中…', 'Loading…')
            : pending === 'checkHost'
              ? t('正在检测本机连接…', '正在檢查本機連線…', 'Checking connection…')
              : pending === 'previewLocal'
                ? t('正在核对本机书签和备份…', '正在核對本機書籤和備份…', 'Checking local bookmarks and backups…')
                : pending === 'migrateLocal'
                  ? t(
                      '正在迁移，请勿移动书签…',
                      '正在移轉，請勿移動書籤…',
                      'Migrating. Please leave bookmarks in place…',
                    )
                  : pending === 'resolveNative'
                    ? t(
                        '正在核对并处理书签，请勿移动…',
                        '正在核對並處理書籤，請勿移動…',
                        'Reviewing changes. Please leave bookmarks in place…',
                      )
                    : pending === 'preview' || pending === 'previewAdditional'
                      ? t('正在预览书签…', '正在預覽書籤…', 'Preparing preview…')
                      : pending === 'open'
                        ? t('正在打开导航页…', '正在開啟導航頁…', 'Opening dashboard…')
                        : t(
                            '处理中，请勿移动书签…',
                            '處理中，請勿移動書籤…',
                            'Working. Please leave bookmarks in place…',
                          )}
        </div>
        <div inert={pending !== null}>
          {screen.kind === 'welcome' && pending !== 'status' &&
            <Welcome send={send} hostVersion={hostVersion} orphaned={screen.orphaned} onRestore={onRestore} />}
          {screen.kind === 'setup' && <Setup key={screen.preview.token} preview={screen.preview} send={send} />}
          {screen.kind === 'quick' && <Quick {...screen} send={send} />}
          {screen.kind === 'manage' &&
            (migration && screen.state.scopeIssue?.canMigrate ? (
              <LocalMigration key={migration.token} preview={migration} send={send} onExport={onExport} />
            ) : (
              <Manage
                state={screen.state}
                send={send}
                migrated={migrated}
                onExport={onExport}
                onManage={onManage}
              />
            ))}
        </div>
        <footer className="utilities" inert={pending !== null}>
          <Button className="text" id="open-restore" onClick={onRestore}>
            {t('恢复与迁移', '還原與移轉', 'Recovery and migration')}
          </Button>
          <Button
            className="text"
            id="options"
            onClick={() => browser.runtime.openOptionsPage().catch((e) => setProblem(errorText(e)))}
          >
            {t('设置', '設定', 'Settings')}
          </Button>
        </footer>
      </main>
    </>
  );
}

initializeLocale().then(() => createRoot(document.getElementById('root')!).render(<App />));
