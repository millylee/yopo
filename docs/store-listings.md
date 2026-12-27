# Yopo 浏览器商店上架草稿

**状态**　0.9.0 已按[首发记录](store-release.md)提交审核。以下是后续维护用的文案和审核步骤参考。扩展标题和短描述沿用 [manifest 语言资源](../apps/extension/public/_locales)。商店用户从[官网](https://yopo.milly.me/#setup)获取 Windows x64 便携程序，并按浏览器分别注册。不得把仅允许内测 ID 的安装器列为正式商店版的下载地址。

## 简体中文 · zh-CN

**标题**　Yopo · 书签空间

**短描述**　切换原生书签栏中的工作与家庭空间，管理公共收藏和离线导航。需配合 Yopo 本机程序使用。

### 详细介绍

上班时打开项目文档，回家后换成常用网站。Yopo 让同一个浏览器的书签栏随空间切换。常用网址可以加入公共空间，在各个空间都看得到。

**首次使用需要 Windows x64 上的 Yopo 本机程序。** 安装后，为当前浏览器注册连接。在扩展弹窗里检测连接，先备份书签，再预览并选择要整理的目录。未选中的原有书签留在浏览器中。

- **切换书签栏**　按空间移动书签和文件夹，保留目录层级。其他空间的书签仍可通过浏览器的书签管理器找到。空间切换不提供隐私隔离。
- **快速收藏**　打开扩展，选择要保存到的空间和文件夹，确认当前页面的标题和网址。可尝试 Alt + Shift + Y 打开弹窗，实际快捷键取决于浏览器设置。
- **批量整理**　搜索、多选并核对移动范围。通过本机导航页查看重复网址及空文件夹，选择要移入回收站的条目。
- **离线查看**　完成接入后，可在扩展的离线导航页查看最近保存在当前浏览器中的托管书签。打开外部网站仍需要相应的网络连接。

### 数据与权限

扩展会读取浏览器书签树，在当前配置文件中保存映射、操作进度和备份，并通过 Native Messaging 与本机程序通信。原生备份可能包含未选中的条目。快捷收藏时会读取当前标签页的标题和网址。定时检查用于处理书签变化及离线队列。

默认将数据保存在本机。启用 WebDAV 或兼容 S3 的存储后，选定空间的书签标题、完整网址和目录结构会写入你配置的位置。网址中包含的登录信息与查询参数也会随之保存。浏览器自身的账户同步可能另行传播书签变化。主动在导航页选择并确认链接检查后，本机程序会联系所选网站，网站可见请求来源和网址路径、查询参数。

## 繁體中文 · zh-TW

**標題**　Yopo · 書籤空間

**簡短說明**　在瀏覽器書籤列切換工作與家庭空間，管理共用書籤與離線導覽。需搭配 Yopo 電腦版使用。

### 詳細介紹

工作時把專案文件放在書籤列，回家後換成平常常用的網站。Yopo 讓你在同一個瀏覽器裡切換不同的書籤空間。常用網址可放進共用空間，在各個空間都能看見。

**首次使用需要在 Windows x64 上安裝 Yopo 電腦版。** 安裝後，為目前的瀏覽器註冊連線。在擴充功能中檢查連線，先備份書籤，再預覽並選取要整理的資料夾。未選取的原有書籤會留在瀏覽器裡。

- **切換書籤列**　依空間移動書籤和資料夾，保留資料夾層級。其他空間的書籤仍可在瀏覽器的書籤管理員中找到。切換空間無法隔離私人資料。
- **快速收藏**　開啟擴充功能，選擇空間和資料夾，確認目前分頁的標題與網址。可嘗試按 Alt + Shift + Y 開啟彈出視窗，實際快速鍵以瀏覽器設定為準。
- **批次整理**　搜尋、多選並核對移動範圍。從本機導覽頁查看重複網址與空資料夾，選取要移入資源回收筒的項目。
- **離線瀏覽**　完成連線後，可在擴充功能的離線導覽頁瀏覽此瀏覽器最近儲存的受管理書籤。開啟外部網站仍需要相應的網路連線。

### 資料與權限

擴充功能會讀取瀏覽器書籤樹，在目前的設定檔中儲存對應關係、操作進度與備份，並透過 Native Messaging 與電腦版通訊。原生備份可能包含未選取的項目。快速收藏時會讀取目前分頁的標題與網址。定期檢查可協助處理書籤變動與離線佇列。

預設將資料儲存在本機。啟用 WebDAV 或相容 S3 的儲存服務後，所選空間的書籤標題、完整網址與資料夾結構會寫入你設定的位置。網址中的登入資訊和查詢參數也會一起儲存。瀏覽器本身的帳號同步功能可能另外同步書籤變動。從導覽頁選取網址並同意檢查後，電腦版會連線至所選網站，網站可見請求來源、網址路徑與查詢參數。

## English · en

**Title**　Yopo · Bookmark spaces

**Short description**　Switch between work and home on your bookmarks bar. Keep shared bookmarks and browse offline. Requires the Yopo desktop app.

### Description

Keep project documentation on your bookmarks bar during work, then switch to your personal sites at home. Put frequently used links in the shared space to see them in every space.

**Initial setup requires the Yopo desktop app for Windows x64.** Register the connection for your browser when installing the desktop app. Check the connection in the extension, back up your bookmarks, then preview and select the folders to manage. Existing bookmarks you leave unselected stay in your browser.

- **Switch your bookmarks bar.** Yopo moves bookmarks and folders while keeping their hierarchy. You can still find inactive spaces in the browser’s bookmark manager. Switching spaces does not provide privacy isolation.
- **Save a page.** Open the extension, choose a space and folder, then review the current tab’s title and URL. Try Alt + Shift + Y to open the popup. The actual shortcut depends on your browser settings.
- **Organize in bulk.** Search, select multiple items and review moves. Use the local web app to find duplicate URLs and empty folders, then choose what goes to the trash.
- **Browse your collection offline.** After setup, the extension’s offline dashboard shows the managed bookmarks last saved in this browser profile. Opening external websites still requires network access.

### Data and permissions

The extension reads the browser’s bookmark tree, stores mappings, operation progress and backups in your profile, and communicates with the desktop app through Native Messaging. Native backups can include unselected items. Quick save reads the active tab’s title and URL. Scheduled checks help process bookmark changes and offline operations.

Data stays on your device by default. If you enable WebDAV or S3-compatible storage, Yopo writes the selected spaces’ titles, full URLs and folder structure to the destination you configure. This includes any login information and query parameters embedded in URLs. Your browser’s own account sync may also propagate bookmark changes. When you explicitly select and approve a link check in the web app, the desktop app contacts those sites. The sites can see the request source, URL paths and query strings.

## 截图题注

0.9.0 各渠道统一使用[英文推广素材](../scripts/marketing/README.md)，按商店语言选择以下题注。首图左侧为两种书签栏的示意，右侧为实际扩展弹窗。默认没有接管新标签页的构建以「离线导航」介绍最后一张图。

| 素材 | 简体中文 | 繁體中文 | English |
| --- | --- | --- | --- |
| `00-switch` | 在工作与家庭书签栏之间切换，公共收藏两边可见 | 切換工作與家庭書籤列，兩邊皆可使用共用書籤 | Switch between work and home while keeping shared links in both spaces |
| `01-library` | 在本机导航页浏览个人空间和公共收藏 | 在本機導覽頁瀏覽個人空間與共用書籤 | Browse your own spaces and shared bookmarks in the local web app |
| `02-organize` | 按目录核对重复网址，选择要保留的副本 | 依資料夾核對重複網址，選擇要保留的副本 | Compare duplicate URLs by folder before deciding which copies to keep |
| `03-manage` | 多选书签和文件夹，先核对再移动 | 多選書籤和資料夾，確認後再移動 | Select bookmarks and folders, then review the move |
| `04-newtab` | 离线查看最近保存的托管书签 | 離線查看最近儲存的受管理書籤 | Browse the latest saved collection offline |

## 商店后台填写参考

以下内容用于填写审核表单，提交时按实际版本和商店要求核对。完整隐私政策需另行提供可公开访问的地址。

| 权限 | 简体中文用途 | 繁體中文用途 | English justification |
| --- | --- | --- | --- |
| `bookmarks` | 读取目录、添加和整理书签、切换书签栏、核对恢复结果 | 讀取資料夾、新增與整理書籤、切換書籤列、核對還原結果 | Read folders, save and organize bookmarks, switch the bookmarks bar and verify recovery. |
| `activeTab` | 用户发起快捷收藏时预填当前页标题和网址 | 使用快速收藏時預填目前分頁的標題與網址 | Prefill the active tab’s title and URL when the user invokes quick save. |
| `storage` | 保存当前配置文件的空间绑定、偏好、映射和待确认操作 | 儲存目前設定檔的空間繫結、偏好、對應關係與待確認操作 | Persist space bindings, preferences, ID mappings and pending operations in the current profile. |
| `unlimitedStorage` | 为大型书签树的本地快照、离线队列与恢复日志提供空间 | 為大型書籤樹的本機快照、離線佇列與還原記錄提供空間 | Accommodate snapshots, offline queues and recovery journals for large bookmark trees. |
| `alarms` | 定期核对本机书签与待同步操作 | 定期核對本機書籤與待同步操作 | Schedule reconciliation of local bookmarks and pending changes. |
| `nativeMessaging` | 通过已注册的 `app.yopo.native` 联系 Windows 本机程序 | 透過已註冊的 `app.yopo.native` 與 Windows 電腦版通訊 | Communicate with the registered Windows companion through the app.yopo.native host. |

### 提审前人工核对

1. 使用对应渠道的正式构建核对扩展 ID、允许连接的 Host 清单、权限和更新渠道。确认没有混入开发版密钥、内测 ID 或个人数据。
2. 为审核人员提供可用的 Windows x64 程序下载地址、校验值和安装说明。核实每个商店填写的技术支持、隐私政策、数据处理声明与实际版本一致。Firefox 需按实际处理的数据复核 `data_collection_permissions`，另附可复现构建的源代码与说明。
3. 在新配置文件中使用虚构数据测试。逐项检查三种语言的界面、截图、说明和权限理由。商店版未替换新标签页时，勿宣传默认接管新标签页。
4. 在商店后台预览并人工确认发布范围、地区、版本、价格、渠道与上传权限。对照[发布渠道检查清单](store-release.md)记录提交 ID、审核状态和回退方案。

### Reviewer notes · English

1. Use a fresh browser profile on Windows x64. Download the unsigned [Yopo desktop ZIP](https://yopo.milly.me/#setup) and extract it. Run the registration command shown for your browser from the folder containing yopo.exe, then start yopo.exe. This registers the Native Messaging host for the current Windows user.
2. Create two test folders on the browser’s bookmarks bar and add sample links. In Yopo, check the connection, preview the bookmarks, choose Work, select one folder and confirm. Leave the other folder unselected.
3. Switch to Home, then back to Work. The unselected folder remains visible. The selected folder returns with its children. Use Manage bookmarks to move a test item into the shared space.
4. Open the local web app to inspect folders and duplicate URLs. Review the extension’s offline dashboard in its settings. These steps require no cloud account. Leave remote sync and optional link checks off unless testing them with authorized test data.
5. If the companion is missing, verify the connection warning. Before removing the extension, finish pending operations and export a backup. Removing the extension also removes profile-local mappings.
