import { useState } from 'react'
import { Button } from './Button'
import { desktopStatus, type DesktopBuild } from './desktopVersion'

interface Props {
  locale: 'zh-CN' | 'zh-TW' | 'en'
  check(): Promise<{ installed: DesktopBuild; latest: DesktopBuild } | null>
}

export function DesktopUpdate({ locale, check }: Props) {
  const [result, setResult] = useState<{
    status: ReturnType<typeof desktopStatus> | 'offline' | 'legacy'
    latest?: DesktopBuild
  }>()
  const [checking, setChecking] = useState(false)
  const t = (zh: string, tw: string, en: string) => locale === 'en' ? en : locale === 'zh-TW' ? tw : zh
  const messages = {
    current: t('桌面程序已是最新版本。', '桌面程式已是最新版本。', 'Your desktop app is up to date.'),
    available: t('有可用的桌面更新。', '有可用的桌面更新。', 'A desktop update is available.'),
    ahead: t('本机版本高于官网版本。', '本機版本高於官網版本。', 'Your desktop version is newer than the website build.'),
    local: t('本机为同版本的本地构建。', '本機為同版本的本機組建。', 'You have a local build of this version.'),
    stable: t('本机已是同版本正式版。', '本機已是同版本正式版。', 'You already have the stable release of this version.'),
    different: t('版本相同但构建不同，无法判断先后。', '版本相同但組建不同，無法判斷先後。', 'Different builds of the same version. Their order is unknown.'),
    unknown: t('无法确认当前构建。', '無法確認目前的組建。', 'The installed build could not be identified.'),
    legacy: t('此版本不支持检查更新，请到官网核对。', '此版本不支援檢查更新，請到官網核對。', 'This version cannot check for updates. Visit the website instead.'),
    offline: t('检查失败，请确认本机程序和网络后重试。', '檢查失敗，請確認本機程式與網路後再試。', 'Check your desktop app and network, then try again.'),
  }
  async function run() {
    if (checking) return
    setChecking(true)
    setResult(undefined)
    try {
      const response = await check()
      setResult(response ? {
        status: desktopStatus(response.installed, response.latest), latest: response.latest,
      } : { status: 'legacy' })
    } catch {
      setResult({ status: 'offline' })
    } finally {
      setChecking(false)
    }
  }
  return (
    <div className="desktop-update">
      <Button id="check-desktop-update" busy={checking} onClick={run}
        title={t('从 yopo.milly.me 获取签名清单，不会自动安装。', '從 yopo.milly.me 取得簽章清單，不會自動安裝。', 'Checks the signed manifest at yopo.milly.me. No automatic installation.')}>
        {checking ? t('正在检查…', '正在檢查…', 'Checking…') : t('检查桌面更新', '檢查桌面更新', 'Check desktop updates')}
      </Button>
      <div aria-live="polite" data-update={result?.status}>
        {result && messages[result.status]}
        {result?.latest && <div>
          {result.latest.buildChannel === 'release'
            ? t('官网正式版', '官網正式版', 'Website release')
            : t('官网预览版', '官網預覽版', 'Website preview')}
          {' · v'}{result.latest.version}{' · '}{result.latest.buildId}
        </div>}
      </div>
    </div>
  )
}
