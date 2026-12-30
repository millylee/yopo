import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { browser } from 'wxt/browser'
import { BrandLogo, DesktopUpdate } from '@yopo/ui'
import type { HostInfo } from '@yopo/protocol'
import { createNativeClient } from '@yopo/sdk'
import { send } from '../../adapters/runtime'
import { asLocale, currentLocale, initializeLocale, t } from '../../i18n'
import '../dashboard/surface.css'

function ExtensionUpdates() {
  const [type, setType] = useState<string>()
  useEffect(() => {
    // Some browsers expose getSelf without a management permission. Never
    // infer installation type from the ID (local builds can reuse a store ID).
    void browser.management?.getSelf?.().then((self) => setType(self.installType)).catch(() => {})
  }, [])
  return (
    <p className="muted" id="extension-updates">
      {type === 'development' ? t(
        '本地开发扩展。请从原目录重新加载更新。',
        '本機開發擴充功能。請從原目錄重新載入更新。',
        'Local development extension. Reload it from its original directory after rebuilding.',
      ) : type === 'normal' ? t(
        '扩展更新由浏览器管理，商店审核进度可能与桌面程序不同。',
        '擴充功能更新由瀏覽器管理，商店審核進度可能與桌面程式不同。',
        'Your browser manages extension updates. Store reviews may follow a different schedule.',
      ) : t(
        '商店版扩展由浏览器更新，本地开发版请从原目录重新加载。',
        '商店版擴充功能由瀏覽器更新，本機開發版請從原目錄重新載入。',
        'The browser updates store extensions. Reload local development builds from their original directory.',
      )}
    </p>
  )
}

function DesktopVersion() {
  const [info, setInfo] = useState<HostInfo | null>(null)
  const [checking, setChecking] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  async function readHost() {
    const host = await createNativeClient(send).request({ action: 'hostInfo', wake: false })
    setInfo(host)
    setUnavailable(false)
    return host
  }
  async function check() {
    setChecking(true)
    setUnavailable(false)
    setInfo(null)
    try {
      // Ask the registered executable only. Never wake the service or query
      // bookmarks, stores or the network just because Options was opened.
      await readHost()
    } catch {
      setUnavailable(true)
    } finally {
      setChecking(false)
    }
  }
  const channel = info?.buildChannel && {
    local: t('本地构建', '本機組建', 'Local build'),
    preview: t('预览版', '預覽版', 'Preview'),
    release: t('正式版', '正式版', 'Release'),
  }[info.buildChannel]
  return (
    <section className="desktop-version">
      <div className="line">
        <span>{t('本机程序', '本機程式', 'Desktop app')}</span>
        <button id="check-version" type="button" disabled={checking} onClick={check}>
          {checking ? t('检测中…', '檢查中…', 'Checking…') : t('检测版本', '檢查版本', 'Check version')}
        </button>
      </div>
      <p className="muted" role="status" id="host-version">
        {info && [`v${info.hostVersion}`, channel, info.buildId].filter(Boolean).join(' · ')}
        {unavailable && t(
          '无法检测本机程序。请确认已安装并注册到当前浏览器。',
          '無法檢查本機程式。請確認已安裝並註冊到目前的瀏覽器。',
          'Check that the desktop app is installed and registered with this browser.',
        )}
      </p>
      <DesktopUpdate locale={currentLocale()} check={async () => {
        const host = await readHost()
        if (host.desktopUpdateVersion !== 1) return null
        return {
          installed: { ...host, version: host.hostVersion },
          latest: await createNativeClient(send).request({ action: 'checkDesktopUpdate', wake: false }),
        }
      }}/>
      <ExtensionUpdates/>
      <div className="line">
        <a href="https://yopo.milly.me/#install" target="_blank" rel="noopener noreferrer">
          {t('查看更新', '查看更新', 'Get updates')} ↗
        </a>
        <a href="https://github.com/millylee/yopo/releases" target="_blank" rel="noopener noreferrer">
          {t('更新说明', '更新說明', 'Release notes')} ↗
        </a>
      </div>
    </section>
  )
}

function Options({ showPublic, openNew }: { showPublic: boolean; openNew: boolean }) {
  const [language, setLanguage] = useState(currentLocale())
  const [shared, setShared] = useState(showPublic)
  const [newTab, setNewTab] = useState(openNew)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const manifest = browser.runtime.getManifest()
  const active = manifest.chrome_url_overrides?.newtab === 'dashboard.html'
  async function save() {
    setSaving(true)
    try {
      await browser.storage.local.set({ locale: language, dashboardPublic: shared, dashboardNewTab: newTab })
      history.replaceState(null, '', 'options.html#saved')
      location.reload()
    } catch {
      setSaving(false)
      setError(t('保存失败，请重试。', '儲存失敗，請重試。', 'Could not save your settings. Try again.'))
    }
  }
  return (
    <main className="options">
      <header>
        <BrandLogo lightSrc="/icons/yopo.svg" darkSrc="/icons/yopo-dark.svg" alt="Yopo" width={112} />
        <span className="muted">{t('扩展', '擴充功能', 'Extension')} v{manifest.version}</span>
      </header>
      <h1>{t('扩展设置', '擴充功能設定', 'Extension settings')}</h1>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
        onChange={() => history.replaceState(null, '', 'options.html')}
      >
        <div className="line">
          <label htmlFor="language">{t('界面语言', '介面語言', 'Language')}</label>
          <select id="language" value={language} onChange={(e) => setLanguage(asLocale(e.target.value))}>
            <option value="zh-CN">简体中文</option>
            <option value="zh-TW">繁體中文</option>
            <option value="en">English</option>
          </select>
        </div>
        <p className="muted">
          {t(
            '只影响当前浏览器配置，不更改书签、空间名称或 Web 导航页语言。',
            '僅影響此瀏覽器設定檔，不會改動書籤、空間名稱或網頁版語言。',
            'Applies to this browser profile only. Bookmarks, space names and the web app language stay unchanged.',
          )}
        </p>
        <hr />
        <div className="line">
          <h2>{t('离线导航', '離線導覽', 'Offline bookmarks')}</h2>
          <a id="preview" href="dashboard.html" target="_blank" rel="noreferrer">
            {t('预览', '預覽', 'Preview')} ↗
          </a>
        </div>
        <label className="toggle">
          <input type="checkbox" id="shared" checked={shared} onChange={(e) => setShared(e.target.checked)} />
          {t('在各空间显示公共收藏', '在各空間顯示共用書籤', 'Include shared bookmarks in each space')}
        </label>
        <label className="toggle">
          <input type="checkbox" id="new" checked={newTab} onChange={(e) => setNewTab(e.target.checked)} />
          {t('在另一个标签页打开链接', '在另一個分頁開啟連結', 'Open links in a separate tab')}
        </label>
        <p className="muted">
          {active
            ? t('已启用 Yopo 新标签页。', '已啟用 Yopo 新分頁。', 'Yopo is configured as your new tab page.')
            : t(
                '当前保留浏览器默认新标签页。',
                '目前使用瀏覽器預設新分頁。',
                'Your browser’s new tab page is unchanged.',
              )}
        </p>
        <p className="muted">
          {t(
            '更改新标签页需在安装器勾选或取消该选项，然后重新加载扩展。便携版请使用随附的新标签页脚本。',
            '請在安裝程式勾選或取消新分頁選項，然後重新載入擴充功能。可攜版請使用隨附的新分頁指令碼。',
            'To change this, choose the new tab option in the installer and reload the extension. Portable installs include a new tab script.',
          )}
        </p>
        <hr />
        <div className="line">
          <span>{t('快捷收藏', '快速收藏', 'Quick save')}</span>
          <kbd>Alt + Shift + Y</kbd>
        </div>
        <p className="muted">
          {t(
            '如果快捷键冲突，请在浏览器扩展管理页调整。',
            '若快速鍵衝突，請在瀏覽器的擴充功能管理頁調整。',
            'You can change the shortcut in your browser’s extension settings.',
          )}
        </p>
        <hr />
        <DesktopVersion />
        <hr />
        <div className="line">
          <button type="submit" id="save" disabled={saving}>
            {t('保存设置', '儲存設定', 'Save settings')}
          </button>
          {error ? (
            <span role="alert">{error}</span>
          ) : (
            location.hash === '#saved' && <span role="status">{t('已保存', '已儲存', 'Saved')}</span>
          )}
        </div>
      </form>
      <footer>
        <a href="restore.html">{t('恢复与迁移', '還原與移轉', 'Recovery and migration')}</a>
      </footer>
    </main>
  )
}

async function start() {
  await initializeLocale()
  document.title = t('扩展设置', '擴充功能設定', 'Extension settings') + ' · Yopo'
  const prefs = await browser.storage.local.get(['dashboardPublic', 'dashboardNewTab'])
  createRoot(document.getElementById('root')!).render(
    <Options showPublic={prefs.dashboardPublic !== false} openNew={prefs.dashboardNewTab === true} />,
  )
}
void start()
