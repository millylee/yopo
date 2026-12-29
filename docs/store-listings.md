# Yopo 浏览器商店上架草稿

[Chrome 应用商店](https://chromewebstore.google.com/detail/yopo/amgcoppimcnphahjpmimgonlleiflgdk)已上架 Yopo。Edge 和 Firefox 的[审核状态](store-release.md#商店入口与发布状态)由各自后台确认。以下是商店维护用的文案和审核步骤。扩展标题和短描述沿用 [manifest 语言资源](../apps/extension/public/_locales)。

## 简体中文 · zh-CN

**标题**　Yopo · 书签空间

**短描述**　切换原生书签栏中的工作与家庭空间，管理公共收藏和离线导航。需配合 Yopo 本机程序使用。

### 详细介绍

上班时打开项目文档，回家后换成常用网站。Yopo 让同一个浏览器的书签栏随空间切换。常用网址可以加入公共空间，在各个空间都看得到。

**先从[官网](https://yopo.milly.me/#install)安装 Yopo 桌面程序。** Windows、macOS 和 Linux 的一键安装脚本会自动配置浏览器连接。先备份书签，再从扩展弹窗检测连接、预览并选择要整理的目录。未选中的书签留在原位。

- **切换书签栏**　按空间移动书签和文件夹，保留目录层级。其他空间的书签仍可通过浏览器的书签管理器找到。空间切换不提供隐私隔离。
- **快速收藏**　打开扩展，选择要保存到的空间和文件夹，确认当前页面的标题和网址。可尝试 Alt + Shift + Y 打开弹窗，实际快捷键取决于浏览器设置。
- **批量整理**　搜索、多选并核对移动范围。通过本机导航页查看重复网址及空文件夹，选择要移入回收站的条目。
- **离线查看**　完成接入后，可在扩展的离线导航页查看最近保存在当前浏览器中的托管书签。打开外部网站仍需要相应的网络连接。

### 数据与权限

扩展会读取浏览器书签树，在当前配置文件中保存映射、操作进度和备份，并通过 Native Messaging 与本机程序通信。原生备份可能包含未选中的条目。快捷收藏时会读取当前标签页的标题和网址。定时检查用于处理书签变化及离线队列。

选择「为已收藏网页截取封面」时，扩展用当前页网址匹配已接入的书签。仅支持普通窗口中不含登录凭据的 HTTP(S) 网址。点「截取可见区域」后，可在弹窗中预览、裁剪或取消。请先检查画面中的私人信息。只有点「设为封面」才将缩略图发送给本机程序保存。同一台电脑上打开该导航页的浏览器都能看到，可在导航页移除。取消或关闭预览会丢弃未保存的截图。

正常同步时，扩展会在当前浏览器配置中缓存部分可见书签的说明和小图标，供离线导航使用。打开离线导航不会启动本机程序或联系书签网站。封面不随普通书签同步。单独导出或传输导航资料时，需另外勾选才会包含截图。移除本机封面不会删除以前导出的副本。

默认将数据保存在本机。启用 WebDAV 或兼容 S3 的存储后，选定空间的书签标题、完整网址和目录结构会写入你配置的位置。网址中包含的登录信息与查询参数也会随之保存。浏览器自身的账户同步可能另行传播书签变化。主动在导航页选择并确认链接检查后，本机程序会联系所选网站，网站可见请求来源和网址路径、查询参数。

确认补图标时，本机程序向对应站点请求 `/favicon.ico`。另行同意读取简介和封面时，才会访问具体网页及同源图片。网站可以看到请求来源和所访问的路径。

## 繁體中文 · zh-TW

**標題**　Yopo · 書籤空間

**簡短說明**　在瀏覽器書籤列切換工作與家庭空間，管理共用書籤與離線導覽。需搭配 Yopo 電腦版使用。

### 詳細介紹

工作時把專案文件放在書籤列，回家後換成平常常用的網站。Yopo 讓你在同一個瀏覽器裡切換不同的書籤空間。常用網址可放進共用空間，在各個空間都能看見。

**請先從[官網](https://yopo.milly.me/#install)安裝 Yopo 電腦版。** Windows、macOS 和 Linux 的一鍵安裝指令會自動設定瀏覽器連線。先備份書籤，再從擴充功能檢查連線、預覽並選取要整理的資料夾。未選取的書籤會留在原位。

- **切換書籤列**　依空間移動書籤和資料夾，保留資料夾層級。其他空間的書籤仍可在瀏覽器的書籤管理員中找到。切換空間無法隔離私人資料。
- **快速收藏**　開啟擴充功能，選擇空間和資料夾，確認目前分頁的標題與網址。可嘗試按 Alt + Shift + Y 開啟彈出視窗，實際快速鍵以瀏覽器設定為準。
- **批次整理**　搜尋、多選並核對移動範圍。從本機導覽頁查看重複網址與空資料夾，選取要移入資源回收筒的項目。
- **離線瀏覽**　完成連線後，可在擴充功能的離線導覽頁瀏覽此瀏覽器最近儲存的受管理書籤。開啟外部網站仍需要相應的網路連線。

### 資料與權限

擴充功能會讀取瀏覽器書籤樹，在目前的設定檔中儲存對應關係、操作進度與備份，並透過 Native Messaging 與電腦版通訊。原生備份可能包含未選取的項目。快速收藏時會讀取目前分頁的標題與網址。定期檢查可協助處理書籤變動與離線佇列。

選取「為已收藏網頁擷取封面」時，擴充功能會用目前網址比對已連接的書籤。僅支援一般視窗中不含登入憑證的 HTTP(S) 網址。按下「擷取可見區域」後，可在彈出視窗中預覽、裁切或取消。請先檢查畫面中的私人資訊。只有按下「設為封面」才會將縮圖傳給電腦版儲存。同一台電腦上開啟該導覽頁的瀏覽器都能看到，可在導覽頁移除。取消或關閉預覽會捨棄尚未儲存的截圖。

正常同步時，擴充功能會在目前的瀏覽器設定檔中快取部分可見書籤的說明和小圖示，供離線導覽使用。開啟離線導覽不會啟動電腦版或連線至書籤網站。封面不會隨一般書籤同步。單獨匯出或傳輸導覽資料時，需另外勾選才會包含截圖。移除本機封面不會刪除先前匯出的副本。

預設將資料儲存在本機。啟用 WebDAV 或相容 S3 的儲存服務後，所選空間的書籤標題、完整網址與資料夾結構會寫入你設定的位置。網址中的登入資訊和查詢參數也會一起儲存。瀏覽器本身的帳號同步功能可能另外同步書籤變動。從導覽頁選取網址並同意檢查後，電腦版會連線至所選網站，網站可見請求來源、網址路徑與查詢參數。

確認補上圖示時，電腦版會向對應網站要求 `/favicon.ico`。另行同意讀取簡介與封面後，才會存取特定網頁及同源圖片。網站可以看到請求來源與存取的路徑。

## English · en

**Title**　Yopo · Bookmark spaces

**Short description**　Switch between work and home on your bookmarks bar. Keep shared bookmarks and browse offline. Requires the Yopo desktop app.

### Description

Keep project documentation on your bookmarks bar during work, then switch to your personal sites at home. Put frequently used links in the shared space to see them in every space.

**Install the Yopo desktop app from the [website](https://yopo.milly.me/#install) first.** The installer sets up the browser connection on Windows, macOS and Linux. Back up your bookmarks, then check the connection in the extension, preview the tree and select the folders you want to manage. Unselected bookmarks stay in place.

- **Switch your bookmarks bar.** Yopo moves bookmarks and folders while keeping their hierarchy. You can still find inactive spaces in the browser’s bookmark manager. Switching spaces does not provide privacy isolation.
- **Save a page.** Open the extension, choose a space and folder, then review the current tab’s title and URL. Try Alt + Shift + Y to open the popup. The actual shortcut depends on your browser settings.
- **Organize in bulk.** Search, select multiple items and review moves. Use the local web app to find duplicate URLs and empty folders, then choose what goes to the trash.
- **Browse your collection offline.** After setup, the extension’s offline dashboard shows the managed bookmarks last saved in this browser profile. Opening external websites still requires network access.

### Data and permissions

The extension reads the browser’s bookmark tree, stores mappings, operation progress and backups in your profile, and communicates with the desktop app through Native Messaging. Native backups can include unselected items. Quick save reads the active tab’s title and URL. Scheduled checks help process bookmark changes and offline operations.

Choose **Capture cover for a saved page** to match the active URL to a managed bookmark. This works with HTTP(S) pages in regular windows and excludes URLs with embedded credentials. Choose **Capture visible area** to preview, crop or cancel. Check for private information first. Only **Set as cover** sends a thumbnail to the desktop app for local storage. Other browsers opening the same local dashboard can see it. Remove it on that dashboard. Cancelling or closing the preview discards the unsaved screenshot.

During normal sync the extension caches some visible bookmarks’ descriptions and small icons in the current profile. Opening the offline dashboard does not start the desktop app or contact bookmarked sites. Ordinary bookmark sync excludes covers. When exporting or transferring dashboard data separately, you must opt in to include screenshots. Removing a local cover leaves previously exported copies intact.

Data stays on your device by default. If you enable WebDAV or S3-compatible storage, Yopo writes the selected spaces’ titles, full URLs and folder structure to the destination you configure. This includes any login information and query parameters embedded in URLs. Your browser’s own account sync may also propagate bookmark changes. When you explicitly select and approve a link check in the web app, the desktop app contacts those sites. The sites can see the request source, URL paths and query strings.

If you approve fetching missing icons, the desktop app requests `/favicon.ico` from the relevant sites. Fetching descriptions and covers requires separate approval to visit specific pages and load same-origin images. Sites can see the request source and requested paths.

## 截图题注

各渠道统一使用[英文推广素材](../scripts/marketing/README.md)，按商店语言选择以下题注。首图左侧为两种书签栏的示意，右侧为实际扩展弹窗。默认没有接管新标签页的构建以「离线导航」介绍最后一张图。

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
| `activeTab` | 快捷收藏时预填标题和网址。用户主动截取封面时核对当前网址，截取可见区域供预览和裁剪 | 快速收藏時預填標題與網址。使用者主動擷取封面時核對目前網址，擷取可見區域供預覽及裁切 | Prefill the title and URL for quick save. On request, match the current URL and capture the visible area for cover preview and cropping. |
| `storage` | 保存当前配置文件的空间绑定、偏好、映射、待确认操作及离线说明和小图标 | 儲存目前設定檔的空間繫結、偏好、對應關係、待確認操作，以及離線說明和小圖示 | Store bindings, preferences, ID mappings, pending operations and cached descriptions and small icons in this profile. |
| `unlimitedStorage` | 为大型书签树的本地快照、离线队列与恢复日志提供空间 | 為大型書籤樹的本機快照、離線佇列與還原記錄提供空間 | Accommodate snapshots, offline queues and recovery journals for large bookmark trees. |
| `alarms` | 定期核对本机书签与待同步操作 | 定期核對本機書籤與待同步操作 | Schedule reconciliation of local bookmarks and pending changes. |
| `nativeMessaging` | 通过已注册的 `app.yopo.native` 与本机程序交换书签和离线资料，传送确认保存的封面缩略图 | 透過已註冊的 `app.yopo.native` 與電腦版交換書籤及離線資料，傳送確認儲存的封面縮圖 | Use the registered app.yopo.native host for bookmarks, offline data and explicitly approved cover thumbnails. |

### 提审前人工核对

1. 使用对应渠道的正式构建核对扩展 ID、允许连接的 Host 清单、权限和更新渠道。确认没有混入开发版密钥、内测 ID 或个人数据。
2. 为审核人员提供对应平台的安装包、校验值和安装说明。核实每个商店填写的技术支持、隐私政策、数据处理声明与实际版本一致。Firefox 需按实际处理的数据复核 `data_collection_permissions`，另附可复现构建的源代码与说明。
3. 在新配置文件中使用虚构数据测试。逐项检查三种语言的界面、截图、说明和权限理由。商店版未替换新标签页时，勿宣传默认接管新标签页。
4. 在商店后台预览并人工确认发布范围、地区、版本、价格、渠道与上传权限。对照[发布渠道检查清单](store-release.md)记录提交 ID、审核状态和回退方案。

### Reviewer notes · English

1. Use a fresh browser profile. Review and run the [desktop installer](https://yopo.milly.me/#install) under the same OS account as your browser. The installer configures Native Messaging and opens the local dashboard. Run `yopo doctor` to check the installation.
2. Create two test folders on the browser’s bookmarks bar and add sample links. In Yopo, check the connection, preview the bookmarks, choose Work, select one folder and confirm. Leave the other folder unselected.
3. Switch to Home, then back to Work. The unselected folder remains visible. The selected folder returns with its children. Use Manage bookmarks to move a test item into the shared space.
4. Open the local web app to inspect folders and duplicate URLs. Review the extension’s offline dashboard in its settings. These steps require no cloud account. Leave remote sync and optional link checks off unless testing them with authorized test data.
5. Open a managed test URL in a regular window. Choose **Capture cover for a saved page**, select its bookmark and click **Capture visible area**. Cancel once and verify the cover is unchanged. Repeat, crop and choose **Set as cover**. Verify and remove the thumbnail in the local web app.
6. If the companion is missing, verify the connection warning. Before removing the extension, finish pending operations and export a backup. Removing the extension also removes profile-local mappings.
