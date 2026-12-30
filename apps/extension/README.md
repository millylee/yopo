# Yopo 书签空间扩展

扩展让浏览器书签栏随空间切换。Chrome 134+、Edge 134+ 和 Firefox 桌面版 140+ 可共用同一份本机书签库，各个浏览器配置文件独立选择当前空间。

## 安装与接入

1. 使用日常浏览器所在的系统账号[一键安装本机程序](../../docs/operations.md#安装本机程序)。安装脚本自动为三款浏览器注册本机通信程序。
2. 从 [Chrome 应用商店](https://chromewebstore.google.com/detail/yopo/amgcoppimcnphahjpmimgonlleiflgdk)安装 Yopo。Edge 和 Firefox 仍在审核中，发布进度见[官网](https://yopo.milly.me/#setup)。接入前请导出浏览器书签 HTML 备份，同一套书签只交给一份扩展管理。
3. 点击工具栏里的小章鱼，选择「检测连接」核对本机程序版本，再点「连接服务并预览」。若检测失败，运行 `yopo doctor` [排查本机连接](../../docs/operations.md#管理本机服务)。
4. 选择初始空间，勾选要随空间切换的顶层网址或文件夹，核对后点「备份并启用」。文件夹会连同全部子项一起导入。未选项留在原位。另一个浏览器只想接收已有收藏时，可以不勾选任何条目。
5. 切换到另一个空间，再切回来，检查书签和文件夹顺序。要添加另一套来源，点「接入新增书签」。详见[接入原生书签](../../docs/operations.md#接入原生书签)。

Chrome 的本机与账户书签会在预览中分别标记。浏览器自己的同步可能将书签移动传到其他设备，即使该空间在 Yopo 中设为「仅本地」。建议只在一个配置文件中接管同一套账户书签。使用 Firefox 时请先核对 Firefox Sync，分隔符和包含分隔符的文件夹保留在原位。

## 常用入口

- 按 Alt+Shift+Y 打开弹窗，使用快捷收藏时通过 `activeTab` 读取当前网页。没有长期读取全部网页的权限。
- 点「打开导航页」，从右上角「设置」进入「同步设置」或「空间管理」。三种桌面系统都能这样操作，无需系统托盘。
- 扩展弹窗底部的「设置」管理当前浏览器配置的语言和[离线导航](../../docs/operations.md#离线导航与新标签页)。点击「预览」可在服务停止时浏览已接入的可见书签。
- 在「恢复与迁移」生成完整备份、补回缺失项或在同一浏览器配置中迁移绑定。先核对差异，再确认写入。详见[恢复与迁移](../../docs/operations.md#恢复与迁移)。

## 公共空间和批量管理

公共空间是内置的常显区域，切换工作与家庭时仍在书签栏中。Web 导航页可以单独查看公共收藏。当前浏览器中原来未交给 Yopo 管理的「旧固定项」不会自动上传，只能在对应浏览器的扩展中选择。

1. 点击小章鱼 →「管理书签」。选择来源「旧固定项」或一个托管空间。两种来源都可展开目录并单选子项。单选子项会把它移到目标根目录，未选的兄弟项仍在原处。
2. 可搜索、全选、反选。选择文件夹会包括搜索中未显示的子项，父子同时选中时只移动一次。要让旧书签始终显示，选择目标「公共空间」。
3. 点「预览移动」，核对条目、嵌套目录和目标，再勾选同意并「确认移动」。首次提交旧固定项后，目标的同步设置会作用于这些条目。未确认或未选中的旧固定项不加入 Yopo 同步。
4. 进入另一个浏览器点「立即同步」，核对目录层级、书签顺序和重复提示。遇到来源变化或冲突时先暂停核对。已托管书签的跨空间移动限于同一默认书签库或两边当前均仅本地。详情见[批量移动收藏](../../docs/operations.md#批量移动收藏)。

配置远端存储只需在本机导航页操作一次。使用坚果云可设置 WebDAV 目录 `https://dav.jianguoyun.com/dav/Yopo/`，详见[坚果云设置](../../docs/operations.md#坚果云)。要避免上传某个空间，请先为它选择「仅本地」，同时检查浏览器自己的账户同步。

## 数据与操作

双来源下，关闭 Google 书签同步后，若账户目录完整消失、本机快照匹配且无未处理任务，仍可切换本机书签。原账户完整恢复后跟随当前空间。若目录 ID 已改变，只有在内容、层级、顺序都匹配且确认使用原账户时才点「重新关联账户」。出现身份不明、目录不完整或未完成的事务时暂停。仅绑定账户时仍可[预览迁移到本机](../../docs/operations.md#关闭-google-书签同步后)。不要卸载扩展或重新接管原有固定项。

- 当前空间仅属于此配置文件。切换时移动原生顶层节点及其子树，固定项保持在栏内。非激活空间保存在“其他书签 → Yopo”，仍可搜索。若已有同名目录，将新建带后缀的独立目录。目录按 ID 绑定，手动改目录名称不会重命名服务端空间。
- 原生连续改动会在稳定后采集。跨空间拖动按实际落点预览，确认前拖回原位可撤销。误存的条目可加入已接入的空间或留在本机存档。见[原生收藏与拖放](../../docs/operations.md#原生收藏与拖放)。
- 原生条目缺失时先暂停核对，明确确认后才移入 Yopo 回收站。单批超过 50 个缺失节点、删除管理目录或无法判定的并发编辑将暂停自动写入。请先核对原生目录和导出备份，尽量恢复到原位置后再尝试同步。
- 书签支持 HTTP(S)，含用户名或密码的网址也可整目录导入。列表中隐藏网址的登录部分，实际保存、复制、备份和同步会保留完整网址。含不支持网址的原有目录建议留作固定项。管理范围内新增不支持的条目会暂停同步，需要先移出该条目。不要启用其他会同时改写同一书签树的同步工具。
- 从其他设备收到的明确回收操作会将原生节点移到“本机存档”。恢复相应逻辑条目后会创建新原生节点，存档保留。扩展不调用原生书签删除接口。
- 首次接管和空间切换前，完整书签栏快照（含固定项）会保存到本机服务的 `native-backups`。这些快照仅用于本机恢复，不会作为空间数据上传。扩展的「导出备份」可下载本机配置、快照与待确认操作的 JSON，包含私人网址，请妥善保管。
- 手动退出服务后，扩展保留本地操作并尝试交给本机通信程序的收件箱。点「立即同步」可重新唤醒服务。移除扩展后，原生目录保留，浏览器内的映射和本地队列会丢失。

**升级和卸载**　先完成同步、暂停扩展并生成完整备份。商店扩展由浏览器更新，一键安装的本机程序可用 `yopo update` 更新，或用 `yopo uninstall` 卸载。本机程序卸载后保留数据，扩展需在浏览器中单独移除。详见[升级与卸载](../../docs/operations.md#升级与卸载)。

## 从源码构建

扩展使用 WXT、TypeScript 和 React。`@yopo/bookmark-core` 处理书签操作，`@yopo/sdk` 调用本机服务，弹窗和导航页共用 `@yopo/ui` 和 `@yopo/protocol`。

在仓库根目录用 Node.js 24 和 pnpm 10.11.1 执行 `pnpm install --frozen-lockfile`、`pnpm build:all`。只构建 Chrome 和 Edge 时可用 `pnpm build:extension`。

| 目标 | 构建目录（相对本目录） | 用途 |
| --- | --- | --- |
| Chrome / Edge MV3 | `.output/chrome-mv3` | Chrome 和 Edge 共用，构建后也会复制到本目录 |
| Firefox MV3 | `.output/firefox-mv3` | Firefox 桌面版 |
| Firefox MV2 | `.output/firefox-mv2` | Firefox 的另一项测试目标 |
| Chromium MV2 | `.output/chrome-mv2` | 支持 MV2 和所需书签 API 的 Chromium 测试环境 |

业务源码在 `src/`。本目录的 `manifest.json`、`background.js` 和 `popup.html` 等文件由 `pnpm stage:chrome` 生成，请勿手动编辑产物。开发时可运行 `pnpm --filter @yopo/extension dev` 或 `pnpm --filter @yopo/extension dev:firefox`。在独立配置中查看弹窗见[加载浏览器扩展](../../docs/development.md#加载浏览器扩展)。

## 测试

在仓库根目录完成 `pnpm build:all`，再执行以下命令。Python 联调通过 uv 使用 Playwright，默认读取 `cargo build --locked` 生成的 debug 程序。

```powershell
cargo build --locked
pnpm typecheck
pnpm test
pnpm verify:builds
uv run --with playwright python -m playwright install chromium
```

单元测试使用内存书签树和模拟服务，覆盖移动中断、并发编辑、根目录缺失、收件箱重试、删除确认与跨端更新。

### Chromium 联调

```powershell
uv run apps/extension/tests/chromium_smoke.py
uv run apps/extension/tests/management_smoke.py
uv run apps/extension/tests/native_input_smoke.py
uv run apps/extension/tests/native_burst_smoke.py
uv run apps/extension/tests/native_review_smoke.py
uv run apps/extension/tests/scope_change_smoke.py
uv run apps/extension/tests/unified_smoke.py
uv run apps/extension/tests/profile_recovery_smoke.py
uv run apps/extension/tests/profile_migration_smoke.py
uv run apps/extension/tests/rediscover_binding_smoke.py
uv run apps/extension/tests/folder_merge_smoke.py
uv run apps/extension/tests/sync_health_smoke.py
uv run apps/extension/tests/sync_audit_smoke.py
uv run apps/extension/tests/quick_save_smoke.py
uv run apps/extension/tests/dashboard_smoke.py
uv run apps/extension/tests/capture_smoke.py
```

可用 `YOPO_TEST_BIN` 和 `YOPO_TEST_CHROMIUM` 指定测试程序与浏览器路径。测试使用临时配置，不会覆盖日常书签。各项检查的范围如下。

- `chromium_smoke.py` 使用实际扩展、SQLite 和本机消息帧，验证接入、原生切换、离线收件箱和恢复。它绕过系统注册查找并关闭长连接通知，不能验证商店安装后的自动连接。
- `management_smoke.py` 使用两个临时浏览器配置和同一套测试服务，核对公共目录层级、单独移动子项和切换结果。原生输入、连续改动和待核对条目分别由 `native_*_smoke.py` 覆盖。
- `scope_change_smoke.py` 和 `unified_smoke.py` 在隔离浏览器中模拟本机及账户目录和消息进程，不登录 Google，无法验证 Google 云端传播时序。
- `profile_recovery_smoke.py` 和 `profile_migration_smoke.py` 分别验证缺失项恢复和同一配置中的绑定迁移。
- `rediscover_binding_smoke.py` 在临时配置中分别验证同 ID 卸载重装和更换扩展 ID，覆盖找回切换前映射、暂停期间两端新增同一书签、重新核对、私有存档、重复同步和关闭弹窗后的自动回写。可将 `YOPO_PRIOR_EXTENSION` 指向旧版构建目录，演练跨版本交接。
- `folder_merge_smoke.py` 验证同名目录的差异预览、取消与确认合并。`sync_health_smoke.py` 验证暂停、待回写、重试和空间同步状态。
- `sync_audit_smoke.py` 核对临时浏览器、本机数据库和合成的远端快照，确认待核对或暂停期间不写回，服务停止后不唤醒。在 Windows 上还会用回环 WebDAV 服务验证联网核对，点击前不发请求，点击后只读取书签文件。
- 其余三项覆盖快捷收藏、无服务时的离线导航和截图预览。截图测试使用模拟像素和模拟本机响应，实际工具栏授权需在浏览器中另验。

### Firefox 与跨浏览器联调

安装 Firefox 和 geckodriver，运行 `uv run apps/extension/tests/firefox_smoke.py`。可用 `YOPO_TEST_FIREFOX` 和 `YOPO_GECKODRIVER` 指定路径。两种 Manifest 分别运行在临时配置中，测试脚本模拟本机通信。另用 `pnpm test:daemon` 验证 Firefox 参数及消息帧处理。

使用 `uv run apps/extension/tests/cross_browser_smoke.py` 验证两个浏览器共用同一个临时服务。Chromium 把目录转入公共空间后，在 Firefox 中编辑其中的书签，检查两端独立切换和重复同步行为。测试用本机回环连接转发实际消息帧，绕过注册表发现。

### 大空间切换回归

先构建扩展，指定与其他联调相同的浏览器和测试程序路径。以下测试只使用临时配置文件。

```powershell
$env:YOPO_REQUIRE_SMOOTH_SWITCH = '1'
uv run apps/extension/tests/switch_performance_smoke.py
uv run apps/extension/tests/firefox_switch_smoke.py
```

Chromium 用 750 个顶层条目、共 780 个节点往返切换工作与空家庭空间。测试通过原生移动事件重建书签栏，记录前 10 个位置的变化次数、整树读取、单次按 ID 查询和请求耗时。前 10 项是观察窗口，实际屏幕宽度和书签标题会影响可见数量。脚本不测渲染帧率，也不使用固定毫秒数判定成败。Firefox MV2、MV3 分别覆盖 48 个可移动根节点、嵌套目录、固定项与分隔符。
