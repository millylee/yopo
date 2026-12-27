# Yopo 书签空间扩展 0.9.0

**首次试用**请先阅读[安装和运行说明](../../docs/operations.md)。**已接入用户**请使用[原路径升级](../../docs/operations.md#从旧版升级)，保留扩展 ID、固定项、待提交操作和目录映射。0.4.2 服务仍可处理基础切换，完整功能请使用匹配的 0.9.0 服务。首次接入的「检测连接」不唤醒 Daemon。

- 按 Alt+Shift+Y 打开弹窗，使用快捷收藏时通过 `activeTab` 读取当前网页。没有长期读取全部网页的权限。
- 设置页可切换语言和预览离线导航。新标签页默认关闭，按[启用说明](../../docs/operations.md#离线导航与新标签页)操作。已绑定的原生条目用于离线显示，未共享的旧固定项、归档空间和不可见账户的记录不显示。
- 「恢复与迁移」支持预览、按原路径增补缺失节点和同配置文件跨 ID 交接。两种操作均需要用户核对。请勿将完整备份发送给他人。

WXT + TypeScript + React。书签操作由 `@yopo/bookmark-core` 处理，通过 `@yopo/sdk` 调用本机服务。弹窗和 Web 使用 `@yopo/ui` 及 `@yopo/protocol`。在仓库根目录使用 Node.js 24 和 pnpm 10 执行 `pnpm install --frozen-lockfile`、`pnpm build:all`。只需要 Chrome 时可执行 `pnpm build:extension`。

| 目标 | 构建目录（相对本目录） | 运行范围 |
| --- | --- | --- |
| Chrome / Edge MV3 | `.output/chrome-mv3` | 134+，构建后复制到本目录供旧版同路径加载 |
| Firefox MV3 | `.output/firefox-mv3` | 桌面版 140+，推荐 Firefox 目标 |
| Firefox MV2 | `.output/firefox-mv2` | 桌面版 140+，使用相同 Gecko ID |
| Chromium MV2 | `.output/chrome-mv2` | 仅仍支持 MV2 且有 Chromium 134+ 书签 API 的兼容内核 |

在各浏览器确认待提交批次清零，导出备份并「暂停」。停止原服务、备份数据，原地更新扩展和程序。Chrome 和 Edge 在各自扩展管理页点击「重新加载」，先核对原 ID 再「继续」。不要卸载重装或改用其他加载目录，未打包扩展的路径变化可能带来不同的 ID 和本地存储区域。现有 `worker.mjs` 为旧工作线程路径保留兼容入口。新代码在 `src` 中，根目录下的 manifest、background.js、popup.html 等文件由 `pnpm stage:chrome` 生成。不要手动编辑产物。

开发时可运行 `pnpm --filter @yopo/extension dev` 或 `pnpm --filter @yopo/extension dev:firefox`。请使用独立的测试配置文件和测试服务，开发目录的 ID 可能不在已注册的 Host 白名单中。

## Windows 本地试用

1. 完成上述前端构建后，在仓库根目录运行 `cargo build --release --locked`。若使用包含 `yopo.exe` 的分发包，可以跳过构建。
2. 先用空白测试配置文件试用。在 `chrome://extensions` 或 `edge://extensions` 打开开发者模式，选择“加载已解压的扩展程序”，指向包含本文件和 `manifest.json` 的目录。复制扩展 ID。
3. 同一 Windows 用户可为 Chrome、Edge 和 Firefox **分别注册、共用同一个程序和后台服务**。在仓库或分发包根目录只运行要使用的浏览器对应的命令。即使 Chrome 和 Edge 加载同一目录，也要按各自页面显示的 ID 分别注册。

```powershell
.\scripts\register-host.ps1 -Browser Chrome -ExtensionId (Read-Host 'Chrome 扩展 ID')
.\scripts\register-host.ps1 -Browser Edge -ExtensionId (Read-Host 'Edge 扩展 ID')
.\scripts\register-host.ps1 -Browser Firefox
```

注册脚本只为当前用户注册 `app.yopo.native`，使用各浏览器独立的清单与授权 ID。默认选择仓库的 `target\release\yopo.exe` 或包根目录的 `yopo.exe`，加 `-WhatIf` 预览。可用 `-Executable` 显式指定同一个绝对路径。修改位置或扩展 ID 前，使用原来的浏览器、ID 和 `-Unregister` 注销，注销时不传 `-Executable`。同一浏览器的不同配置文件各自接入并保存当前空间，不复制彼此的绑定。

4. 点击「连接服务并预览」。本机与账户书签在同一份列表显示，按来源标记。仅接入能唯一配对的可写目录。使用账户书签需单独勾选确认，浏览器可能将账户侧移动同步到其他设备。建议同一套账户书签只在一个配置文件接管。
5. 选择初始空间和要导入的顶层条目，确认「备份并启用」。未选项固定，跨来源疑似副本留在原位，不自动删除。已绑定一个来源时通过「接入新增书签」追加，沿用当前空间和原映射。切换后两套目录分别保存自己的子树。

Firefox 在 `about:debugging#/runtime/this-firefox` 临时加载对应构建的 `manifest.json`。MV3 与 MV2 使用固定 ID `yopo@local.yopo.app`，同一配置只能加载其中一个。未签名版本仅用于测试，关闭 Firefox 前请确认待同步队列为空并导出备份。工具栏和其他书签使用 Places GUID 匹配。分隔符和包含分隔符的文件夹保留在原位。启用前请核对 Firefox Sync。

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
- 首次接管和空间切换前，完整书签栏快照（含固定项）会保存到本机服务的 `native-backups`。这些快照仅用于本机恢复，不会作为空间数据上传。扩展内“导出备份”可下载本机配置、快照与待确认操作的 JSON，包含私人网址，请妥善保管。需要迁移时，请通过「恢复与迁移」单独生成完整备份并妥善保管。
- 手动退出服务后，扩展保留本地操作并尝试交给 Native Host 收件箱。点击“立即同步”可重新唤醒服务。卸载扩展前请让所有待确认批次完成同步，并导出备份。扩展卸载后，原生目录保留，浏览器内的 ID 映射和本地队列会丢失。

## 测试

在仓库根目录执行以下命令。

```powershell
pnpm typecheck
pnpm test
pnpm verify:builds
uv run apps/extension/tests/scope_change_smoke.py
uv run apps/extension/tests/unified_smoke.py
```

测试使用内存书签树和模拟本地服务，覆盖顶层移动前后中断、并发编辑、根目录缺失、收件箱重试、删除确认与跨端更新。

双来源测试在隔离 Chromium 中加载正式弹窗和后台代码，使用模拟的本机/账户目录及 Native Host。它可以验证来源变化时程序执行的请求与移动，但不登录 Google，也不验证 Google 云端的实际传播时序。

另有可选的隔离 Chromium 联调，需要 Python、Playwright 和 Chromium。请先用 `cargo build` 编译调试版。

```powershell
uv run --with playwright python -m playwright install chromium
uv run apps/extension/tests/chromium_smoke.py
uv run apps/extension/tests/management_smoke.py
uv run apps/extension/tests/native_input_smoke.py
uv run apps/extension/tests/native_burst_smoke.py
uv run apps/extension/tests/native_review_smoke.py
```

可用 `YOPO_TEST_BIN` 和 `YOPO_TEST_CHROMIUM` 指定程序路径。测试复制可执行文件到仓库的临时目录，在独立配置文件中实际操作浏览器、扩展和 SQLite，通过标准输入输出交换 Native Messaging 消息帧。测试绕过系统注册表查找并关闭长连接通知，验证接入、原生切换、离线收件箱和恢复。它不会操作日常使用的浏览器配置文件。

`management_smoke.py` 使用两个临时 Chromium 配置文件和同一套独立测试服务，检查确认前后数据、公共目录层级、单独移动子项和切换结果。

如有旧版纯扩展目录副本，把 `YOPO_OLD_EXTENSION` 指向其中包含 0.1.x manifest 的目录，再运行 `uv run apps/extension/tests/chromium_upgrade.py`。它在临时目录内生成暂停状态及离线记录，原路径更新后对比全部存储键、扩展 ID 和原生书签 ID。

Firefox 联调需指定 `YOPO_TEST_FIREFOX` 和 `YOPO_GECKODRIVER`，再运行 `uv run apps/extension/tests/firefox_smoke.py`。两种 Manifest 分别运行在临时配置中，原生通信由测试夹具模拟。另用 `pnpm test:daemon` 验证真实 Firefox 参数及消息帧处理。

使用 `uv run apps/extension/tests/cross_browser_smoke.py` 验证两个浏览器共用同一个临时 Daemon。Chromium 把目录转入公共空间后，在 Firefox 中编辑其中的书签，检查两端独立切换和重复同步行为。测试用本机回环连接转发实际消息帧，绕过注册表发现。

### 大空间切换回归

先构建扩展，指定与其他联调相同的浏览器和测试程序路径。以下测试只使用临时配置文件。

```powershell
$env:YOPO_REQUIRE_SMOOTH_SWITCH = '1'
uv run apps/extension/tests/switch_performance_smoke.py
uv run apps/extension/tests/firefox_switch_smoke.py
```

Chromium 用 750 个顶层条目、共 780 个节点往返切换工作与空家庭空间。测试通过原生移动事件重建书签栏，记录前 10 个位置的变化次数、整树读取、单次按 ID 查询和请求耗时。前 10 项是观察窗口，实际屏幕宽度和书签标题会影响可见数量。脚本不测渲染帧率，也不使用固定毫秒数判定成败。Firefox MV2、MV3 分别覆盖 48 个可移动根节点、嵌套目录、固定项与分隔符。

本机隔离 Chromium 三轮测试的中位数如下。两版都使用 0.4.2 本机服务和相同的合成数据。请求耗时包含切换前同步、备份、移动和状态回传。

| 方向 | 扩展 | 前 10 项变化次数 | 首次变化的移动序号 | 整树读取 | 按 ID 查询 | 请求耗时 |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 工作 → 家庭 | 0.4.2 | 750 | 1 | 757 | 0 | 3682 ms |
| 工作 → 家庭 | 0.4.3 | 10 | 741 | 31 | 750 | 741 ms |
| 家庭 → 工作 | 0.4.2 | 10 | 1 | 758 | 0 | 3381 ms |
| 家庭 → 工作 | 0.4.3 | 10 | 1 | 32 | 750 | 672 ms |

内测版使用独立的 `packaging/windows/preview-public.pem` 固定解压目录加载时的 Chromium ID。这个公钥只标识内测副本，不用于程序签名。请勿替换公钥或将它加入开发版清单。将 `YOPO_PREVIEW_STAGE` 指向安装包解出的程序目录或构建脚本输出的 source 目录，运行 `uv run apps/extension/tests/preview_setup_smoke.py`，检查离线指南、不同安装路径的 ID 和版本握手。
