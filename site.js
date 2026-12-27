const labels = {
  setup: ['安装指南', '安裝指南'],
  privacy: ['隐私政策', '隱私權政策'],
  help: ['反馈', '回報問題'],
  lead: ['切换书签栏，', '切換書籤列，'],
  focus: ['工作生活各归位。', '工作生活各就位。'],
  intro: ['上班用项目文档，下班换成旅行攻略。常用链接放在公共空间，切换时一直都在，文件夹也按你的顺序排列。','上班用專案文件，下班換成旅遊攻略。常用連結放在共用空間，切換時一直都在，資料夾也按你的順序排列。'],
  get: ['获取 Windows 版','取得 Windows 版'],
  requires: ['需搭配 Windows x64 本机程序和浏览器扩展。','需搭配 Windows x64 電腦版與瀏覽器擴充功能。'],
  calendar: ['日历','行事曆'], projects: ['项目','專案'], design: ['设计','設計'],
  photos: ['相册','相簿'], recipes: ['食谱','食譜'],
  spaces: ['书签栏空间','書籤列空間'], work: ['工作','工作'], home: ['家庭','家庭'], try: ['点选工作或家庭，试试切换书签栏','選擇工作或家庭，試試切換書籤列'],
  inside: ['看看 Yopo 怎么整理书签','看看 Yopo 如何整理書籤'],
  library: ['本机导航','本機導覽'],organize: ['批量移动','批次移動'],dedupe: ['查找重复','尋找重複項目'],offline: ['离线浏览','離線瀏覽'],
  setupTitle: ['连接你的浏览器','連接你的瀏覽器'],
  one: ['多个浏览器共用一个本机程序。Yopo 默认把书签保存在本机，你可以自行选择是否开启云同步。','多個瀏覽器共用一個電腦版程式。Yopo 預設將書籤儲存在本機，你可以自行決定是否開啟雲端同步。'],
  zip: ['下载最新正式版 (.zip)','下載最新正式版 (.zip)'], unsigned: ['Windows x64 · 便携程序尚未签名','Windows x64 · 可攜式程式尚未簽署'],
  history: ['全部版本','所有版本'], original: ['0.9.0 首发包','0.9.0 首發版'],
  guide: ['安装说明','安裝說明'],license: ['许可证','授權條款'],
  first:['先备份原有书签','先備份原有書籤'],
  backup:['从浏览器导出原生书签。如果已经在用 Yopo，请先完成同步，导出完整迁移备份并暂停旧扩展。不要让两个扩展同时管理同一棵书签树。','從瀏覽器匯出原生書籤。如果已經在用 Yopo，請先完成同步，匯出完整移轉備份並暫停舊版。請勿讓兩個擴充功能同時管理同一棵書籤樹。'],
  second:['安装商店版扩展','安裝商店版擴充功能'],
  stores:['商店链接将在公开上架后开放。已安装商店版扩展的用户可继续下一步。下载本机程序不会自动安装扩展。','商店連結將於公開上架後開放。已安裝商店版的使用者可繼續下一步。下載電腦版不會自動安裝擴充功能。'],
  third:['注册对应的浏览器','註冊對應的瀏覽器'],
  register:['把压缩包解压到固定目录，在 yopo.exe 所在目录打开 PowerShell。核对脚本后，只执行你要连接的浏览器对应的命令。以下命令使用商店版的正式 ID，不适用于开发者加载的解压版。','將壓縮檔解壓縮到固定資料夾，在 yopo.exe 所在的資料夾開啟 PowerShell。核對指令碼後，只執行你要連接的瀏覽器所對應的指令。以下指令使用商店版的正式 ID，不適用於開發人員載入的解壓縮版本。'],
  fourth:['选择要管理的书签','選擇要管理的書籤'],
  enable:['启动 yopo.exe，在扩展中检测连接，预览并选择目录，确认备份后再启用。若注册时发现旧版冲突，请停止操作并反馈。','啟動 yopo.exe，在擴充功能中檢查連線，預覽並選擇資料夾，確認備份後再啟用。若註冊時發現舊版衝突，請停止操作並回報問題。'],
  data:['本机备份可能包含未选中的书签。可选的 WebDAV 或 S3 同步会包含完整网址，浏览器自身的账号同步也可能传播变动。请选择对应的浏览器查看详情。','本機備份可能包含未選取的書籤。選用的 WebDAV 或 S3 同步會包含完整網址，瀏覽器的帳號同步也可能將變動套用至其他裝置。請選擇對應的瀏覽器查看細節。']
}
const el = id => document.getElementById(id)
const language = el('language')
const english = { photos:'Photos', recipes:'Recipes' }
const elements = [...document.querySelectorAll('[data-t]')]
for (const node of elements) english[node.dataset.t] = node.textContent
const t = key => language.value === 'en' ? english[key] : labels[key][language.value === 'zh-TW' ? 1 : 0]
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
for (const button of document.querySelectorAll('[data-slide]')) button.onclick = () => {
  for (const b of document.querySelectorAll('[data-slide]')) b.setAttribute('aria-pressed', String(b === button))
  el('example').src = 'assets/' + button.dataset.slide + '.png'
  el('example').alt = button.textContent
}
function translate() {
  document.documentElement.lang = language.value
  document.title = 'Yopo · ' + t('spaces')
  for(const node of elements) node.textContent = t(node.dataset.t)
  switchSpace(el('demo').classList.contains('home'))
  el('example').alt = document.querySelector('[data-slide][aria-pressed=true]').textContent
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
