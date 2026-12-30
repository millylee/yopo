import { useEffect, useState } from 'react'
import { browser } from 'wxt/browser'
import { currentLocale, initializeLocale, t } from './i18n'

// Refresh existing views without reloading the page or discarding an open form.
export function usePageLocale(title: () => string) {
  const [, setLocale] = useState(currentLocale)
  useEffect(() => {
    const changed = (changes: Record<string, unknown>, area: string) => {
      if (area === 'local' && 'locale' in changes) void initializeLocale().then(() => setLocale(currentLocale()))
    }
    browser.storage.onChanged.addListener(changed)
    return () => browser.storage.onChanged.removeListener(changed)
  }, [])
  useEffect(() => {
    document.title = title() + ' · Yopo'
  }, [title])
}

// Only the non-editable shared label belongs to Yopo. Even built-in work
// and home names are editable, so keep them exactly as stored.
export function spaceLabel(s: { id: string; name: string }) {
  return s.id === 'public' && s.name === '公共空间' ? t('公共空间', '公共空間', 'Shared') : s.name
}

const messages: Record<string, [string, string]> = {
  '找回绑定后书签已变化。请在「恢复与迁移」重新核对首次同步。': [
    '找回綁定後書籤已變更。請在「還原與移轉」重新核對首次同步。',
    'Bookmarks changed after recovery. Review the first sync again in Recovery and migration.',
  ],
  '切换备份与当前书签不一致，已停止找回。请核对原配置和完整备份。': [
    '切換備份與目前書籤不一致，已停止找回。請核對原設定檔和完整備份。',
    'Bookmarks differ from the switch backup. Check your original profile and full backup.',
  ],
  '书签栏与服务中有重叠或无法确认的新增项，请先核对。': [
    '書籤列與服務中有重疊或無法確認的新增項目，請先核對。',
    'Review overlapping or unverified additions before proceeding.',
  ],
  '请先核对同名目录。确认合并，或在浏览器中更名后重新预览。': [
    '請先核對同名資料夾。確認合併，或在瀏覽器中重新命名後再預覽。',
    'Review the matching folders. Confirm the merge or rename them in the browser and preview again.',
  ],
  '固定目录与空间目录部分重合。请在浏览器中核对同名目录，移至其他书签或更名后再同步。': [
    '固定資料夾與空間資料夾部分重疊。請在瀏覽器中核對同名資料夾，移至其他書籤或重新命名後再同步。',
    'A pinned folder overlaps with a space folder. Review it in the browser, rename it or move it to Other bookmarks, then sync again.',
  ],
  '托管书签仍在浏览器中，但已移出管理范围。未传播删除，请将它移回原目录后重新同步。': [
    '書籤仍在瀏覽器中，但已移出管理範圍。未同步刪除，請移回原目錄後再同步。',
    'This bookmark moved outside its managed folder. Nothing was deleted. Move it back and sync again.',
  ],
  '有未完成的书签恢复，请先打开「恢复与迁移」继续。': [
    '尚有未完成的書籤還原，請開啟「還原與移轉」繼續。',
    'Open Recovery and migration to finish the interrupted task.',
  ],
  '浏览器正在导入书签，导入结束后会自动同步。': [
    '瀏覽器正在匯入書籤，完成後會自動同步。',
    'Your browser is importing bookmarks. Sync will resume when the import finishes.',
  ],
  '未收到书签导入完成通知。请核对导入已结束，再点「立即同步」或「继续」。': [
    '未收到書籤匯入完成通知。請確認匯入已結束，再點「立即同步」或「繼續」。',
    'Import completion was not reported. Verify that the import finished, then choose Sync now or Resume.',
  ],
  '检测到旧固定项或本机存档中的书签被拖入托管区域。未上传，请先移回原目录并同步。': [
    '舊固定或封存項目被移至管理區域。未上傳，請移回原處再同步。',
    'A private or archived item moved into a managed folder. Nothing was uploaded. Move it back and sync.',
  ],
  '跨空间拖动同时包含其他变化。未提交，请把条目移回原目录，先同步其他修改。': [
    '跨空間拖曳同時包含其他變更。未提交，請移回原目錄並先同步其他修改。',
    'Other changes accompanied a move between spaces. Move the items back and sync those changes first.',
  ],
  '检测到跨来源移动，请将条目移回原来的本机或账户目录。': [
    '偵測到跨來源移動，請移回原本的本機或帳戶目錄。',
    'Move these items back to their original local or account folder.',
  ],
  '目标目录已存在内容相同的书签或完整文件夹。未提交，请移回原目录并核对。': [
    '目標目錄已有相同的書籤或完整資料夾。請移回原處並核對。',
    'The destination already contains the same bookmark or folder. Move it back and verify the original.',
  ],
  '账户来源尚未恢复，请先核对原目录后再跨空间移动。': [
    '帳戶來源尚未恢復，請先檢查原目錄再跨空間移動。',
    'Verify the returning account before moving items between spaces.',
  ],
  '书签目录或进度已变化，请重新核对。': [
    '書籤目錄或進度已變更，請重新核對。',
    'The folders or operation progress changed. Review again.',
  ],
  '请先同步当前书签的改动，再接入新增来源。': [
    '請先同步目前書籤的變更，再連接新增來源。',
    'Sync bookmark changes before connecting another source.',
  ],
  '账户目录暂不可用，请等它恢复后接入新空间。': [
    '帳戶目錄暫時無法使用，請等待恢復後再連接新空間。',
    'Account folders are unavailable. Wait for them to return before connecting another space.',
  ],
  '预览后书签或来源已变化，请重新同步和预览。': [
    '預覽後書籤或來源已變更，請重新同步並預覽。',
    'The bookmarks or source changed after preview. Sync and preview again.',
  ],
  '移动过程中书签已变化，已保留备份和任务。请先核对并恢复移动前的书签。': [
    '移動時書籤已變更，已保留備份和工作。請核對並還原移動前的書籤。',
    'Bookmarks changed during the move. The backup and task were retained. Restore the original tree before retrying.',
  ],
  '公共空间已变化，请重新同步和预览。': [
    '公共空間已變更，請重新同步並預覽。',
    'Shared space changed. Sync and preview again.',
  ],
  '账户目录在恢复时已发生变化，已停止写入。': [
    '還原時帳戶目錄已變更，已停止寫入。',
    'Account folders changed during recovery. Writes stopped.',
  ],
  '空间已归档，请先在导航页恢复。': [
    '空間已封存，請先在導航頁還原。',
    'Restore this archived space on the dashboard first.',
  ],
  '切换前有新增修改，请先同步。': ['切換前有新變更，請先同步。', 'Sync new changes before switching spaces.'],
  '书签在执行期间发生变化。已暂停并保留切换前快照，请核对后重试。': [
    '執行時書籤已變更，已暫停並保留切換前快照，請核對後重試。',
    'Bookmarks changed during the switch. Review the preserved snapshot before retrying.',
  ],
  '管理列表已变化，请刷新后重新选择。': [
    '管理清單已變更，請重新整理後再選。',
    'The list changed. Refresh and select again.',
  ],
  '目标空间或所选内容中已有相同的条目或完整文件夹，请先核对，未执行移动。': [
    '目標空間或選取內容中已有相同項目或完整資料夾，請先核對。',
    'A matching bookmark or folder exists in the selection or destination. No move was made.',
  ],
  '请先处理同步冲突。仅支持在同一默认书签库或两个仅本地空间之间转移': [
    '請先處理同步衝突。只支援在相同預設書籤庫或兩個本機空間之間移轉。',
    'Resolve conflicts first. Moves require the same default library or two local-only spaces.',
  ],
  '部分固定书签不可见、被移走或重新编号，已停止自动导入。': [
    '部分固定書籤無法顯示、被移動或重新編號，已停止自動匯入。',
    'Some private pins are unavailable or have changed IDs. Automatic import stopped.',
  ],
  '部分原固定项不可见，请核对原生书签栏和来源。': [
    '部分舊固定項目無法顯示，請核對原生書籤列和來源。',
    'Some pins are missing. Verify the toolbar and bookmark source.',
  ],
  '另一来源已有相同内容，保留原件': [
    '另一來源已有相同內容，保留原件',
    'Same content in another source. Original preserved.',
  ],
  '条目受保护、来源不明或网址不受支持': [
    '項目受保護、來源不明或網址不受支援',
    'Protected item, unknown source or unsupported URL',
  ],
  '含受保护的条目，可单独选择其他子项': [
    '含受保護的項目，可單獨選擇其他子項目',
    'Contains protected entries. Choose other children individually.',
  ],
  '此项尚未绑定，若原固定项与之相同，可将它移入本空间以关联。': [
    '此項尚未綁定，可將相同的舊固定項目移至此空間以關聯。',
    'Unlinked. Move the matching private pin to this space to link it.',
  ],
  'Yopo 已暂停。请在扩展弹窗中继续同步后再移动。': [
    'Yopo 已暫停。請在擴充功能繼續同步後再移動。',
    'Yopo is paused. Resume sync before moving items.',
  ],
  '账户目录暂不可见，恢复并核对来源后再移动。': [
    '帳戶目錄暫時無法顯示，請還原並核對來源後再移動。',
    'Account folders are unavailable. Verify the original account before moving items.',
  ],
  '书签已改变，请先在扩展弹窗中同步，再刷新管理页。': [
    '書籤已變更，請先在擴充功能同步，再重新整理管理頁。',
    'Bookmarks changed. Sync in the popup, then refresh this page.',
  ],
  '请先通过扩展接入浏览器书签。': [
    '請先透過擴充功能連接瀏覽器書籤。',
    'Connect your bookmarks in the popup first.',
  ],
  '请先升级并重启 Yopo 0.4 或更高版本的本地服务。': [
    '請先升級並重新啟動 Yopo 0.4 或更新版本的本機服務。',
    'Update to Yopo 0.4 or later and restart the desktop app.',
  ],
  '本地服务未连接。请检查 Yopo 是否已安装并注册到此浏览器。': [
    '本機服務未連線。請確認已安裝 Yopo 並為此瀏覽器註冊。',
    'Desktop connection unavailable. Check Yopo installation and browser registration.',
  ],
  '有未完成的操作或待核对的书签，请先在扩展弹窗中完成同步或恢复。': [
    '有未完成的操作或待核對的書籤，請先同步或還原。',
    'Complete pending sync or recovery in the popup first.',
  ],
  '书签仍在变化，请稍后再试。': ['書籤仍在變更，請稍後再試。', 'Bookmarks are changing. Please retry shortly.'],
  '书签缺失或被移出管理范围。同步已暂停，未向其他端传播删除。': [
    '書籤缺少或被移出管理範圍。同步已暫停，沒有將刪除同步到其他裝置。',
    'Bookmarks are missing or no longer managed. Sync paused. No deletion was sent.',
  ],
  '已在本机暂存，待服务确认。': ['已在本機暫存，等待服務確認。', 'Saved locally. Waiting for the desktop app.'],
  '原生书签或服务版本已变化，请重新预览。': [
    '原生書籤或服務版本已變更，請重新預覽。',
    'Bookmarks or service revision changed. Preview again.',
  ],
  '原生目录、来源或绑定身份不一致。请确认使用的是原浏览器配置文件。': [
    '原生目錄、來源或綁定身分不一致。請確認使用原瀏覽器設定檔。',
    'Mismatched bookmark folders or identities. Use the original browser profile.',
  ],
  '请先完成待处理任务和离线同步，再暂停扩展进行操作。': [
    '請先完成待處理工作與離線同步，再暫停擴充功能。',
    'Finish pending operations and offline sync, then pause the extension.',
  ],
  '无法识别这份书签备份。请使用 Yopo 原生备份 JSON。': [
    '無法識別此書籤備份。請使用 Yopo 原生備份 JSON。',
    'Unrecognized format. Use a Yopo native backup JSON.',
  ],
  '迁移需要原扩展暂停后生成的完整备份。旧版 JSON 仅用于原绑定恢复。': [
    '移轉需要舊擴充功能暫停後產生的完整備份。舊版 JSON 僅適用於還原原綁定。',
    'Migration requires a full backup made while paused. Older JSON only restores the original binding.',
  ],
  '此文件没有与当前空间完全匹配的原生快照。请检查切换前备份或使用完整备份。': [
    '檔案沒有符合目前空間的原生快照。請檢查切換前備份或使用完整備份。',
    'This file does not match the active space. Choose a matching snapshot or full backup.',
  ],
  '管理目录中有未核对的条目，请先完成误存处理。': [
    '管理目錄中有待核對項目，請先處理。',
    'Review misplaced items in Yopo folders first.',
  ],
  '当前空间的存放目录有待核对条目，请先处理。': [
    '目前空間的存放目錄有待核對項目，請先處理。',
    'Review misplaced items in the active space first.',
  ],
  '本机服务的托管记录已经变化。请先核对服务历史快照，不会覆盖新版本。': [
    '本機服務的管理紀錄已變更，請先核對歷史快照。',
    'The local library has changed. Review its snapshots before restoring.',
  ],
  '本机服务存在尚未落到浏览器的改动，请先核对。': [
    '本機服務有未同步至瀏覽器的變更，請先核對。',
    'The desktop app has changes pending in this browser. Review them first.',
  ],
  '当前配置没有需要补回的条目。': ['目前設定檔沒有需要補回的項目。', 'Nothing is missing in this profile.'],
  '有未完成的书签恢复，请打开「恢复与迁移」继续。': [
    '尚有未完成的書籤還原，請開啟「還原與移轉」繼續。',
    'Open Recovery and migration to finish your interrupted task.',
  ],
  '书签库已变化，请重新打开快捷收藏。': [
    '書籤庫已變更，請重新開啟快速收藏。',
    'Library changed. Reopen Quick save.',
  ],
  '所选空间或文件夹不可用。': ['所選空間或資料夾無法使用。', 'The selected space or folder is unavailable.'],
  '请填写有效的 HTTP 或 HTTPS 网址。': ['請填寫有效的 HTTP 或 HTTPS 網址。', 'Enter a valid HTTP or HTTPS URL.'],
  '网址或标题过长。': ['網址或標題過長。', 'URL or title is too long.'],
  '此目录已有相同网址，未重复收藏。': [
    '此目錄已有相同網址，未重複收藏。',
    'This URL is already in this folder. No duplicate was added.',
  ],
  '存在相同的旧固定项或未同步的修改，请先核对书签。': [
    '有相同的舊固定項目或未同步的修改，請先核對。',
    'A private pin matches or changes are pending. Check your bookmarks first.',
  ],
  '含无法安全移动的条目，请先在浏览器中核对来源、网址和写入权限。': [
    '有無法安全移動的項目，請先核對來源、網址與寫入權限。',
    'Check the source, URLs and write access before moving these items.',
  ],
  '请先恢复来源并完成待处理的同步，再核对这些书签。': [
    '請先還原來源並完成待處理的同步，再核對這些書籤。',
    'Reconnect the source and complete pending sync first.',
  ],
  '预览已失效或书签发生变化，请重新核对。': [
    '預覽已失效或書籤發生變更，請重新核對。',
    'Preview expired or bookmarks changed. Review again.',
  ],
  '原账户书签目录不再可见，可能与关闭 Chrome 书签同步或退出账户有关。已暂停，未将目录缺失当作删除。': [
    '原帳戶書籤目錄無法顯示，可能已關閉 Chrome 同步或登出。已暫停且未同步刪除。',
    'The original account folders disappeared. Check Chrome sync or sign-in. Sync is paused and nothing was deleted.',
  ],
  '本机目录已改变。已保留两边的映射，恢复原目录后再核对。': [
    '本機目錄已變更。已保留兩邊的對應關係，請先還原原目錄。',
    'Local folders changed. Both mappings are retained. Restore the original folders first.',
  ],
  '账户目录不完整或身份已改变，已暂停。请核对原账户，避免重复导入。': [
    '帳戶目錄不完整或身分已變更，已暫停。請核對原帳戶。',
    'Account folders are incomplete or identity changed. Verify the original account.',
  ],
  '浏览器没有提供完整的账户来源标识，已暂停并保留原映射。': [
    '瀏覽器沒有提供完整的帳戶來源識別碼，已暫停並保留原對應關係。',
    'Account identity is incomplete. Sync paused with original mappings retained.',
  ],
  '检测到旧固定项或本机存档中的书签被拖入托管区域。未上传，请先移回原目录并同步，旧固定项可通过「管理书签」转入。':
    [
      '偵測到舊固定或封存項目移至管理區域。未上傳，請移回原處後同步。',
      'Private or archived items moved into a managed folder. Nothing was uploaded. Move them back before syncing.',
    ],
}

const suffixes: [string, string, string][] = [
  [
    ' 中存在移动或重排，已阻止自动恢复。',
    ' 中有移動或重新排序，已停止自動還原。',
    ' contains moved or reordered items. Automatic recovery stopped.',
  ],
  [' 的内容或类型已改变。', ' 的內容或類型已變更。', ' changed content or type.'],
  [
    ' 已有相同内容的新 ID，请先核对。',
    ' 已有相同內容的新 ID，請先核對。',
    ' has a new ID with matching content. Review first.',
  ],
  [
    ' 的网址或分隔符不支持自动补回。',
    ' 的網址或分隔符號不支援自動補回。',
    ' has an unsupported URL or separator.',
  ],
]

// Translate only program messages. Never run translated text through HTML.
export function messageText(message: string) {
  if (currentLocale() === 'zh-CN') return message
  const translation = Object.hasOwn(messages, message) ? messages[message] : undefined
  if (translation) return t(message, translation[0], translation[1])
  for (const [zh, tw, en] of suffixes)
    if (message.endsWith(zh)) return message.slice(0, -zh.length) + t(zh, tw, en)
  return message
}
