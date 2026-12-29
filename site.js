if (location.hostname === 'yopo.milly.me' && location.protocol === 'http:') {
  location.replace('https://yopo.milly.me' + location.pathname + location.search + location.hash)
}

const labels = {
  setup: ['安装指南', '安裝指南'],
  privacy: ['隐私政策', '隱私權政策'],
  help: ['反馈', '回報問題'],
  lead: ['切换书签栏，', '切換書籤列，'],
  focus: ['工作生活各归位。', '工作生活各就位。'],
  intro: ['上班看项目文档，下班换成旅行攻略。常用链接放在公共空间，切换时一直都在。','上班看專案文件，下班換成旅遊攻略。常用連結放在共用空間，切換時一直都在。'],
  preview: ['桌面预览版','桌面預覽版'],
  copy: ['复制','複製'], copied: ['已复制','已複製'], terminal: ['终端','終端機'],
  copyHelp: ['请选中命令后手动复制。','請選取指令後手動複製。'],
  review: ['查看脚本 ↗','查看指令碼 ↗'], manual: ['手动下载','手動下載'], connect: ['连接浏览器','連接瀏覽器'],
  windows: ['在 Windows x64 的 PowerShell 中运行，安装后自动打开导航页。程序尚未签名。','請在 Windows x64 的 PowerShell 執行，安裝後會自動開啟導覽頁。程式尚未簽署。'],
  macos: ['在 Mac 终端运行，安装后自动打开导航页。应用使用临时签名，未经 Apple 公证。','請在 Mac 終端機執行，安裝後會自動開啟導覽頁。應用程式採用臨時簽章，未經 Apple 公證。'],
  linux: ['在 Linux 终端运行，安装后自动打开导航页。云同步需先解锁 Secret Service。','請在 Linux 終端機執行，安裝後會自動開啟導覽頁。雲端同步需先解鎖 Secret Service。'],
  manualTitle: ['手动下载桌面预览版','手動下載桌面預覽版'],
  checksums: ['查看签名清单与 SHA-256 ↗','檢視簽章清單與 SHA-256 ↗'],
  verify: ['一键安装会验证发布清单签名和安装包。手动下载后，请先核对 SHA-256。','一鍵安裝會驗證發行清單簽章與安裝檔。手動下載後，請先核對 SHA-256。'],
  unavailable: ['暂时无法获取下载列表，请稍后重试。','暫時無法取得下載清單，請稍後再試。'],
  winManual: ['程序尚未签名。解压到固定目录，双击 yopo.exe。','程式尚未簽署。解壓縮至固定資料夾，按兩下 yopo.exe。'],
  macManual: ['采用临时签名，未经 Apple 公证。','採用臨時簽章，未經 Apple 公證。'],
  linuxManual: ['云同步需先解锁 Secret Service。','雲端同步需先解鎖 Secret Service。'],
  manualGuide: ['手动下载后怎样安装？','手動下載後如何安裝？'],
  unixGuide: ['macOS 和 Linux · 解压 .tar.gz，在解压目录打开终端，依次运行 ./install.sh 和 ~/.local/bin/yopo open。','macOS 和 Linux · 解壓縮 .tar.gz，在解壓縮的資料夾開啟終端機，依序執行 ./install.sh 和 ~/.local/bin/yopo open。'],
  winGuide: ['Windows · 双击 yopo.exe 可直接使用导航页。如需连接浏览器，在解压目录打开 PowerShell，查看并运行 .\\install.ps1。脚本会联网下载并校验签名清单指定的安装包，自动配置连接。','Windows · 按兩下 yopo.exe 可直接使用導覽頁。如需連接瀏覽器，在解壓縮目錄開啟 PowerShell，檢視並執行 .\\install.ps1。指令碼會連線下載並驗證簽章清單指定的安裝套件，自動設定連線。'],
  commands: ['管理桌面程序','管理電腦版程式'],
  doctor: ['检查安装和连接','檢查安裝與連線'], start: ['启动服务','啟動服務'], restart: ['重启服务','重新啟動服務'],
  update: ['更新程序','更新程式'], uninstall: ['卸载程序，保留书签和设置','解除安裝，保留書籤與設定'],
  path: ['请打开新终端。如果 macOS 或 Linux 找不到 yopo，可改用 ~/.local/bin/yopo。','請開啟新的終端機。若 macOS 或 Linux 找不到 yopo，可改用 ~/.local/bin/yopo。'],
  calendar: ['日历','行事曆'], projects: ['项目','專案'], design: ['设计','設計'],
  photos: ['相册','相簿'], recipes: ['食谱','食譜'],
  spaces: ['书签栏空间','書籤列空間'], work: ['工作','工作'], home: ['家庭','家庭'], try: ['点选工作或家庭，试试切换书签栏','選擇工作或家庭，試試切換書籤列'],
  inside: ['看看 Yopo 怎么整理书签','看看 Yopo 如何整理書籤'],
  navigation: ['书签导航','書籤導覽'], settings: ['设置','設定'], library: ['书签管理','書籤管理'],
  organize: ['批量移动','批次移動'], dedupe: ['查找重复','尋找重複項目'], offline: ['离线浏览','離線瀏覽'],
  navHint: ['为常用书签添加封面，按空间和文件夹浏览收藏。','為常用書籤加入封面，依空間和資料夾瀏覽收藏。'],
  settingsHint: ['从右上角进入设置，配置 WebDAV 或 S3，切换语言和外观。','從右上角開啟設定，連接 WebDAV 或 S3，切換語言和外觀。'],
  libraryHint: ['查看当前空间与公共空间的书签和文件夹。','查看目前空間與共用空間的書籤和資料夾。'],
  moveHint: ['勾选书签和整个文件夹，确认去向后再移动。','勾選書籤和整個資料夾，確認目的地後再移動。'],
  dedupeHint: ['比较相同网址所在的目录，再决定保留哪一份。','比對相同網址所在的資料夾，再決定保留哪一份。'],
  offlineHint: ['本机服务已退出时，仍可在扩展中浏览缓存的书签。','電腦版已結束時，仍可在擴充功能中瀏覽快取的書籤。'],
  setupTitle: ['连接你的浏览器','連接你的瀏覽器'],
  one: ['一行命令即可安装 Yopo、为 Chrome、Edge 和 Firefox 注册本机程序，并打开本机导航页。想让浏览器书签栏跟着切换，再单独安装扩展。','一行指令即可安裝 Yopo、為 Chrome、Edge 和 Firefox 註冊本機程式，並開啟本機導覽頁。若想讓瀏覽器書籤列一起切換，再另外安裝擴充功能。'],
  license: ['许可证','授權條款'],
  first:['先备份原有书签','先備份原有書籤'],
  backup:['从浏览器导出一份 HTML 书签备份。同一套书签只交给一份扩展管理。','從瀏覽器匯出一份 HTML 書籤備份。同一套書籤只交給一個擴充功能管理。'],
  second:['安装商店版扩展','安裝商店版擴充功能'],
  chrome: ['在 Chrome 应用商店安装 · Chrome 134+ ↗','前往 Chrome 線上應用程式商店安裝 · Chrome 134+ ↗'],
  stores: ['Edge 134+ 和 Firefox 140+ 的扩展仍在审核中。桌面安装包不含扩展。','Edge 134+ 和 Firefox 140+ 的擴充功能仍在審核中。電腦版安裝檔不含擴充功能。'],
  choose:['选择要管理的书签','選擇要管理的書籤'],
  enable:['在扩展里检测连接并预览书签。先勾选一个测试文件夹，确认备份后再切换空间。','在擴充功能中檢查連線並預覽書籤。先勾選一個測試資料夾，確認備份後再切換空間。'],
  data:['本机备份可能包含未选中的书签。可选的 WebDAV 或 S3 同步会包含完整网址，浏览器自身的账号同步也可能传播变动。请选择对应的浏览器查看详情。','本機備份可能包含未選取的書籤。選用的 WebDAV 或 S3 同步會包含完整網址，瀏覽器的帳號同步也可能將變動套用至其他裝置。請選擇對應的瀏覽器查看細節。']
}
const el = id => document.getElementById(id)
const language = el('language')
const english = {
  navHint: 'Add covers to favorite bookmarks and browse by space or folder.',
  settingsHint: 'Open Settings at the top right to configure WebDAV or S3 and change the language or theme.',
  libraryHint: 'See your current space and shared bookmarks together.',
  moveHint: 'Select bookmarks and folders, then check the destination before moving them.',
  dedupeHint: 'Compare folder paths before deciding which copy to keep.',
  offlineHint: 'Browse cached bookmarks in the extension even when the desktop service is stopped.',
  photos:'Photos', recipes:'Recipes', copied:'Copied', terminal:'Terminal',
  windows:'Run in PowerShell on Windows x64. The unsigned app will open your local library.',
  macos:'Run in Terminal to open your local library. The app has an ad hoc signature and is not notarized by Apple.',
  linux:'Run in a Linux terminal to open your local library. Cloud sync requires an unlocked Secret Service.'
}
const elements = [...document.querySelectorAll('[data-t]')]
for (const node of elements) english[node.dataset.t] = node.textContent
const t = key => language.value === 'en' ? english[key] : labels[key][language.value === 'zh-TW' ? 1 : 0]
const platforms = [...document.querySelectorAll('[data-os]')]
const device = navigator.userAgentData?.platform || navigator.platform || navigator.userAgent
let platform = /mac/i.test(device) ? 'macos' : /linux/i.test(device) ? 'linux' : 'windows'
let copyTimer, copyAttempt = 0

function renderInstall() {
  ++copyAttempt
  clearTimeout(copyTimer)
  for (const button of platforms) button.setAttribute('aria-pressed',String(platform === button.dataset.os))
  const windows = platform === 'windows'
  el('shell').textContent = windows ? 'PowerShell' : t('terminal')
  el('script').href = 'https://yopo.milly.me/install.' + (windows ? 'ps1' : 'sh')
  el('command').textContent = windows ? 'irm https://yopo.milly.me/install.ps1 | iex' : 'curl -fsSL https://yopo.milly.me/install.sh | sh'
  el('platformNote').textContent = t(platform)
  el('copy').classList.remove('copied')
  el('copyText').textContent = t('copy')
  el('copyHelp').hidden = true
}
for (const button of platforms) button.onclick = () => {
  platform = button.dataset.os
  renderInstall()
}
el('copy').onclick = async () => {
  const attempt = ++copyAttempt
  const command = el('command')
  try {
    await navigator.clipboard.writeText(command.textContent)
  } catch {
    if (attempt !== copyAttempt) return
    const selection = window.getSelection()
    selection.selectAllChildren(command)
    try {
      if (!document.execCommand('copy')) throw new Error()
      selection.removeAllRanges()
    } catch {
      el('copyHelp').hidden = false
      return
    }
  }
  if (attempt !== copyAttempt) return
  el('copyHelp').hidden = true
  el('copy').classList.add('copied')
  el('copyText').textContent = t('copied')
  clearTimeout(copyTimer)
  copyTimer = setTimeout(renderInstall, 2300)
}

// This page only links to known packages. The installer authenticates the
// signed bytes and verifies each archive before it can run.
function packageLinks(text) {
  const lines = text.split('\n')
  const version = /^version ([0-9]{1,5}\.[0-9]{1,5}\.[0-9]{1,5})$/.exec(lines[2])?.[1]
  const build = /^build ([a-f0-9]{40})$/.exec(lines[3])?.[1]
  const source = /^source (pages|github)$/.exec(lines[5])?.[1]
  if (lines.length !== 12 || lines[11] || !/^[A-Za-z0-9+/]{512}$/.test(lines[0]) ||
      lines[1] !== 'yopo-install-v1' || !version || !build || !/^sequence [1-9][0-9]{9}$/.test(lines[4]) || !source) {
    throw new Error('Unexpected release header')
  }
  const base = source === 'pages' ? 'https://yopo.milly.me/downloads/desktop/' + build :
    'https://github.com/millylee/yopo/releases/download/v' + version
  const links = new Map()
  for (const line of lines.slice(6,11)) {
    const match = /^(windows-x64|(?:linux|macos)-(?:x64|arm64)) [a-f0-9]{64} ([a-zA-Z0-9._-]+)$/.exec(line)
    if (!match || links.has(match[1])) throw new Error('Unexpected download target')
    const target = match[1]
    const file = target === 'windows-x64' ? 'Yopo-Windows-x64-Store.zip' : 'yopo-' + version + '-' + target + '.tar.gz'
    if (file !== match[2]) throw new Error('Unexpected download filename')
    links.set(target, base + '/' + file)
  }
  return links
}
async function loadDownloads() {
  try {
    const response = await fetch('install/manifest-v1.txt',{credentials:'omit', cache:'no-cache', redirect:'error'})
    if (!response.ok) throw new Error()
    const links = packageLinks(await response.text())
    for (const link of document.querySelectorAll('[data-target]')) link.href = links.get(link.dataset.target)
    el('packages').hidden = false
  } catch {
    el('unavailable').hidden = false
  }
}

function switchSpace(home) {
  el('demo').classList.toggle('home',home)
  for (const button of document.querySelectorAll('[data-space]')) {
    const active = (button.dataset.space === 'home') === home
    button.setAttribute('aria-pressed',String(active))
    button.classList.toggle('active',active)
    button.querySelector('small').textContent = active ? '✓' : '→'
  }
  el('folder1').textContent = t(home ? 'photos' : 'projects')
  el('folder2').textContent = t(home ? 'recipes' : 'design')
}
for (const button of document.querySelectorAll('[data-space]')) button.onclick = () => switchSpace(button.dataset.space === 'home')
const slides = [...document.querySelectorAll('[data-slide]')]
const hints = {navigation:'navHint', settings:'settingsHint', '01-library':'libraryHint',
  '02-organize':'dedupeHint', '03-manage':'moveHint', '04-newtab':'offlineHint'}
function showPreview(button) {
  const name = button.dataset.slide
  const localize = name === 'navigation' || name === 'settings'
  const suffix = localize ? ({en:'-en', 'zh-CN':'', 'zh-TW':'-zh-TW'})[language.value] : ''
  const src = 'assets/' + name + suffix + '.png'
  const image = el('example')
  image.src = src
  image.alt = 'Yopo · ' + button.textContent
  el('example-link').href = src
  el('caption').textContent = t(hints[name])
  for (const slide of slides) slide.setAttribute('aria-pressed', String(slide === button))
}
for (const button of slides) button.onclick = () => showPreview(button)
function translate() {
  document.documentElement.lang = language.value
  document.title = 'Yopo · ' + t('spaces')
  for(const node of elements) node.textContent = t(node.dataset.t)
  renderInstall()
  switchSpace(el('demo').classList.contains('home'))
  showPreview(slides.find(button => button.getAttribute('aria-pressed') === 'true'))
  for (const link of document.querySelectorAll('#privacy a')) link.hash = language.value === 'en' ? 'en' : language.value === 'zh-TW' ? 'zh-Hant' : 'zh-Hans'
}
const locale = new URL(location.href).searchParams.get('lang') || navigator.language
language.value = /^zh-(TW|HK|MO|Hant)/i.test(locale) ? 'zh-TW' : /^zh/i.test(locale) ? 'zh-CN' : 'en'
language.onchange = () => {
  const url = new URL(location.href)
  url.searchParams.set('lang',language.value)
  history.replaceState(null,'',url)
  translate()
}
translate()
if (location.protocol === 'https:' || location.hostname === '127.0.0.1' || location.hostname === 'localhost') loadDownloads()
