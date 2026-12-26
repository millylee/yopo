import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { browser } from 'wxt/browser'
import { BrandLogo } from '@yopo/ui'
import { asLocale, currentLocale, initializeLocale, t } from '../../i18n'
import '../dashboard/surface.css'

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
        <span className="muted">v{manifest.version}</span>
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
