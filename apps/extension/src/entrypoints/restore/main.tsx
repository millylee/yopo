import { messageText, usePageLocale } from '../../presentation'
import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { browser } from 'wxt/browser'
import { BrandLogo, Button, displayBookmarkUrl } from '@yopo/ui'
import type { ProfileState, RecoveryPreview, RecoveryRequest, RecoveryResponse } from '@yopo/protocol'
import { initializeLocale, t } from '../../i18n'
import './style.css'

function recoveryError(message: string) {
  const translations: Record<string, [string, string]> = {
    '未知消息': ['請先升級 Yopo 桌面程式。', 'Update Yopo desktop to search for switch backups.'],
    '仅支持核对原 Chromium 配置中的单一本机书签来源。': [
      '只支援原 Chromium 設定檔中的單一本機書籤來源。', 'Use the original Chromium profile with only local bookmarks.',
    ],
    '没有可核对的本机切换备份，请使用原配置的完整备份。': [
      '找不到可核對的本機切換備份，請使用原設定檔的完整備份。', 'No matching local switch backup. Use a full backup of the original profile.',
    ],
    '查找切换备份超时，请稍后重试。': ['尋找切換備份逾時，請稍後重試。', 'Search timed out. Try again later.'],
    '备份查找超过限制，请使用完整备份。': ['備份搜尋超出限制，請使用完整備份。', 'Search limit reached. Use a full backup.'],
    '原绑定仍有离线操作，请先完成本机同步。': ['原綁定仍有離線操作，請先完成本機同步。', 'Finish pending offline changes in the original profile first.'],
    '无法验证本机切换备份。': ['無法驗證本機切換備份。', 'Could not verify the switch backup.'],
    '本机目录标识无效。': ['本機目錄識別碼無效。', 'Invalid local folder IDs.'],
  }
  const entry = Object.hasOwn(translations, message) && translations[message]
  return entry ? t(message === '未知消息' ? '请先升级 Yopo 桌面程序。' : message, ...entry) : messageText(message)
}

async function call(message: RecoveryRequest) {
  const reply: RecoveryResponse | undefined = await browser.runtime.sendMessage(message)
  if (!reply)
    throw new Error(
      t('扩展没有响应，请刷新。', '擴充功能沒有回應，請重新整理。', 'No response. Refresh the page.'),
    )
  if ('error' in reply) throw new Error(reply.error)
  return reply.result
}

function download(text: string) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
  link.download = 'yopo-native-' + Date.now() + '.json'
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(link.href), 5000)
}

function Recovery() {
  usePageLocale(() => t('恢复与迁移', '還原與移轉', 'Recovery and migration'))
  const [profile, setProfile] = useState<ProfileState>()
  const [preview, setPreview] = useState<RecoveryPreview>()
  const [authorized, setAuthorized] = useState(false)
  const [disabledOld, setDisabledOld] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [limit, setLimit] = useState(100)
  async function run(message: RecoveryRequest) {
    if (busy) return
    setBusy(true)
    setError('')
    setNotice('')
    setPreview(undefined)
    setAuthorized(false)
    setDisabledOld(false)
    setLimit(100)
    try {
      const data = await call(message)
      if (data.kind === 'profile') {
        setProfile(data)
        if (data.migrated)
          setNotice(
            t(
              '迁移完成，原生书签未改动。请保持旧扩展停用，在新扩展中核对后点击「继续」。',
              '移轉完成，原生書籤未改動。請保持舊擴充功能停用，在新擴充功能中核對後點擊「繼續」。',
              'Migration complete. No bookmarks changed. Keep the old extension disabled, verify the new one, then resume.',
            ),
          )
        else if (data.restored)
          setNotice(
            t('已补回', '已補回', 'Restored') +
              ' ' +
              data.restored +
              ' ' +
              t(
                '项。同步仍暂停，请在扩展中核对后再继续。',
                '項。同步仍暫停，請在擴充功能中核對後再繼續。',
                'items. Sync remains paused until you verify and resume.',
              ),
          )
      } else if (data.kind === 'export') {
        download(data.text)
        setNotice(
          t(
            '请妥善保管备份，内容包含私人网址。',
            '請妥善保管備份，內容包含私人網址。',
            'Keep the backup private. It contains bookmark URLs.',
          ),
        )
      } else setPreview(data)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      if (message.cmd !== 'recoveryStatus') {
        const state = await call({ cmd: 'recoveryStatus' }).catch(() => null)
        if (state?.kind === 'profile') setProfile(state)
      }
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    void run({ cmd: 'recoveryStatus' })
  }, [])
  const resume = profile?.resume
  const importable = profile && !profile.pending && (!profile.bound || profile.paused)
  const relink = preview?.relink
  const migration = preview?.mode === 'migrate' || !!relink
  return (
    <main>
      <header>
        <BrandLogo lightSrc="/icons/yopo.svg" darkSrc="/icons/yopo-dark.svg" width={112} alt="Yopo" />
        <Button id="refresh" disabled={busy} onClick={() => run({ cmd: 'recoveryStatus' })}>
          {t('刷新状态', '重新整理狀態', 'Refresh')}
        </Button>
      </header>
      <h1>{t('恢复与迁移', '還原與移轉', 'Recovery and migration')}</h1>
      <p>
        {t(
          '在原浏览器配置中补回缺失项，或在同一配置内把绑定迁移到新版扩展。',
          '在原瀏覽器設定檔中補回缺少的項目，或在同一設定檔內把綁定移轉到新版擴充功能。',
          'Restore missing items or transfer your binding to a different extension ID in this same browser profile.',
        )}
      </p>
      {error && (
        <div id="error" className="warning" role="alert">
          {recoveryError(error)}
        </div>
      )}
      {notice && (
        <div id="notice" role="status">
          {notice}
        </div>
      )}
      {busy && (
        <p role="status">
          {t('正在核对，请勿移动书签…', '正在核對，請勿移動書籤…', 'Checking. Please leave bookmarks unchanged…')}
        </p>
      )}
      {profile && (
        <section>
          <h2>
            {profile.bound
              ? t('当前配置', '目前設定檔', 'Current profile')
              : t('接收旧扩展的绑定', '接收舊擴充功能的綁定', 'Import an existing binding')}
          </h2>
          <p>
            <code>{profile.extensionId}</code>
          </p>
          {profile.relinkPending && <>
            <p>{t(
              '首次同步仍暂停。如两边的书签有变化，请重新核对。重复项只在目录、标题和网址均一致且你确认后才关联。',
              '首次同步仍暫停。如兩端書籤有變更，請重新核對。重複項目只在資料夾、標題和網址均一致且經你確認後才建立關聯。',
              'First sync is paused. Review any changes. A new bookmark on both sides can be linked only if the folder, title and URL match and you confirm.',
            )}</p>
            <Button id="discover-binding" disabled={busy || !importable}
              onClick={() => run({cmd: 'recoveryPreview', discover: true})}>
              {t('重新核对首次同步', '重新核對首次同步', 'Review first sync again')}
            </Button>
          </>}
          {profile.bound && !profile.relinkPending && (
            <p>
              {t(
                '先同步至队列清空，再从弹窗暂停并刷新本页。完整备份包含当前书签层级、原生 ID 和映射。',
                '先同步至佇列清空，再從彈出視窗暫停並重新整理本頁。完整備份包含目前書籤層級、原生 ID 和對應關係。',
                'Sync until the queue is empty, pause in the popup, then refresh here. A full backup includes the current hierarchy, IDs and mappings.',
              )}
            </p>
          )}
          {!profile.bound && (
            <>
            <p>
              {t(
                '先在原扩展中同步、暂停并生成完整备份，再停用原扩展。请勿卸载或同时启用两个扩展。',
                '先在原擴充功能中同步、暫停並產生完整備份，再停用原擴充功能。請勿解除安裝或同時啟用兩個擴充功能。',
                'Sync and pause in the old extension, export a full backup, then disable it. Do not uninstall it or enable both extensions together.',
              )}
            </p>
            <Button id="discover-binding" disabled={busy || !importable}
              onClick={() => run({cmd: 'recoveryPreview', discover: true})}>
              {t('查找本机切换备份', '尋找本機切換備份', 'Find a local switch backup')}
            </Button>
            <p>{t(
              '如果旧扩展已不可用，请在原 Chrome 或 Edge 配置中查找。只支持单一本机书签来源。查找和预览不会修改书签。',
              '舊擴充功能無法使用時，請在原 Chrome 或 Edge 設定檔中尋找。只支援單一本機書籤來源。搜尋和預覽不會修改書籤。',
              'If the old extension is unavailable, search in your original Chrome or Edge profile. Local bookmarks only. Searching and previewing leave bookmarks unchanged.',
            )}</p>
            </>
          )}
          {profile.bound && !profile.relinkPending && (
            <Button
              id="export-profile"
              disabled={busy || !importable}
              onClick={() => run({ cmd: 'recoveryExport' })}
            >
              {t('生成完整备份', '產生完整備份', 'Export full backup')}
            </Button>
          )}
          {profile.pending && !resume && (
            <p className="warning">
              {t(
                '请先处理未完成的任务或待提交操作。',
                '請先處理未完成的工作或待提交操作。',
                'Complete pending operations first.',
              )}
            </p>
          )}
          {resume && (
            <>
              <p>
                {t('恢复进度', '還原進度', 'Recovery progress')} {resume.done} / {resume.total}
              </p>
              <label>
                <input
                  id="accept-resume"
                  type="checkbox"
                  checked={authorized}
                  onChange={(e) => setAuthorized(e.target.checked)}
                />
                {t(
                  '我已核对中断现场，同意接续完全匹配的步骤。',
                  '我已核對中斷現場，同意接續完全相符的步驟。',
                  'I verified the interrupted operation. Continue only from an exact match.',
                )}
              </label>
              <Button
                id="resume"
                disabled={busy || !authorized}
                onClick={() => run({ cmd: 'recoveryResume', confirmed: true })}
              >
                {t('重试恢复', '重試還原', 'Resume recovery')}
              </Button>
            </>
          )}
        </section>
      )}
      {importable && !profile.relinkPending && (
        <section>
          <h2>{t('选择原生备份', '選擇原生備份', 'Choose a native backup')}</h2>
          <p>
            {t(
              '仅使用自己导出的 JSON。先查看差异，再决定是否写入。不会覆盖、删除或移动现有条目。',
              '僅使用自己匯出的 JSON。先檢視差異，再決定是否寫入。不會覆寫、刪除或移動現有項目。',
              'Choose a JSON backup you created. Review the differences first. Existing bookmarks will not be overwritten, deleted or moved.',
            )}
          </p>
          <input
            id="backup-file"
            type="file"
            accept=".json,application/json"
            disabled={busy}
            onChange={async (e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (!file) return
              setPreview(undefined)
              setNotice('')
              setError('')
              if (file.size > 32 * 1024 * 1024) {
                setError(t('备份不能超过 32 MiB。', '備份不能超過 32 MiB。', 'Maximum backup size is 32 MiB.'))
                return
              }
              try {
                await run({ cmd: 'recoveryPreview', text: await file.text() })
              } catch {
                setError(t('无法读取文件。', '無法讀取檔案。', 'Cannot read file.'))
              }
            }}
          />
        </section>
      )}
      {preview && (
        <section id="recovery-preview">
          <h2>
            {relink ? t('找回绑定预览', '找回綁定預覽', 'Review recovered binding') : migration
              ? t('迁移预览', '移轉預覽', 'Migration preview')
              : t('恢复预览', '還原預覽', 'Recovery preview')}
          </h2>
          <p>
            {preview.active} · {preview.dual ? t('本机和账户', '本機和帳戶', 'Local and account') : preview.scope}
          </p>
          {preview.mode === 'migrate' && (
            <p>
              <code>{preview.sourceId}</code> → <code>{profile?.extensionId}</code>
            </p>
          )}
          {relink ? <>
            <p>{t('切换备份', '切換備份', 'Switch backup')} · {new Date(relink.at).toLocaleString()}</p>
            <p id="binding-counts">
              {t('已核对映射', '已核對對應關係', 'Verified mappings')} {preview.counts.matched} ·{' '}
              {t('保留为私有', '保留為私人', 'Kept private')} {relink.privateNodes} ·{' '}
              {t('浏览器新增', '瀏覽器新增', 'New in browser')} {relink.uploads.length} ·{' '}
              {t('Yopo 新增', 'Yopo 新增', 'New in Yopo')} {relink.downloads}
            </p>
            <p>{t(
              '以上数量含文件夹。确认后只恢复绑定并暂停同步。点击「继续」后，Yopo 的新增项会写入浏览器，以下条目会写入对应空间，并随该空间同步到已配置的存储。固定项和本机存档保持私有。',
              '以上數量含資料夾。確認後只恢復綁定並暫停同步。點選「繼續」後，Yopo 的新增項目會寫入瀏覽器，下列項目會寫入對應空間，並隨該空間同步至已設定的儲存服務。固定項目和本機封存保持私人。',
              'Counts include folders. Confirming restores only the binding and keeps sync paused. When you resume, new Yopo items will appear in your browser. The items below will join their spaces and sync to configured storage. Pins and local archives stay private.',
            )}</p>
            <ul id="binding-uploads">
              {relink.uploads.slice(0, limit).map((a, i) => (
                <li key={i}><b>{displayBookmarkUrl(a.title)}</b><small>{a.path.replace(/https?:\/\/\S+/gi, displayBookmarkUrl)}</small></li>
              ))}
              {relink.uploads.length > limit && <li>
                <Button onClick={() => setLimit(limit + 100)}>{t('显示更多', '顯示更多', 'Show more')}</Button>
              </li>}
            </ul>
            {relink.reused && <>
              <p>{t(
                '两边都有以下新增书签。确认后沿用已有记录，保留浏览器原件，跳过重复上传和下载。',
                '兩端都有以下新增書籤。確認後沿用現有紀錄，保留瀏覽器原件，略過重複上傳和下載。',
                'These new bookmarks exist on both sides. Confirm to link the existing entries and keep the browser originals without copying them.',
              )}</p>
              <ul id="binding-reused">
                {relink.reused.slice(0, limit).map((a, i) => (
                  <li key={i}><b>{displayBookmarkUrl(a.title)}</b><small>{a.path.replace(/https?:\/\/\S+/gi, displayBookmarkUrl)}</small></li>
                ))}
                {relink.reused.length > limit && <li>
                  <Button onClick={() => setLimit(limit + 100)}>{t('显示更多', '顯示更多', 'Show more')}</Button>
                </li>}
              </ul>
            </>}
          </> : <p id="counts">
            {t('匹配', '符合', 'Matched')} {preview.counts.matched} ·{' '}
            {t('保留新增项', '保留新增項目', 'Kept extras')} {preview.counts.retained} ·{' '}
            {t('待补回', '待補回', 'To restore')} {preview.counts.folders} {t('个文件夹', '個資料夾', preview.counts.folders === 1 ? 'folder' : 'folders')}{' '}
            · {preview.counts.bookmarks} {t('个书签', '個書籤', preview.counts.bookmarks === 1 ? 'bookmark' : 'bookmarks')}
          </p>}
          {preview.additions.length > 0 && (
            <ul>
              {preview.additions.slice(0, limit).map((a, i) => (
                <li key={i}>
                  <b>{displayBookmarkUrl(a.title)}</b>
                  <small>{a.path.replace(/https?:\/\/\S+/gi, displayBookmarkUrl)}</small>
                </li>
              ))}
              {preview.additions.length > limit && (
                <li>
                  <Button onClick={() => setLimit(limit + 100)}>{t('显示更多', '顯示更多', 'Show more')}</Button>
                </li>
              )}
            </ul>
          )}
          {preview.conflicts.length > 0 ? (
            <div className="warning" id="conflicts">
              {preview.conflicts.map((text, i) => (
                <p key={i}>{messageText(text).replace(/https?:\/\/\S+/gi, displayBookmarkUrl)}</p>
              ))}
            </div>
          ) : (
            <>
              <p>
                {migration
                  ? t(
                      '仅接收映射和私有范围，不导入旧队列或任务。',
                      '僅接收對應關係和私人範圍，不匯入舊佇列或工作。',
                      'Only verified mappings and private boundaries transfer. No old tasks or queues are imported.',
                    )
                  : t(
                      '确认后仅补回缺失项，浏览器会分配新 ID。Google 或 Firefox Sync 可能同步这些更改。',
                      '確認後僅補回缺少的項目，瀏覽器會分配新 ID。Google 或 Firefox Sync 可能同步這些變更。',
                      'Only missing entries are recreated with new IDs. Google or Firefox Sync may copy these changes.',
                    )}
              </p>
              {migration && (
                <label>
                  <input
                    type="checkbox"
                    id="old-disabled"
                    checked={disabledOld}
                    onChange={(e) => setDisabledOld(e.target.checked)}
                  />
                  {relink ? t(
                    '我确认这是原浏览器配置，旧扩展已停用或卸载。',
                    '我確認這是原瀏覽器設定檔，舊擴充功能已停用或解除安裝。',
                    'This is the original browser profile. The old extension is disabled or removed.',
                  ) : t(
                    '我已停用旧扩展，仍保留原配置和备份。',
                    '我已停用舊擴充功能，仍保留原設定檔和備份。',
                    'I disabled the old extension and kept its data and backup.',
                  )}
                </label>
              )}
              <label>
                <input
                  id="accept"
                  type="checkbox"
                  checked={authorized}
                  onChange={(e) => setAuthorized(e.target.checked)}
                />
                {t(
                  '我已核对以上差异和来源，同意继续。',
                  '我已核對以上差異和來源，同意繼續。',
                  'I verified the differences and source. Proceed.',
                )}
              </label>
              <Button
                className="primary"
                id="apply"
                disabled={busy || !authorized || (migration && !disabledOld)}
                onClick={() =>
                  run({
                    cmd: 'recoveryApply',
                    token: preview.token,
                    confirmed: true,
                    previousDisabled: disabledOld,
                  })
                }
              >
                {relink ? t('确认找回绑定', '確認找回綁定', 'Restore binding') : migration
                  ? t('确认迁移', '確認移轉', 'Confirm migration')
                  : t('确认恢复', '確認還原', 'Restore missing items')}
              </Button>
            </>
          )}
        </section>
      )}
    </main>
  )
}

initializeLocale().then(() => {
  document.title = t('恢复与迁移', '還原與移轉', 'Recovery and migration') + ' · Yopo'
  createRoot(document.getElementById('root')!).render(<Recovery />)
})
