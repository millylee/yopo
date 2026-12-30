import { useLayoutEffect, useRef, useState } from 'react'
import type { WebState } from '@yopo/protocol'
import { Button, DesktopUpdate, Icon } from '@yopo/ui'
import { locale, t } from './i18n'
import { client } from './useLibrary'
import { useWorkspace } from './workspace'

const nativePopover = typeof HTMLElement.prototype.showPopover === 'function' &&
  'popoverTargetElement' in HTMLButtonElement.prototype

export function syncIssueCount({ defaultSync, sync }: WebState) {
  return sync.filter(c => c.error || c.conflict).length + (defaultSync.error || defaultSync.conflict ? 1 : 0)
}

export function LanguageSelect({ id }: { id: string }) {
  const { data, busy, connectionError, run } = useWorkspace()
  if (!data.locale) return null

  function change(locale: string) {
    if (locale !== 'zh-CN' && locale !== 'zh-TW' && locale !== 'en') return
    const message = locale === 'en' ? 'Language updated' : locale === 'zh-TW' ? '語言已更新' : '语言已更新'
    void run({ action: 'preferences', locale }, message)
  }

  return <select id={id} aria-label={t("界面语言")} value={data.locale} disabled={busy || !!connectionError}
    onChange={e => change(e.target.value)}>
    <option value="zh-CN">简体中文</option>
    <option value="zh-TW">繁體中文</option>
    <option value="en">English</option>
  </select>
}

export function Settings({ dark, toggleTheme }: { dark: boolean; toggleTheme(): void }) {
  const { data, visit, connectionError, refresh } = useWorkspace()
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const sync = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const issues = syncIssueCount(data)
  const channel = data.buildChannel && {
    local: t("本地构建"), preview: t("预览版"), release: t("正式版"),
  }[data.buildChannel]
  const alert = connectionError ? 'offline' : issues ? 'error' : data.syncPaused ? 'paused' : undefined

  useLayoutEffect(() => {
    if (open) sync.current?.focus()
  }, [open])

  useLayoutEffect(() => {
    if (!open) return
    const button = trigger.current!
    const popup = panel.current!
    const close = () => nativePopover ? popup.hidePopover() : setOpen(false)
    function position() {
      const { bottom, right } = button.getBoundingClientRect()
      if (bottom < 0) return close()
      popup.style.setProperty('--settings-right', document.documentElement.clientWidth - right + 'px')
      popup.style.setProperty('--settings-top', Math.max(12, bottom + 10) + 'px')
    }
    function leave(e: Event) {
      if (e.target instanceof Node && !button.contains(e.target) && !popup.contains(e.target)) close()
    }
    function escape(e: KeyboardEvent) {
      if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented) return
      // Safari does not focus a button on pointer activation, so restore it explicitly.
      e.preventDefault()
      close()
      button.focus({ preventScroll: true })
    }
    position()
    window.addEventListener('resize', position)
    window.addEventListener('scroll', position)
    window.addEventListener('hashchange', close)
    document.addEventListener('focusin', leave)
    document.addEventListener('keydown', escape)
    if (!nativePopover) document.addEventListener('pointerdown', leave)
    return () => {
      window.removeEventListener('resize', position)
      window.removeEventListener('scroll', position)
      window.removeEventListener('hashchange', close)
      document.removeEventListener('focusin', leave)
      document.removeEventListener('pointerdown', leave)
      document.removeEventListener('keydown', escape)
    }
  }, [open, data.locale])

  return <>
    <Button ref={trigger} className="settings" data-act="settings" data-alert={alert}
      title={t("设置")} aria-label={t("设置")} aria-haspopup="dialog" aria-expanded={open}
      aria-controls="settings-panel" popoverTarget={nativePopover ? 'settings-panel' : undefined}
      onClick={nativePopover ? undefined : () => setOpen(!open)}>
      <Icon name="settings"/><span>{t("设置")}</span>
    </Button>
    <div ref={panel} className="settings-panel" id="settings-panel" role="dialog" aria-labelledby="settings-title"
      popover={nativePopover ? 'auto' : undefined} hidden={!nativePopover && !open}
      onToggle={e => setOpen(e.newState === 'open')}>
      <h2 id="settings-title">{t("设置")}</h2>
      <Button ref={sync} className="settings-link" data-act="sync" onClick={() => visit('sync')}>
        <Icon name="sync"/>
        <span className="settings-label">
          <strong>{t("同步设置")}</strong>
          <small>WebDAV · S3</small>
          {data.syncPaused && <small className="settings-alert" data-state="paused">{t("远端同步已暂停")}</small>}
          {issues > 0 && <small className="settings-alert" data-state="error">{t("同步异常")} · {issues}</small>}
        </span>
        <Icon name="arrow"/>
      </Button>
      {data.spacePrefsVersion === 1 && <Button className="settings-link" data-act="workspaces" onClick={() => visit('workspaces')}>
        <Icon name="space"/><span className="settings-label">{t("空间管理")}</span><Icon name="arrow"/>
      </Button>}
      <div className="settings-preferences">
        {data.locale && <label className="settings-row">
          <span>{t("界面语言")}</span><LanguageSelect id="settings-language"/>
        </label>}
        <div className="settings-row">
          <span>{t("外观")}</span>
          <div className="settings-theme" role="group" aria-label={t("外观")}>
            <Button data-theme="light" aria-pressed={!dark} onClick={() => { if (dark) toggleTheme() }}>
              <Icon name="sun"/>{t("浅色")}
            </Button>
            <Button data-theme="dark" aria-pressed={dark} onClick={() => { if (!dark) toggleTheme() }}>
              <Icon name="moon"/>{t("深色")}
            </Button>
          </div>
        </div>
      </div>
      <div className="settings-footer">
        <span className="settings-status" role="status">
          <span className={connectionError ? 'dot off' : 'dot'}/>
          {connectionError ? t("本地服务已断开") : t("本地服务已连接")}
        </span>
        {connectionError && <Button className="settings-retry" data-act="settings-retry" onClick={() => refresh(true)}>
          <Icon name="reload"/>{t("重试")}
        </Button>}
        {data.daemonVersion && <small className="settings-version">
          {channel && channel + ' · '}v{data.daemonVersion}{data.buildId && ' · ' + data.buildId}
        </small>}
        <DesktopUpdate locale={locale()} key={[data.daemonVersion, data.buildChannel, data.buildId].join('-')}
          check={async () => data.desktopUpdateVersion === 1 ? {
            installed: { version: data.daemonVersion, buildId: data.buildId, buildChannel: data.buildChannel },
            latest: await client.checkDesktopUpdate(),
          } : null}/>
        <div className="settings-updates">
          <a href="https://yopo.milly.me/#install" target="_blank" rel="noopener noreferrer">{t("查看更新")} ↗</a>
          <a href="https://github.com/millylee/yopo/releases" target="_blank" rel="noopener noreferrer">{t("更新说明")} ↗</a>
        </div>
      </div>
    </div>
  </>
}
